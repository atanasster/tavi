import { createHash } from "node:crypto";

import {
  THING_TRAITS,
  thingCodesIn,
  type SetTrait,
  type ThingAddFail,
  type ThingAdded,
  type ThingAddStage,
  type ThingCandidate,
  type ThingDescription,
  type ThingHandedOver,
  type ThingHears,
  type ThingProvider,
  type ThingRefusal,
  type ThingSent,
  type ThingValue,
} from "@tavi/contracts";
import { errorMessage } from "@tavi/contracts/util";

import {
  batteryOf,
  blinks,
  CLUSTER,
  colorFeatures,
  factsOf,
  thingsOf,
  valueOf,
  XY_PARTS,
  xyOf,
  type MatterNode,
  type MatterThing,
} from "./model.js";
import { MatterRefused, openMatterWire, recordOf, type MatterAt, type MatterWire } from "./wire.js";

/**
 * Things that speak Matter, by a Matter server: Tavi's own beside it, or one that a home runs already. This translates and
 * no more; the server holds the keys, and each thing's subscription.
 */

export const MATTER = "matter";

export interface MatterProviderOptions {
  /** What this server is called in the ids of its things. */
  readonly server: string;
  readonly at: MatterAt;
  /** The first wait before it is tried again, which doubles to a minute; and how often it is asked whether it is there. */
  readonly againMs?: number;
  readonly askEveryMs?: number;
  /** How long one new thing is waited for. */
  readonly addMs?: number;
}
export interface MatterProvider extends ThingProvider {
  /** Every node that the server holds, whether or not Tavi has a use for it: what is let go of when a home is given up. */
  nodes(signal?: AbortSignal): Promise<readonly { readonly id: string; readonly title?: string }[]>;
  /** What the server says of itself: whether it has Bluetooth. */
  about(): Promise<{ readonly hasBluetooth: boolean; readonly version?: string }>;
}

const AGAIN_FIRST_MS = 1_000;
const AGAIN_MOST_MS = 60_000;
const ASK_EVERY_MS = 60_000;
/** Whoever asks something of a server that was started just now waits so long for it. */
const COMES_WITHIN_MS = 20_000;
/** A thing that has not answered a command by then is said not to have; the owner waits for its report as long. */
const COMMAND_MS = 2_000;
const FIND_MS = 15_000;
/** Bluetooth, the home's network and the thing's own start may each take half a minute. */
const ADD_MS = 180_000;
/** The server tries half a minute at the address that it is given, and then looks this long for what takes the number: twice both are within `ADD_MS`. */
const LOOKS_S = 30;
/** The server gives up by itself some time after nobody waits any more. */
const SETTLES_MS = 420_000;
const REMOVE_MS = 30_000;
const BLINK_S = 10;
/** A lamp goes there in so many tenths of a second, rather than at a stroke. */
const FADE = 3;
/** No other mark of a thing than its passcode, which is good at one alone. */
const ANY_THAT_WAITS = 0;
/** The Wi-Fi that one new thing is given is kept under this name while it is added, and taken out after. */
const WIFI = "tavi-adding";

/** What the server's own numbers of why it refused mean (`ServerErrorCode`). */
const REFUSES: Readonly<Record<number, ThingRefusal>> = { 3: "notThere", 4: "notThere", 5: "gone", 8: "cannot", 9: "cannot" };
const isFull = (text: string): boolean => /table\s*full/iu.test(text);
const failOf = (error: unknown): { readonly stage: ThingAddStage; readonly why: ThingAddFail } => {
  if (!(error instanceof MatterRefused)) return { stage: "finding", why: "failed" };
  if (isFull(error.message)) return { stage: "securing", why: "full" };
  switch (error.reason) {
    case "not-discovered":
      return { stage: "finding", why: "notFound" };
    case "invalid-payload":
      return { stage: "finding", why: "badCode" };
    case "passcode-mismatch":
      return { stage: "securing", why: "badCode" };
    case "attestation-rejected":
      return { stage: "securing", why: "failed" };
    case "timeout":
      return { stage: "joining", why: "notJoined" };
    default:
      return error.code === 8 ? { stage: "finding", why: "badCode" } : { stage: "finishing", why: "failed" };
  }
};
/** Another try cannot help where the code is wrong or the thing is full. */
const HOPELESS: ReadonlySet<ThingAddFail> = new Set(["badCode", "full"]);

