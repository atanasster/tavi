import { createHash } from "node:crypto";
import { connect as connectTcp, type Socket } from "node:net";
import { connect as connectTls } from "node:tls";

import { HOME_ASSISTANT_ENTITY_PATTERN, isMeterTrait, type ThingDescription, type ThingHears, type ThingProvider } from "@tavi/contracts";
import { definedOnly, errorMessage, groupedBy } from "@tavi/contracts/util";

import { factOf, isDoorbell, readEntity, valueOf, type EntityState } from "./home-assistant-model.js";
import { connectPacket, disconnectPacket, type InPacket, packetReader, pingPacket, pubackPacket, subscribePacket } from "./mqtt-wire.js";
import { defaultEvery, defaultSleep, type Ending, keepConnected } from "./reconnect.js";
import { recordOf } from "./record.js";

/**
 * The sensors and the meters that say how they are at an MQTT broker, in the form that Home Assistant's discovery gave it
 * (Zigbee2MQTT, ESPHome, Tasmota). What each is stands under `<prefix>/<component>/[<node>/]<object>/config`, with the topic
 * that its state comes on; those of one device are one thing. Tavi hears and tells nothing: whoever wants a light of theirs
 * switched brings it by Home Assistant, or by a hub that speaks Matter.
 *
 * A message that comes is a sign that its sensor is there, unless it says itself when that was heard (`last_seen`):
 * Zigbee2MQTT says every state again as it starts. One the broker held (retained) is none: it may be from last month, so
 * it says how the sensor was and not when it was heard. A sensor whose availability topic says that it is away is not
 * heard, and one that says it is there may be a whole bridge's word, so it is no sign of the sensor.
 */

export const MQTT = "mqtt";
/** Home Assistant's discovery prefix, which Zigbee2MQTT uses unless told otherwise. */
export const DEFAULT_DISCOVERY_PREFIX = "homeassistant";
/** How often the broker hears from Tavi; it is let go after 1.5 times this with nothing back. */
const KEEP_ALIVE_SECONDS = 60;

/** What is needed of a connection: a TCP or TLS socket's. */
export type MqttSocket = Pick<Socket, "write" | "end" | "destroy" | "on" | "once">;

export interface MqttProviderOptions {
  /** What it is called in the ids of its things. */
  readonly server: string;
  /** The broker, `mqtt://host:1883` or `mqtts://host:8883`. */
  readonly url: string;
  readonly username?: string;
  /** The password, read again before each connection; undefined when the broker takes none. */
  readonly password?: () => Promise<string | undefined>;
  readonly discoveryPrefix?: string;
  readonly now: () => Date;
  /** Opens the connection; TCP or TLS by the URL's scheme by default. */
  readonly open?: (url: URL) => MqttSocket;
  readonly sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  /** A unique client id; a random one by default. */
  readonly clientId?: string;
  /**
   * The clock the keep-alive measures silence by: monotonic, so a wall clock stepped by NTP (a board that booted at
   * the time it last saved) neither drops a live connection nor keeps a dead one. `performance.now()` by default.
   */
  readonly monotonicMs?: () => number;
  /** Runs `tick` every `ms` until the returned stop is called; an unref'd `setInterval` by default. */
  readonly every?: (tick: () => void, ms: number) => () => void;
  /** How long after it was asked for what the broker holds is taken for all of it. */
  readonly heldWithinMs?: number;
}

/** An entity's discovery config, as much of it as is read (full names or Home Assistant's abbreviations). */
interface Discovered {
  /** What it goes by: the topic of its config, which no other has. */
  readonly topic: string;
  readonly entity: string;
  readonly stateTopic: string;
  readonly deviceClass?: string;
  readonly stateClass?: string;
  readonly unit?: string;
  /** The device that it is of: its first identifier, what it is called, and who made it. */
  readonly device?: { readonly id: string; readonly name?: string; readonly maker?: string };
  readonly name?: string;
  readonly valueKey?: string;
  readonly payloadOn: string;
  readonly payloadOff: string;
  /** Where it is said whether the sensor can be reached. */
  readonly availability: readonly Availability[];
  /** One of them that says so is enough; else each has to. */
  readonly anyAvailable: boolean;
}
interface Availability {
  readonly topic: string;
  readonly valueKey?: string;
  readonly away: string;
}

