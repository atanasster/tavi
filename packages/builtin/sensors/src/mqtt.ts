import { definedOnly, errorMessage } from "@tavi/contracts/util";
import { connect as connectTcp, type Socket } from "node:net";
import { connect as connectTls } from "node:tls";

import { HOME_ASSISTANT_ENTITY_PATTERN } from "@tavi/contracts";
import type { SensorSource, SensorSourceHandlers } from "@tavi/contracts";

import { HOME_ASSISTANT_KINDS, homeAssistantFact, homeAssistantObservation } from "./home-assistant.js";
import { connectPacket, disconnectPacket, type InPacket, packetReader, pingPacket, pubackPacket, subscribePacket } from "./mqtt-wire.js";
import { defaultEvery, defaultSleep, type Ending, keepConnected, sourceStatus } from "./reconnect.js";

/**
 * MQTT as a sensor source, for a broker that carries Home Assistant's discovery messages (Zigbee2MQTT, ESPHome,
 * Tasmota): it reads each entity's discovery config under `<prefix>/<component>/[<node>/]<object>/config`, and for the
 * entities the person listed, and no other, subscribes to its state topic. A state is mapped as Home Assistant maps it
 * (`homeAssistantObservation`), by the entity's component and device class; only kinds and numbers are kept, never a
 * name or text the broker sends.
 *
 * A message that comes is a sign that its sensor is there, unless it says itself when that was heard (`last_seen`):
 * Zigbee2MQTT says every state again as it starts. One the broker held (retained) is none: it may be from last month, so
 * it says how the sensor was and not when it was heard. A sensor whose availability topic says that it is away is not
 * heard, and one that says it is there may be a whole bridge's word, so it is no sign of the sensor.
 */

/** The source's id: every sensor it names is `mqtt:<entity id>`. */
export const MQTT_SOURCE_ID = "mqtt";
/** Home Assistant's discovery prefix, which Zigbee2MQTT uses unless told otherwise. */
export const DEFAULT_DISCOVERY_PREFIX = "homeassistant";
/** How often the broker hears from the source; it is let go after 1.5 times this with nothing back. */
const KEEP_ALIVE_SECONDS = 60;

/** What the source needs of a connection: a TCP or TLS socket's. */
export type MqttSocket = Pick<Socket, "write" | "end" | "destroy" | "on" | "once">;

export interface MqttSourceOptions {
  /** The broker, `mqtt://host:1883` or `mqtts://host:8883`. */
  readonly url: string;
  readonly entities: readonly string[];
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
}

