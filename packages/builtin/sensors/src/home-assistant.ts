import {
  isMeterTrait,
  type SetTrait,
  type ThingHears,
  type ThingProvider,
  type ThingRefusal,
  type ThingSent,
  type ThingValue,
} from "@tavi/contracts";
import { errorMessage, groupedBy } from "@tavi/contracts/util";

import {
  canFlash,
  domainOf,
  factOf,
  homeAssistantThings,
  isAway,
  isDoorbell,
  readEntity,
  serviceFor,
  valueOf,
  type EntityState,
  type HomeAssistantThing,
  type Registries,
} from "./home-assistant-model.js";
import {
  defaultConnect,
  HomeAssistantRefused,
  HomeAssistantSignedOut,
  openHomeAssistant,
  type HomeAssistantWire,
  type SocketLike,
} from "./home-assistant-wire.js";
import { defaultEvery, defaultSleep, keepConnected, type Ending } from "./reconnect.js";
import { recordOf } from "./record.js";

/**
 * The lights, plugs, switches, meters and sensors of a Home Assistant that somebody runs already, over its WebSocket API. They
 * stay in it and are told through it. Tavi reads its lists of rooms, devices and entities, and hears of those that it has a use
 * for and of no other.
 */

export const HOME_ASSISTANT = "ha";

export interface HomeAssistantProviderOptions {
  /** What it is called in the ids of its things. */
  readonly server: string;
  /** Its address, such as `http://homeassistant.local:8123`. */
  readonly url: string;
  /**
   * What lets Tavi in, read again before each connection: undefined where nobody signed in or it is taken back, and refused
   * where that cannot be told now. `refused`: the one that opened nothing.
   */
  readonly token: (refused?: string) => Promise<string | undefined>;
  readonly now: () => Date;
  /** Opens a WebSocket; Node's own by default. */
  readonly connect?: (url: string) => SocketLike;
  /** Waits `ms`, or less when `signal` aborts; `setTimeout` by default. */
  readonly sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  /** Runs `tick` every `ms` until the returned stop is called; an unref'd `setInterval` by default. */
  readonly every?: (tick: () => void, ms: number) => () => void;
  /** How long what changed of its lists settles before they are read again. */
  readonly settlesMs?: number;
}

/** One that hangs keeps its connection: it is asked every minute whether it is there. */
const ASK_EVERY_MS = 60_000;
const ASK_WITHIN_MS = 10_000;
/** Home Assistant tells of a state only as it changes: when each was last heard is asked for. */
const HEARD_EVERY_MS = 5 * 60_000;
/** A command that is not answered by then went out: whether it took is said by the thing itself. */
const COMMAND_MS = 2_000;
const SETTLES_MS = 1_000;
const REGISTRY_EVENTS = ["device_registry_updated", "entity_registry_updated", "area_registry_updated"] as const;
/** What of a state's attributes says what its entity can do, and not how it is. */
const SAYS_WHAT: ReadonlySet<string> = new Set([
  ...["device_class", "state_class", "unit_of_measurement", "friendly_name", "entity_id"],
  ...["supported_color_modes", "min_color_temp_kelvin", "max_color_temp_kelvin"],
]);
/** What Home Assistant's own word for a refusal means here. */
const REFUSES: Readonly<Record<string, ThingRefusal>> = { not_found: "gone", service_not_found: "cannot", not_supported: "cannot" };

const listOf = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : []);
const SECOND_MS = 1_000;

interface Held {
  state: string;
  attributes: Record<string, unknown>;
  saidAt?: number | undefined;
  since?: number | undefined;
}
interface Told {
  readonly thing: HomeAssistantThing;
  readonly text: string;
}