const field = (config: Record<string, unknown>, name: string, short: string): unknown => config[name] ?? config[short];

/** The key a `{{ value_json.key }}` or `{{ value_json['key'] }}` template reads, or undefined for any other template. */
export function valueJsonKey(template: unknown): string | undefined {
  if (typeof template !== "string") return undefined;
  const match = /^\{\{\s*value_json(?:\.([A-Za-z_][A-Za-z0-9_]*)|\[\s*['"]([^'"]+)['"]\s*\])\s*\}\}$/.exec(template.trim());
  return match?.[1] ?? match?.[2];
}

/** An object id as Home Assistant makes an entity id of it: lower case, each run of other characters one `_`. */
export function slugOf(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

/** A topic with the config's `~` base expanded where it starts or ends it. */
function expandBase(topic: string, base: unknown): string {
  if (typeof base !== "string") return topic;
  if (topic.startsWith("~")) return `${base}${topic.slice(1)}`;
  if (topic.endsWith("~")) return `${topic.slice(0, -1)}${base}`;
  return topic;
}

/** The most places one entity's availability is read from. */
const AVAILABILITY_MAX = 8;
/** Where a config says whether the entity can be reached: a list of topics, or the one. */
function availabilityOf(config: Record<string, unknown>): readonly Availability[] {
  const list = field(config, "availability", "avty");
  const topic = field(config, "availability_topic", "avty_t");
  const away = field(config, "payload_not_available", "pl_not_avail") ?? "offline";
  const template = field(config, "availability_template", "avty_tpl");
  const entries = Array.isArray(list)
    ? list.map(recordOf).map((one) => ({
        topic: field(one, "topic", "t"),
        away: field(one, "payload_not_available", "pl_not_avail") ?? "offline",
        template: field(one, "value_template", "val_tpl"),
      }))
    : [{ topic, away, template }];
  return entries.slice(0, AVAILABILITY_MAX).flatMap((one) => {
    if (typeof one.topic !== "string") return [];
    const full = expandBase(one.topic, config["~"]);
    if (full === "" || /[+#]/.test(full)) return [];
    return [{ topic: full, away: String(one.away), ...definedOnly({ valueKey: valueJsonKey(one.template) }) }];
  });
}

/** When a message says its sensor was last heard (Zigbee2MQTT's `last_seen`: an ISO time, or milliseconds since 1970). */
function lastSeen(payload: string): number | undefined {
  if (!payload.includes("last_seen")) return undefined;
  try {
    const seen = recordOf(JSON.parse(payload))["last_seen"];
    const at = typeof seen === "number" ? seen : typeof seen === "string" ? Date.parse(seen) : Number.NaN;
    return Number.isFinite(at) ? at : undefined;
  } catch {
    return undefined;
  }
}

const textOf = (value: unknown): string | undefined => (typeof value === "string" && value.trim() !== "" ? value.trim() : undefined);
/** The device that a config says it is of. */
function deviceOf(config: Record<string, unknown>): Discovered["device"] {
  const device = recordOf(field(config, "device", "dev"));
  const ids = field(device, "identifiers", "ids");
  const id = textOf(Array.isArray(ids) ? ids[0] : ids);
  if (id === undefined) return undefined;
  return { id, ...definedOnly({ name: textOf(device["name"]), maker: textOf(field(device, "manufacturer", "mf")) }) };
}

/** A discovery message on `topic`: the entity it describes, where it is one that says how it is. */
export function discoveredEntity(prefix: string, topic: string, payload: string): Discovered | undefined {
  const parts = topic.split("/");
  if (parts[0] !== prefix || parts.at(-1) !== "config" || (parts.length !== 4 && parts.length !== 5)) return undefined;
  let config: Record<string, unknown>;
  try {
    config = recordOf(JSON.parse(payload));
  } catch {
    return undefined;
  }
  const component = parts[1] ?? "";
  const rawTopic = field(config, "state_topic", "stat_t");
  if (typeof rawTopic !== "string") return undefined;
  const stateTopic = expandBase(rawTopic, config["~"]);
  if (stateTopic === "" || /[+#]/.test(stateTopic)) return undefined;
  // By the node too, for each of a maker's devices has a `temperature`; and not by `object_id`, which many leave out and
  // which is another once somebody renames the device.
  const entity = `${component}.${slugOf(parts.slice(2, -1).join("_"))}`;
  if (!HOME_ASSISTANT_ENTITY_PATTERN.test(entity)) return undefined;
  const deviceClass = field(config, "device_class", "dev_cla");
  const unit = field(config, "unit_of_measurement", "unit_of_meas");
  const valueKey = valueJsonKey(field(config, "value_template", "val_tpl"));
  const stateClass = field(config, "state_class", "stat_cla");
  const { name } = config;
  return {
    topic,
    entity,
    stateTopic,
    ...(typeof deviceClass === "string" ? { deviceClass } : {}),
    ...(typeof stateClass === "string" ? { stateClass } : {}),
    ...(typeof unit === "string" ? { unit } : {}),
    ...definedOnly({ device: deviceOf(config), name: textOf(name) }),
    ...(valueKey === undefined ? {} : { valueKey }),
    payloadOn: String(field(config, "payload_on", "pl_on") ?? "ON"),
    payloadOff: String(field(config, "payload_off", "pl_off") ?? "OFF"),
    availability: availabilityOf(config),
    anyAvailable: field(config, "availability_mode", "avty_mode") === "any",
  };
}

/** An entity's state from a message on its state topic, as Home Assistant would hold it, or undefined. */
export function stateOf(discovered: Discovered, payload: string): string | undefined {
  let value: unknown = payload;
  if (discovered.valueKey !== undefined) {
    try {
      value = recordOf(JSON.parse(payload))[discovered.valueKey];
    } catch {
      return undefined;
    }
  }
  // The sensor does not know, which is not the same as a message that says nothing of it.
  if (value === null && !discovered.entity.startsWith("event.")) return "unknown";
  if (value === undefined || value === null || typeof value === "object") return undefined;
  const text = String(value);
  // An event's message without its type is no event.
  if (discovered.entity.startsWith("event.") && text.trim() === "") return undefined;
  if (discovered.entity.startsWith("binary_sensor."))
    return text === discovered.payloadOn ? "on" : text === discovered.payloadOff ? "off" : text === "None" ? "unknown" : undefined;
  return text;
}

const defaultOpen = (url: URL): MqttSocket => {
  const port = Number(url.port || (url.protocol === "mqtts:" ? 8883 : 1883));
  return url.protocol === "mqtts:"
    ? connectTls({ host: url.hostname, port, servername: url.hostname })
    : connectTcp({ host: url.hostname, port });
};

/** What a CONNACK's refusal means, by its return code. */
const REFUSALS: Readonly<Record<number, string>> = {
  1: "the broker does not speak MQTT 3.1.1",
  2: "the broker refused the client id",
  3: "the broker is unavailable",
  4: "the user name or password was refused",
  5: "the broker refused the connection: not authorised",
};

const LONGEST = 64;
/** `text` as it can stand in an id: itself, or what stands for it alone. */
const localOf = (text: string): string =>
  /^[A-Za-z0-9_-]+$/.test(text) && text.length <= LONGEST ? text : createHash("sha256").update(text).digest("hex").slice(0, 32);
const partOf = ({ entity }: Discovered): string => (entity.length <= LONGEST ? entity : localOf(entity));
/** What an entity is, as Home Assistant would hold it in `state`. */
const heldOf = ({ deviceClass, stateClass, unit }: Discovered, state: string): EntityState => ({
  state,
  attributes: definedOnly({ device_class: deviceClass, state_class: stateClass, unit_of_measurement: unit }),
});
/** Those that only say how they are; what can be told something is not told by Tavi. */
const COMPONENTS: ReadonlySet<string> = new Set(["binary_sensor", "sensor", "event"]);
/** What a thing is told of at once: its entities are found one by one. */
const SETTLES_MS = 100;
/** Within which a broker sends all that it holds to whoever asks. */
const HELD_WITHIN_MS = 10_000;

export function createMqttProvider(options: MqttProviderOptions): ThingProvider {
  const { discoveryPrefix: prefix = DEFAULT_DISCOVERY_PREFIX, open = defaultOpen, sleep = defaultSleep, every = defaultEvery } = options;
  const monotonicMs = options.monotonicMs ?? (() => performance.now());
  const clientId = options.clientId ?? `tavi-${Math.random().toString(36).slice(2, 10)}`;
  const id = `${MQTT}:${options.server}`;
  /** The entities by the topics that said what they are, which outlast a connection. All else of one goes by that topic too. */
  const configs = new Map<string, Discovered>();
  /** Those of them that are away. */
  const unreachable = new Set<string>();
  /** What was last told of each thing, by its id. */
  const told = new Map<string, { readonly text: string; readonly there: boolean }>();
  const thingOf = ({ device, entity }: Discovered): string => `${id}/${localOf(device?.id ?? entity.replace(".", "-"))}`;
  let hears: ThingHears | undefined;

  const describe = (its: readonly Discovered[]): ThingDescription | undefined => {
    const [first] = its;
    if (first === undefined) return undefined;
    const read = its.map((one) => ({ part: partOf(one), ...readEntity(one.entity, heldOf(one, "")) }));
    const has = read.flatMap(({ part, has: traits }) => traits.map((one) => ({ part, ...one })));
    const reads = read.flatMap(({ part, reads: senses }) => (senses === undefined ? [] : [{ part, ...senses }]));
    if (has.length + reads.length === 0) return undefined;
    const kind = has.some(({ trait }) => isMeterTrait(trait)) ? "meter" : has.length > 0 ? "switch" : "sensor";
    return {
      ...{ id: thingOf(first), kind, has },
      ...definedOnly({
        title: first.device?.name ?? first.name,
        maker: first.device?.maker,
        battery: read.find(({ isBattery }) => isBattery === true)?.part,
        reads: reads.length === 0 ? undefined : reads,
      }),
      there: !its.every(({ topic }) => unreachable.has(topic)),
    };
  };
  /** What there is now; what is as it was is not told again. */
  const tellThings = (): void => {
    const now = new Map(
      [...groupedBy(configs.values(), thingOf)].flatMap(([thing, its]) => {
        const description = describe(its.toSorted((one, other) => one.entity.localeCompare(other.entity)));
        return description === undefined ? [] : [[thing, description] as const];
      }),
    );
    for (const gone of [...told.keys()].filter((thing) => !now.has(thing))) {
      told.delete(gone);
      hears?.gone(gone);
    }
    for (const [thing, description] of now) {
      const text = JSON.stringify(description);
      const before = told.get(thing);
      if (before?.text === text) continue;
      told.set(thing, { text, there: description.there });
      hears?.thing(description);
      if (!description.there && before?.there !== false) hears?.away(thing);
    }
  };

  const once = (password: string | undefined, signal: AbortSignal): Promise<Ending> =>
    new Promise<Ending>((resolve) => {
      if (signal.aborted) {
        resolve({ refused: false, reason: "stopped", authed: false });
        return;
      }
      /** The entities found, by state topic; and which of them have said their state once. */
      const byTopic = new Map<string, Discovered[]>();
      const heard = new Set<string>();
      /** Those that said how they are before anybody was told what they are. */
      const early = new Map<string, () => void>();
      /** The entities by the topics that say whether they can be reached, and what each of those last said. */
      const availabilityOn = new Map<string, Map<string, Discovered>>();
      const reachable = new Map<string, boolean>();
      let settling: ReturnType<typeof setTimeout> | undefined;
      /** What said since this connection what it is. */
      const came = new Set<string>();
      let stillThere: ReturnType<typeof setTimeout> | undefined;
      const reader = packetReader();
      let authed = false;
      let settled = false;
      let packetId = 1;
      /** What asked for all that says what it is. */
      let asksForConfigs: number | undefined;
      let socket: MqttSocket;
      let lastHeardMs = monotonicMs();
      const end = (refused: boolean, reason: string): void => {
        if (settled) return;
        settled = true;
        clearTimeout(settling);
        clearTimeout(stillThere);
        stopPinging();
        signal.removeEventListener("abort", abort);
        try {
          // A DISCONNECT, flushed before the socket closes, tells the broker that this one left on purpose.
          if (authed) socket.end(disconnectPacket());
          else socket.destroy();
        } catch {
          socket.destroy();
        }
        resolve({ refused, reason, authed });
      };
      const abort = (): void => end(false, "stopped");
      const subscribe = (topics: readonly string[]): number => {
        packetId = (packetId % 65_535) + 1;
        socket.write(subscribePacket(packetId, topics));
        return packetId;
      };
      const settles = (): void => {
        if (settling !== undefined) return;
        settling = setTimeout(() => {
          settling = undefined;
          tellThings();
          for (const say of early.values()) say();
          early.clear();
        }, SETTLES_MS);
      };
      const said = (discovered: Discovered, payload: string, retained: boolean): void => {
        const state = stateOf(discovered, payload);
        if (state === undefined) return;
        const { topic, entity } = discovered;
        // The first state is the one held, not a change, and a retained message is an old one: a button's last press is
        // not a press now.
        const isNow = !retained && (heard.has(topic) || entity.startsWith("event."));
        heard.add(topic);
        const seenAt = lastSeen(payload) ?? (retained ? undefined : options.now().getTime());
        const of = { id: thingOf(discovered), part: partOf(discovered) };
        const say = (): void => {
          if (unreachable.has(topic)) return;
          const held = heldOf(discovered, state);
          const { has, reads, isBattery } = readEntity(entity, held);
          for (const { trait } of has) {
            const value = valueOf(trait, held);
            if (value !== undefined) hears?.value({ ...of, trait }, value, 0);
            else if (isMeterTrait(trait)) hears?.unsure(of);
            if (trait === "press" && isNow) hears?.pressed({ ...of, ...(isDoorbell(held) ? { isDoorbell: true } : {}) });
          }
          if (reads === undefined && isBattery === undefined) return;
          const fact = factOf(entity, held);
          // A probe that failed says nothing that can be shown, and what it said before is not so any more.
          if (fact === undefined) hears?.unsure(of);
          else hears?.senses(of, fact, seenAt === undefined ? undefined : Math.max(0, options.now().getTime() - seenAt));
        };
        if (settling === undefined) say();
        else early.set(topic, say);
      };
      /** A message on a topic that says whether sensors can be reached. */
      const saidOfReach = (topic: string, payload: string): void => {
        let isOther = false;
        for (const discovered of availabilityOn.get(topic)?.values() ?? []) {
          const one = discovered.availability.find((each) => each.topic === topic);
          if (one === undefined) continue;
          let text: unknown = payload;
          if (one.valueKey !== undefined)
            try {
              text = recordOf(JSON.parse(payload))[one.valueKey];
            } catch {
              continue;
            }
          const key = (each: Availability): string => `${discovered.topic} ${each.topic}`;
          reachable.set(key(one), String(text) !== one.away);
          const all = discovered.availability.map((each) => reachable.get(key(each)) ?? true);
          const isThere = discovered.anyAvailable ? all.some(Boolean) : all.every(Boolean);
          const wasThere = !unreachable.has(discovered.topic);
          if (isThere) unreachable.delete(discovered.topic);
          else unreachable.add(discovered.topic);
          isOther ||= isThere !== wasThere;
        }
        if (isOther) settles();
      };
      const followReach = (discovered: Discovered): void => {
        for (const [topic, entries] of availabilityOn)
          if (!discovered.availability.some((each) => each.topic === topic)) entries.delete(discovered.topic);
        for (const { topic } of discovered.availability) {
          const entries = availabilityOn.get(topic);
          if (entries === undefined) {
            availabilityOn.set(topic, new Map([[discovered.topic, discovered]]));
            subscribe([topic]);
            continue;
          }
          const isNew = !entries.has(discovered.topic);
          entries.set(discovered.topic, discovered);
          // Asked for again, the broker says again what it holds: the first of these sensors heard it, and this one did not.
          if (isNew) subscribe([topic]);
        }
      };
      /** An entity is read on the topic that it says now, and on no other. */
      const unread = (config: string, but?: string): void => {
        for (const [topic, entries] of byTopic)
          if (topic !== but)
            byTopic.set(
              topic,
              entries.filter((entry) => entry.topic !== config),
            );
      };
      /** What said what it is, and takes it back. */
      const forget = (config: string): void => {
        if (!configs.delete(config)) return;
        unread(config);
        unreachable.delete(config);
        for (const entries of availabilityOn.values()) entries.delete(config);
        settles();
      };
      const onConfig = (topic: string, payload: string): void => {
        const discovered = discoveredEntity(prefix, topic, payload);
        // An empty one takes back what it said.
        if (discovered === undefined || !COMPONENTS.has(discovered.entity.slice(0, discovered.entity.indexOf(".")))) return forget(topic);
        configs.set(topic, discovered);
        came.add(topic);
        unread(topic, discovered.stateTopic);
        const known = byTopic.get(discovered.stateTopic);
        byTopic.set(discovered.stateTopic, [...(known ?? []).filter((entry) => entry.topic !== topic), discovered]);
        if (known === undefined) subscribe([discovered.stateTopic]);
        followReach(discovered);
        settles();
      };
      const onPacket = (packet: InPacket): void => {
        if (packet.type === "connack") {
          if (packet.returnCode !== 0) {
            end(
              packet.returnCode === 4 || packet.returnCode === 5,
              REFUSALS[packet.returnCode] ?? `the broker refused the connection (${String(packet.returnCode)})`,
            );
            return;
          }
          authed = true;
          hears?.back();
          asksForConfigs = subscribe([`${prefix}/+/+/config`, `${prefix}/+/+/+/config`]);
          return;
        }
        if (packet.type === "suback") {
          // One topic that may not be heard is one sensor less; without the configs there is nothing.
          if (packet.packetId !== asksForConfigs) return;
          if (packet.granted.includes(0x80)) return end(false, "the broker refused the subscription");
          // What it holds follows at once: what was there before and is not among it was taken away meanwhile.
          stillThere = setTimeout(() => {
            for (const topic of [...configs.keys()]) if (!came.has(topic)) forget(topic);
          }, options.heldWithinMs ?? HELD_WITHIN_MS);
          return;
        }
        if (packet.type !== "publish") return;
        if (packet.qos === 1 && packet.packetId !== undefined) socket.write(pubackPacket(packet.packetId));
        const payload = packet.payload.toString("utf8");
        if (packet.topic.startsWith(`${prefix}/`) && packet.topic.endsWith("/config")) return onConfig(packet.topic, payload);
        saidOfReach(packet.topic, payload);
        for (const entry of byTopic.get(packet.topic) ?? []) said(entry, payload, packet.retain);
      };
      const stopPinging = every(
        () => {
          if (monotonicMs() - lastHeardMs > KEEP_ALIVE_SECONDS * 1_500) end(false, "the broker stopped answering");
          else if (authed) socket.write(pingPacket());
        },
        (KEEP_ALIVE_SECONDS * 1_000) / 2,
      );
      try {
        socket = open(new URL(options.url));
      } catch (error) {
        stopPinging();
        resolve({ refused: false, reason: errorMessage(error), authed });
        return;
      }
      signal.addEventListener("abort", abort, { once: true });
      socket.on("data", (chunk: Buffer) => {
        lastHeardMs = monotonicMs();
        let packets: InPacket[];
        try {
          packets = reader.push(chunk);
        } catch (error) {
          end(false, error instanceof Error ? `the broker sent ${error.message}` : "the broker sent a malformed packet");
          return;
        }
        for (const packet of packets) {
          if (settled) return;
          onPacket(packet);
        }
      });
      socket.on("error", (error: Error) => end(false, error.message));
      socket.on("close", () => end(false, "the connection closed"));
      socket.write(
        connectPacket({
          clientId,
          keepAliveSeconds: KEEP_ALIVE_SECONDS,
          ...(options.username === undefined ? {} : { username: options.username }),
          ...(password === undefined ? {} : { password }),
        }),
      );
    });

  return {
    id,
    find: async () => [],
    add: async () => ({ ok: false, stage: "finding", why: "failed" }),
    start: async (its, signal) => {
      hears = its;
      const password = async (): Promise<string | undefined> => await options.password?.();
      await keepConnected({
        signal,
        once: async () =>
          await password().then(
            async (secret) => await once(secret, signal),
            (error: unknown): Ending => ({ refused: false, reason: errorMessage(error), authed: false }),
          ),
        down: (reason) => its.down(reason),
        sleep,
      });
    },
    set: async (to) => to.map((one) => ({ ...one, refused: "cannot" })),
    blink: async () => false,
    // It says how it is to whoever listens: only the home forgets it.
    remove: async () => true,
  };
}