const listOf = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : []);

/** Waits, or less once `signal` is aborted. */
const pause = async (ms: number, signal: AbortSignal): Promise<void> => {
  if (signal.aborted) return;
  await new Promise<void>((resolve) => {
    const over = (): void => {
      clearTimeout(timer);
      signal.removeEventListener("abort", over);
      resolve();
    };
    const timer = setTimeout(over, ms);
    signal.addEventListener("abort", over, { once: true });
  });
};

export function createMatterProvider(options: MatterProviderOptions): MatterProvider {
  const { server, at, againMs = AGAIN_FIRST_MS, askEveryMs = ASK_EVERY_MS, addMs = ADD_MS } = options;
  const id = `${MATTER}:${server}`;
  const idOf = (local: string): string => `${id}/${local}`;
  /** The node that a thing is, or is behind. */
  const nodeOf = (thing: string): number | undefined => {
    if (!thing.startsWith(`${id}/`)) return undefined;
    const node = Number(thing.slice(id.length + 1).split("-")[0]);
    return Number.isSafeInteger(node) && node > 0 ? node : undefined;
  };
  const nodes = new Map<string, { isThere: boolean; readonly attributes: Map<string, unknown> }>();
  /** What was last told of each thing, by its id. */
  const told = new Map<string, { readonly thing: MatterThing; readonly text: string }>();
  let hears: ThingHears | undefined;
  let wire: MatterWire | undefined;
  const waiting = new Set<() => void>();

  const nodeNow = (node: string): MatterNode | undefined => {
    const held = nodes.get(node);
    return held === undefined ? undefined : { id: node, ...held };
  };
  const behind = (node: string): readonly string[] =>
    [...told.keys()].filter((thing) => thing === idOf(node) || thing.startsWith(`${idOf(node)}-`));

  /** How a thing's part is: all of it, or what one cluster of it says. */
  const tellValues = (
    { description, battery }: MatterThing,
    node: MatterNode,
    only?: { readonly endpoint: number; readonly cluster: number },
  ): void => {
    if (!description.there) return;
    for (const { part, trait } of description.has) {
      if (only !== undefined && (Number(part) !== only.endpoint || THING_TRAITS[trait].cluster !== only.cluster)) continue;
      const value = valueOf(node.attributes, Number(part), trait);
      if (value !== undefined) hears?.value({ id: description.id, part, trait }, value, 0);
    }
    const parts = new Set((description.reads ?? []).map(({ part }) => part));
    for (const part of parts) {
      if (only !== undefined && Number(part) !== only.endpoint) continue;
      for (const fact of factsOf(node.attributes, Number(part))) hears?.senses({ id: description.id, part }, fact, 0);
    }
    if (battery === undefined || (only !== undefined && only.cluster !== CLUSTER.powerSource)) return;
    const pct = batteryOf(node.attributes, battery);
    if (pct !== undefined) hears?.senses({ id: description.id, part: String(battery) }, { is: "battery", pct }, 0);
  };
  /** What the things of a node are now; those that are as they were are not told again. */
  const tellNode = (name: string, changed?: { readonly endpoint: number; readonly cluster: number }): void => {
    const node = nodeNow(name);
    const now = node === undefined ? [] : thingsOf(node, idOf);
    const left = new Set(now.map(({ description }) => description.id));
    for (const thing of behind(name)) {
      if (left.has(thing)) continue;
      told.delete(thing);
      hears?.gone(thing);
    }
    if (node === undefined) return;
    for (const thing of now) {
      const { description } = thing;
      const text = JSON.stringify(description);
      const before = told.get(description.id);
      told.set(description.id, { thing, text });
      const isNew = before?.text !== text;
      if (isNew) hears?.thing(description);
      if (!description.there) {
        if (before?.thing.description.there !== false) hears?.away(description.id);
        continue;
      }
      if (changed === undefined || isNew) tellValues(thing, node);
      else if (thing.endpoints.includes(changed.endpoint) || thing.battery === changed.endpoint) tellValues(thing, node, changed);
    }
  };
  const onNode = (value: unknown): string | undefined => {
    const node = recordOf(value);
    const name = String(node["node_id"] ?? "");
    if (name === "") return undefined;
    nodes.set(name, { isThere: node["available"] !== false, attributes: new Map(Object.entries(recordOf(node["attributes"]))) });
    tellNode(name);
    return name;
  };
  const onEvent = (event: string, data: unknown): void => {
    switch (event) {
      case "node_added":
      case "node_updated":
        onNode(data);
        return;
      case "node_removed":
        nodes.delete(String(data));
        tellNode(String(data));
        return;
      case "endpoint_removed": {
        const { node_id: node, endpoint_id: endpoint } = recordOf(data);
        const attributes = nodes.get(String(node))?.attributes;
        for (const path of [...(attributes?.keys() ?? [])]) if (path.startsWith(`${String(endpoint)}/`)) attributes?.delete(path);
        tellNode(String(node));
        return;
      }
      case "attribute_updated": {
        const [node, path, value] = listOf(data);
        const held = nodes.get(String(node));
        if (held === undefined || typeof path !== "string") return;
        held.attributes.set(path, value);
        // Whoever says something is there.
        held.isThere = true;
        const [endpoint, cluster] = path.split("/").map(Number);
        if (endpoint !== undefined && cluster !== undefined) tellNode(String(node), { endpoint, cluster });
        return;
      }
      case "node_event": {
        // A press (event 1 of a switch) is over before anything of it could be read.
        const { node_id: node, endpoint_id: endpoint, cluster_id: cluster, event_id: which } = recordOf(data);
        if (cluster !== CLUSTER.switch || which !== 1) return;
        const thing = [...told.values()].find(
          ({ thing: one }) => nodeOf(one.description.id) === Number(node) && one.endpoints.includes(Number(endpoint)),
        );
        if (thing !== undefined) hears?.pressed({ id: thing.thing.description.id, part: String(endpoint) });
        return;
      }
      default:
    }
  };

  /** One connection, until it ends; whether it got as far as hearing what there is. */
  const once = async (signal: AbortSignal): Promise<{ readonly why: string; readonly wasUp: boolean }> => {
    let opened: MatterWire;
    try {
      opened = await openMatterWire(at, onEvent);
    } catch (error) {
      return { why: errorMessage(error), wasUp: false };
    }
    const close = (): void => opened.close();
    signal.addEventListener("abort", close, { once: true });
    if (signal.aborted) close();
    let timer: NodeJS.Timeout | undefined;
    let wasUp = false;
    try {
      // All that there is, before what changes of it from then on.
      await opened.ask("start_listening", {}, COMES_WITHIN_MS, (all) => {
        wasUp = true;
        hears?.back();
        const names = new Set(listOf(all).map(onNode));
        for (const gone of [...nodes.keys()].filter((name) => !names.has(name))) {
          nodes.delete(gone);
          tellNode(gone);
        }
      });
      wire = opened;
      for (const go of waiting) go();
      // A server that hangs keeps its connection, and says of nothing that it is away.
      timer = setInterval(() => void opened.ask("server_info").catch(close), askEveryMs);
      return { why: await opened.ended, wasUp };
    } catch (error) {
      return { why: errorMessage(error), wasUp };
    } finally {
      clearInterval(timer);
      wire = undefined;
      signal.removeEventListener("abort", close);
      close();
    }
  };
  /** The connection there is, or the next one: a server that was just started takes some seconds. */
  const connected = async (signal?: AbortSignal): Promise<MatterWire> => {
    if (wire !== undefined) return wire;
    const { promise, resolve } = Promise.withResolvers<void>();
    waiting.add(resolve);
    signal?.addEventListener("abort", () => resolve(), { once: true });
    const timer = setTimeout(resolve, COMES_WITHIN_MS);
    await promise;
    clearTimeout(timer);
    waiting.delete(resolve);
    if (wire === undefined) throw new Error("the Matter server cannot be reached");
    return wire;
  };

  /** What tells one part to be so: some values take two steps. */
  const commandsOf = (
    node: string,
    endpoint: number,
    trait: SetTrait,
    value: ThingValue,
  ): readonly { readonly cluster: number; readonly name: string; readonly fields: object }[] => {
    const attributes = nodes.get(node)?.attributes ?? new Map<string, unknown>();
    if (trait === "onOff") return [{ cluster: CLUSTER.onOff, name: value === true ? "On" : "Off", fields: {} }];
    // One that is off takes it all the same, and is then lit.
    const how = { transitionTime: FADE, optionsMask: { executeIfOff: true }, optionsOverride: { executeIfOff: true } };
    const isLit = valueOf(attributes, endpoint, "onOff") === true;
    const lit = isLit ? [] : [{ cluster: CLUSTER.onOff, name: "On", fields: {} }];
    if (trait === "level") return [{ cluster: CLUSTER.level, name: "MoveToLevelWithOnOff", fields: { ...how, level: value } }];
    if (trait === "colorTemp")
      return [{ cluster: CLUSTER.color, name: "MoveToColorTemperature", fields: { ...how, colorTemperatureMireds: value } }, ...lit];
    const wanted = value as ThingValue<"color">;
    if (colorFeatures(attributes, endpoint).hue)
      return [
        { cluster: CLUSTER.color, name: "MoveToHueAndSaturation", fields: { ...how, hue: wanted.hue, saturation: wanted.saturation } },
        ...lit,
      ];
    const { x, y } = xyOf(wanted);
    return [
      {
        cluster: CLUSTER.color,
        name: "MoveToColor",
        fields: { ...how, colorX: Math.round(x * XY_PARTS), colorY: Math.round(y * XY_PARTS) },
      },
      ...lit,
    ];
  };
  const setOne = async (
    over: MatterWire,
    to: { readonly id: string; readonly part: string },
    trait: SetTrait,
    value: ThingValue,
  ): Promise<ThingSent> => {
    const { id: thing, part } = to;
    const known = told.get(thing)?.thing.description;
    const node = nodeOf(thing);
    if (known === undefined || node === undefined) return { id: thing, part, refused: "gone" };
    if (!known.has.some((one) => one.part === part && one.trait === trait)) return { id: thing, part, refused: "cannot" };
    try {
      for (const { cluster, name, fields } of commandsOf(String(node), Number(part), trait, value))
        await over.ask(
          "device_command",
          {
            node_id: node,
            endpoint_id: Number(part),
            cluster_id: cluster,
            command_name: name,
            payload: fields,
            interaction_timeout_ms: COMMAND_MS,
          },
          COMMAND_MS,
        );
      return { id: thing, part };
    } catch (error) {
      if (error instanceof MatterRefused) return { id: thing, part, refused: REFUSES[error.code] ?? "failed" };
      return { id: thing, part, refused: wire === over ? "notThere" : "down" };
    }
  };

  /**
   * Whether the server sees the thing on the network, and says so as it does: it tells nothing of how adding goes. Undefined
   * where it could not look.
   */
  const sees = async (over: MatterWire, code: string, says: () => void): Promise<boolean | undefined> => {
    try {
      const read = recordOf(await over.ask("parse_onboarding_payload", { code }));
      const wants = read["type"] === "qr" ? recordOf(listOf(read["payloads"])[0])["discriminator"] : read["short_discriminator"];
      const found = listOf(await over.ask("discover_commissionable_nodes", {}, FIND_MS)).map((one) =>
        Number(recordOf(one)["long_discriminator"]),
      );
      const isThere = found.some((one) => (read["type"] === "qr" ? one : one >> 8) === wants);
      if (isThere) says();
      return isThere;
    } catch {
      // Adding says itself what is wrong.
      return undefined;
    }
  };

  /** What the server does for one new thing cannot be called off: the next waits until it is over. */
  let commissioning: Promise<unknown> = Promise.resolve();
  type Commissioned = { readonly node: unknown; readonly byWifi: boolean } | { readonly error: unknown } | "stops" | "late";
  /** Has the server bring one in. What still comes in after nobody waits for it is let go of: a person was told that it did not. */
  const commissioned = async (
    over: MatterWire,
    by: string | ThingHandedOver,
    hasWifi: boolean,
    stops: Promise<"stops">,
    onSeen: () => void,
  ): Promise<Commissioned> => {
    let isAtIt = true;
    const seen = (): void => {
      if (isAtIt) onSeen();
    };
    const looked = typeof by === "string" ? sees(over, by, seen) : Promise.resolve(true);
    const [command, how] =
      typeof by === "string"
        ? ["commission_with_code", { code: by, network_only: !hasWifi, ...(hasWifi ? { wifi_credentials_id: WIFI } : {}) }]
        : [
            "commission_on_network",
            { setup_pin_code: by.passcode, filter_type: ANY_THAT_WAITS, ip_addr: by.address, discovery_timeout_s: LOOKS_S },
          ];
    const went = over.ask(command, how, addMs + SETTLES_MS, onNode).then<Commissioned, Commissioned>(
      // One that was on the network before had no use for it.
      async (node) => ({ node, byWifi: hasWifi && (await looked) === false }),
      (error: unknown) => ({ error }),
    );
    const { promise: late, resolve } = Promise.withResolvers<"late">();
    const timer = setTimeout(() => resolve("late"), addMs);
    const end = await Promise.race([stops, late, went]);
    clearTimeout(timer);
    isAtIt = false;
    if (end === "stops" || end === "late")
      commissioning = went.then(async (settled) => {
        if (typeof settled === "object" && "node" in settled)
          await over.ask("remove_node", { node_id: recordOf(settled.node)["node_id"] }, REMOVE_MS).catch(() => undefined);
      });
    return end;
  };

  /** What came by which code since Tavi started: the code itself is kept no longer than it takes to add what it is of. */
  const cameBy = new Map<string, string>();
  const digestOf = (code: string): string => createHash("sha256").update(code).digest("hex");

  return {
    id,
    find: async (signal) => {
      const over = await connected(signal);
      const found = listOf(await over.ask("discover_commissionable_nodes", {}, FIND_MS)).map(recordOf);
      return found.map((one, index): ThingCandidate => {
        const title = one["device_name"];
        return {
          key: String(one["instance_name"] ?? index),
          ...(typeof title === "string" && title.trim() !== "" ? { title: title.trim() } : {}),
          by: "network",
        };
      });
    },
    add: async (secret, says, signal): Promise<ThingAdded> => {
      const wifi = "code" in secret ? secret.wifi : undefined;
      // People type the digits as they are printed, in groups.
      const typed = (code: string): string => (/^[\d\s-]+$/u.test(code) ? code.replace(/[\s-]/gu, "") : code.trim());
      const all = "code" in secret ? thingCodesIn(typed(secret.code)) : [secret.handed];
      let stage: ThingAddStage = "finding";
      const goes = (to: ThingAddStage): void => {
        if (stage === to || signal.aborted) return;
        stage = to;
        says(to);
      };
      type Failed = Extract<ThingAdded, { readonly ok: false }>;
      const ends = (why: ThingAddFail): Failed => ({ ok: false, stage, why: signal.aborted ? "stopped" : why });
      const { promise: stops, resolve: stop } = Promise.withResolvers<"stops">();
      const isOver = (): void => stop("stops");
      signal.addEventListener("abort", isOver, { once: true });
      if (signal.aborted) isOver();
      let over: MatterWire | undefined;
      says("finding");
      try {
        if ((await Promise.race([stops, commissioning])) === "stops") return ends("stopped");
        over = await connected(signal);
        if (wifi !== undefined) {
          // Without it the server looks on the network alone, and says that nothing is there.
          if (recordOf(await over.ask("server_info"))["bluetooth_enabled"] !== true) return ends("noBluetooth");
          await over.ask("set_wifi_credentials", { id: WIFI, ssid: wifi.name, credentials: wifi.password });
        }
        const its = over;
        /** Brings one in: the node that it is, or why not. `isOver`: the server may be at it still, or nobody wants the next. */
        const addOne = async (
          by: string | ThingHandedOver,
        ): Promise<{ readonly node: unknown; readonly byWifi: boolean } | { readonly failed: Failed; readonly isOver: boolean }> => {
          // One in five of the tries of this server failed for no reason that was found, and the next was well.
          for (let isLast = false; ; isLast = true) {
            const end = await commissioned(its, by, wifi !== undefined, stops, () => goes("securing"));
            if (end === "stops" || end === "late") return { failed: ends("failed"), isOver: true };
            if ("node" in end) return end;
            const failed: Failed = { ok: false, ...failOf(end.error) };
            const isRefused = end.error instanceof MatterRefused;
            if (isLast || !isRefused || HOPELESS.has(failed.why)) return { failed, isOver: !isRefused };
          }
        };
        const came: ThingDescription[] = [];
        const takeAll = (node: string): void => {
          for (const thing of behind(node)) {
            const known = told.get(thing);
            if (known !== undefined) came.push(known.thing.description);
          }
        };
        let first: Failed | undefined;
        let [added, byWifi] = [0, false];
        // Of a pack, those that come are kept whatever becomes of the others.
        for (const by of all) {
          const was = typeof by === "string" ? cameBy.get(digestOf(by)) : undefined;
          // One that is in already offers itself no more: looking for it would only take the time of the others.
          if (was !== undefined && nodes.has(was)) {
            added += 1;
            takeAll(was);
            continue;
          }
          goes("finding");
          const end = await addOne(by);
          if ("failed" in end) {
            first ??= end.failed;
            if (end.isOver) break;
            continue;
          }
          goes("finishing");
          added += 1;
          byWifi ||= end.byWifi;
          const node = String(recordOf(end.node)["node_id"] ?? "");
          if (typeof by === "string") cameBy.set(digestOf(by), node);
          takeAll(node);
        }
        if (added === 0) return signal.aborted ? ends("stopped") : (first ?? ends("badCode"));
        const missing = all.length - added;
        return { ok: true, things: came, ...(byWifi ? { byWifi: true } : {}), ...(missing === 0 ? {} : { missing }) };
      } catch {
        return ends("failed");
      } finally {
        signal.removeEventListener("abort", isOver);
        // One that is being added has been given it by now.
        if (wifi !== undefined) await over?.ask("remove_wifi_credentials", { id: WIFI }).catch(() => undefined);
      }
    },
    start: async (its, signal) => {
      hears = its;
      let wait = againMs;
      try {
        while (!signal.aborted) {
          const { why, wasUp } = await once(signal);
          if (signal.aborted) break;
          its.down(why);
          if (wasUp) wait = againMs;
          await pause(wait, signal);
          wait = Math.min(AGAIN_MOST_MS, wait * 2);
        }
      } finally {
        hears = undefined;
        nodes.clear();
        told.clear();
      }
    },
    set: async (to, trait, value) => {
      const over = wire;
      if (over === undefined) return to.map(({ id: thing, part }) => ({ id: thing, part, refused: "down" }));
      return await Promise.all(to.map(async (one) => await setOne(over, one, trait, value)));
    },
    blink: async (thing) => {
      const known = told.get(thing)?.thing;
      const node = nodes.get(String(nodeOf(thing)));
      const part = known === undefined || node === undefined ? undefined : blinks(node.attributes, known.endpoints);
      if (part === undefined) return false;
      const over = await connected();
      try {
        await over.ask("device_command", {
          ...{ node_id: nodeOf(thing), endpoint_id: part, cluster_id: CLUSTER.identify, command_name: "Identify" },
          payload: { identifyTime: BLINK_S },
        });
        return true;
      } catch {
        return false;
      }
    },
    remove: async (thing) => {
      const node = nodeOf(thing);
      if (node === undefined) return false;
      const over = await connected();
      // The server forgets one that does not answer without a word of it, and that one goes on believing that it is this home's.
      const answers = await over.ask("get_matter_fabrics", { node_id: node }).then(
        () => true,
        () => false,
      );
      await over.ask("remove_node", { node_id: node }, REMOVE_MS);
      nodes.delete(String(node));
      tellNode(String(node));
      return answers;
    },
    nodes: async (signal) => {
      await connected(signal);
      return [...nodes.keys()].map((name) => {
        const title = nodes.get(name)?.attributes.get("0/40/3");
        return { id: idOf(name), ...(typeof title === "string" && title !== "" ? { title } : {}) };
      });
    },
    about: async () => {
      const info = recordOf(await (await connected()).ask("server_info"));
      const version = info["sdk_version"];
      return { hasBluetooth: info["bluetooth_enabled"] === true, ...(typeof version === "string" ? { version } : {}) };
    },
  };
}