/** An entity's discovery config, as much of it as the source reads (full names or Home Assistant's abbreviations). */
interface Discovered {
  readonly entity: string;
  readonly stateTopic: string;
  readonly deviceClass?: string;
  readonly unit?: string;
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

const recordOf = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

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

/** A discovery message on `topic`: the entity it describes, when it is one the source reads. */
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
  const objectId = field(config, "object_id", "obj_id") ?? parts.at(-2);
  const rawTopic = field(config, "state_topic", "stat_t");
  if (typeof objectId !== "string" || typeof rawTopic !== "string") return undefined;
  const stateTopic = expandBase(rawTopic, config["~"]);
  if (stateTopic === "" || /[+#]/.test(stateTopic)) return undefined;
  const entity = `${component}.${slugOf(objectId)}`;
  if (!HOME_ASSISTANT_ENTITY_PATTERN.test(entity)) return undefined;
  const deviceClass = field(config, "device_class", "dev_cla");
  const unit = field(config, "unit_of_measurement", "unit_of_meas");
  const valueKey = valueJsonKey(field(config, "value_template", "val_tpl"));
  return {
    entity,
    stateTopic,
    ...(typeof deviceClass === "string" ? { deviceClass } : {}),
    ...(typeof unit === "string" ? { unit } : {}),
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

const idOf = (entity: string): string => `${MQTT_SOURCE_ID}:${entity}`;

/** What a CONNACK's refusal means, by its return code. */
const REFUSALS: Readonly<Record<number, string>> = {
  1: "the broker does not speak MQTT 3.1.1",
  2: "the broker refused the client id",
  3: "the broker is unavailable",
  4: "the user name or password was refused",
  5: "the broker refused the connection: not authorised",
};

export function createMqttSource(options: MqttSourceOptions): SensorSource {
  const entities = [...new Set(options.entities)].filter((entity) => HOME_ASSISTANT_ENTITY_PATTERN.test(entity));
  const listed = new Set(entities);
  const sensors = entities.map(idOf);
  const prefix = options.discoveryPrefix ?? DEFAULT_DISCOVERY_PREFIX;
  const open = options.open ?? defaultOpen;
  const sleep = options.sleep ?? defaultSleep;
  const monotonicMs = options.monotonicMs ?? (() => performance.now());
  const every = options.every ?? defaultEvery;
  const clientId = options.clientId ?? `tavi-${Math.random().toString(36).slice(2, 10)}`;
  const status = sourceStatus(entities.length);
  let sent = 0;

  const once = (password: string | undefined, handlers: SensorSourceHandlers, signal: AbortSignal): Promise<Ending> =>
    new Promise<Ending>((resolve) => {
      if (signal.aborted) {
        resolve({ refused: false, reason: "stopped", authed: false });
        return;
      }
      /** The listed entities found, by state topic; and which of them have said their state once. */
      const byTopic = new Map<string, Discovered[]>();
      const heard = new Set<string>();
      /** The listed entities by the topics that say whether they can be reached, and what each of those last said. */
      const availabilityOn = new Map<string, Map<string, Discovered>>();
      const reachable = new Map<string, boolean>();
      const unreachable = new Set<string>();
      const reader = packetReader();
      let authed = false;
      let settled = false;
      let packetId = 1;
      let socket: MqttSocket;
      let lastHeardMs = monotonicMs();
      const end = (refused: boolean, reason: string): void => {
        if (settled) return;
        settled = true;
        stopPinging();
        signal.removeEventListener("abort", abort);
        try {
          // A DISCONNECT, flushed before the socket closes, tells the broker the source left on purpose.
          if (authed) socket.end(disconnectPacket());
          else socket.destroy();
        } catch {
          socket.destroy();
        }
        resolve({ refused, reason, authed });
      };
      const abort = (): void => end(false, "stopped");
      const subscribe = (topics: readonly string[]): void => {
        packetId = (packetId % 65_535) + 1;
        socket.write(subscribePacket(packetId, topics));
      };
      const said = (discovered: Discovered, payload: string, retained: boolean): void => {
        const state = stateOf(discovered, payload);
        if (state === undefined) return;
        // The first state is the one held, not a change, and a retained message is an old one: a button's last press is
        // not a press now.
        const changed = !retained && (heard.has(discovered.entity) || discovered.entity.startsWith("event."));
        heard.add(discovered.entity);
        const attributes = {
          ...(discovered.deviceClass === undefined ? {} : { device_class: discovered.deviceClass }),
          ...(discovered.unit === undefined ? {} : { unit_of_measurement: discovered.unit }),
        };
        const nowAt = options.now().getTime();
        const seenAt = lastSeen(payload) ?? (retained ? undefined : nowAt);
        const fact = homeAssistantFact(discovered.entity, state, attributes);
        // A probe that failed says nothing a page can show, and what it said before is not so any more.
        if (fact === undefined) handlers.silent?.([idOf(discovered.entity)]);
        else
          handlers.heard?.({
            sensor: idOf(discovered.entity),
            fact,
            ...definedOnly({ ageMs: seenAt === undefined ? undefined : Math.max(0, nowAt - seenAt) }),
          });
        const observation = homeAssistantObservation(discovered.entity, state, attributes, changed);
        if (observation === undefined) return;
        sent += 1;
        handlers.emit({ eventId: `mqtt-${String(sent)}`, sensor: idOf(discovered.entity), ...observation });
      };
      /** A message on a topic that says whether sensors can be reached. */
      const saidOfReach = (topic: string, payload: string): void => {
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
          const key = (each: Availability): string => `${discovered.entity} ${each.topic}`;
          reachable.set(key(one), String(text) !== one.away);
          const all = discovered.availability.map((each) => reachable.get(key(each)) ?? true);
          const there = discovered.anyAvailable ? all.some(Boolean) : all.every(Boolean);
          // Said to be there while it never was away, it may still be one that does not know how it is.
          if (there) {
            if (unreachable.delete(discovered.entity)) handlers.back?.([idOf(discovered.entity)]);
          } else {
            unreachable.add(discovered.entity);
            handlers.silent?.([idOf(discovered.entity)]);
          }
        }
      };
      const followReach = (discovered: Discovered): void => {
        for (const [topic, entries] of availabilityOn)
          if (!discovered.availability.some((each) => each.topic === topic)) entries.delete(discovered.entity);
        for (const { topic } of discovered.availability) {
          const entries = availabilityOn.get(topic);
          if (entries === undefined) {
            availabilityOn.set(topic, new Map([[discovered.entity, discovered]]));
            subscribe([topic]);
            continue;
          }
          const isNew = !entries.has(discovered.entity);
          entries.set(discovered.entity, discovered);
          // Asked for again, the broker says again what it holds: the first of these sensors heard it, and this one did not.
          if (isNew) subscribe([topic]);
        }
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
          status.connected();
          subscribe([`${prefix}/+/+/config`, `${prefix}/+/+/+/config`]);
          return;
        }
        if (packet.type === "suback") {
          if (packet.granted.includes(0x80)) end(false, "the broker refused the subscription");
          return;
        }
        if (packet.type !== "publish") return;
        if (packet.qos === 1 && packet.packetId !== undefined) socket.write(pubackPacket(packet.packetId));
        const payload = packet.payload.toString("utf8");
        const discovered = discoveredEntity(prefix, packet.topic, payload);
        if (discovered !== undefined) {
          if (!listed.has(discovered.entity)) return;
          // An entity found again may have moved: it is read on its new topic only.
          for (const [topic, entries] of byTopic) {
            if (topic === discovered.stateTopic) continue;
            const kept = entries.filter((entry) => entry.entity !== discovered.entity);
            if (kept.length !== entries.length) byTopic.set(topic, kept);
          }
          const known = byTopic.get(discovered.stateTopic);
          if (known === undefined) {
            byTopic.set(discovered.stateTopic, [discovered]);
            subscribe([discovered.stateTopic]);
          } else byTopic.set(discovered.stateTopic, [...known.filter((entry) => entry.entity !== discovered.entity), discovered]);
          followReach(discovered);
          return;
        }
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
    id: MQTT_SOURCE_ID,
    kinds: HOME_ASSISTANT_KINDS,
    async start(handlers, signal) {
      await keepConnected({
        signal,
        secret: options.password ?? (async () => undefined),
        secretRequired: options.password !== undefined,
        missingReason: "no password is stored",
        once: async (password) => await once(password, handlers, signal),
        status,
        down: () => handlers.down(sensors),
        sleep,
      });
    },
    status: status.get,
  };
}