export function createHomeAssistantProvider(options: HomeAssistantProviderOptions): ThingProvider {
  const { server, url, token, now, settlesMs = SETTLES_MS } = options;
  const { connect = defaultConnect, sleep = defaultSleep, every = defaultEvery } = options;
  const id = `${HOME_ASSISTANT}:${server}`;
  const states = new Map<string, Held>();
  let registries: Registries = { areas: [], devices: [], entities: [] };
  /** What was last told of each thing, by its id; and which part of which thing each entity is. */
  const told = new Map<string, Told>();
  const partOf = new Map<string, { readonly thing: string; readonly part: string }>();
  let hears: ThingHears | undefined;
  let wire: HomeAssistantWire | undefined;
  let refused: string | undefined;

  const agoOf = (at: number | undefined): number | undefined => (at === undefined ? undefined : Math.max(0, now().getTime() - at));

  /** How one entity is now. */
  const tellEntity = (entity: string): void => {
    const [its, state] = [partOf.get(entity), states.get(entity)];
    const description = its === undefined ? undefined : told.get(its.thing)?.thing.description;
    if (its === undefined || state === undefined || description?.there !== true) return;
    const of = { id: its.thing, part: its.part };
    for (const { part, trait } of description.has) {
      if (part !== its.part) continue;
      const value = valueOf(trait, state);
      if (value !== undefined) hears?.value({ ...of, trait }, value, 0);
      // A plug may be there while what measures in it is not: what it drew last is not what it draws.
      else if (isMeterTrait(trait)) hears?.unsure(of);
    }
    const { reads, isBattery } = readEntity(entity, state);
    if (reads === undefined && isBattery === undefined) return;
    const fact = factOf(entity, state);
    if (fact === undefined) hears?.unsure(of);
    else hears?.senses(of, fact, agoOf(state.saidAt), agoOf(state.since));
  };
  /** What its things are now; those that are as they were are not told again. */
  const tellThings = (): void => {
    const things = homeAssistantThings(registries, states, (local) => `${id}/${local}`);
    const left = new Set(things.map(({ description }) => description.id));
    for (const gone of [...told.keys()].filter((one) => !left.has(one))) {
      told.delete(gone);
      hears?.gone(gone);
    }
    partOf.clear();
    for (const { description, entities } of things)
      for (const [part, entity] of entities) partOf.set(entity, { thing: description.id, part });
    for (const thing of things) {
      const { description, entities } = thing;
      const text = JSON.stringify(description);
      const before = told.get(description.id);
      told.set(description.id, { thing, text });
      if (before?.text === text) continue;
      hears?.thing(description);
      if (description.there) for (const entity of entities.values()) tellEntity(entity);
      else if (before?.thing.description.there !== false) hears?.away(description.id);
    }
  };

  const takeStates = (all: unknown): void => {
    const read = listOf(all).map(recordOf);
    const names = new Set(read.map((one) => String(one["entity_id"])));
    for (const gone of [...states.keys()].filter((one) => !names.has(one))) states.delete(gone);
    for (const one of read) {
      const timeOf = (field: string): number | undefined => {
        const at = Date.parse(String(one[field] ?? ""));
        return Number.isFinite(at) ? at : undefined;
      };
      states.set(String(one["entity_id"]), {
        state: String(one["state"] ?? ""),
        attributes: { ...recordOf(one["attributes"]) },
        saidAt: timeOf("last_reported") ?? timeOf("last_updated"),
        since: timeOf("last_changed"),
      });
    }
  };
  /** What a state in its short form says of its times: `lu` is left out where it is the same as `lc`. */
  const takeTimes = (held: Held, { lc, lu }: Readonly<Record<string, unknown>>): void => {
    if (typeof lc === "number") held.since = lc * SECOND_MS;
    const said = typeof lu === "number" ? lu : lc;
    // This is when it was written last, which may be before it was heard last.
    if (typeof said === "number") held.saidAt = Math.max(held.saidAt ?? 0, said * SECOND_MS);
  };
  const onEntities = (event: Readonly<Record<string, unknown>>): void => {
    const changed: string[] = [];
    let isOther = false;
    const stateNow = (entity: string): EntityState | undefined => states.get(entity);
    // First each as it is, whole; then what is new in it (`+`) and what is not there any more (`-`).
    for (const [entity, value] of Object.entries(recordOf(event["a"]))) {
      const added = recordOf(value);
      const wasAway = isAway(stateNow(entity));
      const held: Held = {
        state: String(added["s"] ?? ""),
        attributes: { ...recordOf(added["a"]) },
        saidAt: states.get(entity)?.saidAt,
      };
      takeTimes(held, added);
      states.set(entity, held);
      isOther ||= wasAway !== isAway(held);
      changed.push(entity);
    }
    for (const [entity, value] of Object.entries(recordOf(event["c"]))) {
      const held = states.get(entity);
      if (held === undefined) continue;
      const [plus, minus] = [recordOf(recordOf(value)["+"]), recordOf(recordOf(value)["-"])];
      const [before, wasAway] = [held.state, isAway(held)];
      if (plus["s"] !== undefined) held.state = String(plus["s"]);
      const [came, went] = [recordOf(plus["a"]), listOf(minus["a"]).map(String)];
      Object.assign(held.attributes, came);
      for (const name of went) delete held.attributes[name];
      takeTimes(held, plus);
      isOther ||= wasAway !== isAway(held) || [...Object.keys(came), ...went].some((name) => SAYS_WHAT.has(name));
      changed.push(entity);
      // The state of a button is when it was pressed last: the first that is read is no press now, nor is one after it was away.
      const its = partOf.get(entity);
      const isPress = domainOf(entity) === "event" && held.state !== before && !Number.isNaN(Date.parse(before));
      if (isPress && its !== undefined && !Number.isNaN(Date.parse(held.state)))
        hears?.pressed({ id: its.thing, part: its.part, ...(isDoorbell(held) ? { isDoorbell: true } : {}) });
    }
    for (const entity of listOf(event["r"]).map(String)) isOther = states.delete(entity) || isOther;
    if (isOther) tellThings();
    for (const entity of changed) tellEntity(entity);
  };

  /** One connection, once it is let in, until it ends. */
  const live = async (over: HomeAssistantWire): Promise<string> => {
    let unfollow: { readonly entities: string; readonly stop: () => void } | undefined;
    /** Hears of the entities that its things are made of, and of no other. */
    const follow = async (): Promise<void> => {
      const entities = [...partOf.keys()].toSorted();
      if (unfollow?.entities === entities.join()) return;
      unfollow?.stop();
      unfollow = undefined;
      if (entities.length === 0) return;
      const stop = await over.follow("subscribe_entities", { entity_ids: entities }, onEntities);
      unfollow = { entities: entities.join(), stop };
    };
    const read = async (): Promise<void> => {
      const [areas = [], devices = [], entities = []] = await Promise.all(
        ["area", "device", "entity"].map(async (list) => listOf(await over.ask(`config/${list}_registry/list`))),
      );
      registries = { areas, devices, entities };
      takeStates(await over.ask("get_states"));
    };
    /** One reading after another. */
    let reading: Promise<unknown> = Promise.resolve();
    const again = (): void => {
      reading = reading
        .then(async () => {
          await read();
          tellThings();
          for (const entity of partOf.keys()) tellEntity(entity);
          await follow();
        })
        .catch(() => over.close());
    };
    let settling: ReturnType<typeof setTimeout> | undefined;
    const settles = (): void => {
      clearTimeout(settling);
      settling = setTimeout(() => again(), settlesMs);
    };
    const stops: (() => void)[] = [];
    try {
      await read();
      hears?.back();
      tellThings();
      wire = over;
      await follow();
      // Whoever is signed in may not be let hear of it: what is new is then found as the states are read.
      for (const event_type of REGISTRY_EVENTS) await over.follow("subscribe_events", { event_type }, settles).catch(() => undefined);
      stops.push(every(() => void over.ask("ping", {}, ASK_WITHIN_MS).catch(() => over.close()), ASK_EVERY_MS));
      stops.push(every(() => again(), HEARD_EVERY_MS));
      return await over.ended;
    } finally {
      clearTimeout(settling);
      for (const stop of stops) stop();
    }
  };
  const once = async (signal: AbortSignal): Promise<Ending> => {
    let over: HomeAssistantWire | undefined;
    const close = (): void => over?.close();
    signal.addEventListener("abort", close, { once: true });
    let key: string | undefined;
    try {
      key = await token(refused);
      if (key === undefined) return { refused: true, reason: "nobody is signed in to Home Assistant", authed: false };
      over = await openHomeAssistant(url, key, connect);
      if (signal.aborted) close();
      refused = undefined;
      return { refused: false, reason: await live(over), authed: true };
    } catch (error) {
      if (!(error instanceof HomeAssistantSignedOut)) return { refused: false, reason: errorMessage(error), authed: false };
      // Its time may only have been over: another is asked for at once, and only that one's refusal is the last word.
      const isLast = refused !== undefined;
      refused = key;
      return { refused: isLast, reason: "Home Assistant lets Tavi in no more", authed: !isLast };
    } finally {
      wire = undefined;
      signal.removeEventListener("abort", close);
      close();
    }
  };

  const entityOf = ({ id: thing, part }: { readonly id: string; readonly part: string }): string | undefined =>
    told.get(thing)?.thing.entities.get(part);
  /** Why one cannot be told, before anything is sent. */
  const refusalOf = (to: { readonly id: string; readonly part: string }, trait: SetTrait): ThingRefusal | undefined => {
    const description = told.get(to.id)?.thing.description;
    if (description === undefined) return "gone";
    if (!description.has.some((one) => one.part === to.part && one.trait === trait)) return "cannot";
    return description.there ? undefined : "notThere";
  };
  /** Tells all of one domain at once; why it was refused, where it was. */
  const call = async (
    over: HomeAssistantWire,
    entities: readonly string[],
    trait: SetTrait,
    value: ThingValue,
  ): Promise<ThingRefusal | undefined> => {
    const [first] = entities;
    const does = first === undefined ? undefined : serviceFor(first, trait, value);
    if (first === undefined || does === undefined) return "cannot";
    const { service, data: service_data } = does;
    try {
      await over.ask("call_service", { domain: domainOf(first), service, service_data, target: { entity_id: entities } }, COMMAND_MS);
      return undefined;
    } catch (error) {
      // Of several it does not say which could not: each says itself whether it took.
      if (error instanceof HomeAssistantRefused) return entities.length > 1 ? undefined : (REFUSES[error.message] ?? "failed");
      return wire === over ? undefined : "down";
    }
  };

  return {
    id,
    // What it has is there without being added, and what is new to it is added there.
    find: async () => [],
    add: async () => ({ ok: false, stage: "finding", why: "failed" }),
    start: async (its, signal) => {
      hears = its;
      await keepConnected({ signal, once: async () => await once(signal), down: (reason) => its.down(reason), sleep });
    },
    set: async (to, trait, value) => {
      const over = wire;
      const sent = to.map((one): ThingSent & { readonly entity?: string } => {
        const why = over === undefined ? "down" : refusalOf(one, trait);
        const entity = entityOf(one);
        if (why !== undefined || entity === undefined) return { ...one, refused: why ?? "gone" };
        return { ...one, entity };
      });
      const groups = groupedBy(
        sent.flatMap(({ entity }) => (entity === undefined ? [] : [entity])),
        domainOf,
      );
      const refusals = new Map<string, ThingRefusal | undefined>();
      await Promise.all(
        [...groups.values()].map(async (entities) => {
          const why = over === undefined ? "down" : await call(over, entities, trait, value);
          for (const entity of entities) refusals.set(entity, why);
        }),
      );
      return sent.map(({ entity, ...one }) => {
        const why = entity === undefined ? undefined : refusals.get(entity);
        return why === undefined ? one : { ...one, refused: why };
      });
    },
    blink: async (thing) => {
      const [description, over] = [told.get(thing)?.thing, wire];
      const entity = [...(description?.entities.values() ?? [])].find((one) => {
        const state = states.get(one);
        return state !== undefined && canFlash(one, state);
      });
      if (entity === undefined || over === undefined) return false;
      const flashes = { domain: "light", service: "turn_on", service_data: { flash: "long" }, target: { entity_id: entity } };
      return await over.ask("call_service", flashes, COMMAND_MS).then(
        () => true,
        () => false,
      );
    },
    // It stays in Home Assistant: only the home forgets it.
    remove: async () => true,
  };
}
