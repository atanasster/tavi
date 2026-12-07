import { errorMessage } from "@tavi/contracts/util";
import { connect as connectTcp, type Socket } from "node:net";
import { connect as connectTls } from "node:tls";

import { HOME_ASSISTANT_ENTITY_PATTERN } from "@tavi/contracts";
import type { SensorSource, SensorSourceEmission } from "@tavi/contracts";

import { HOME_ASSISTANT_KINDS, homeAssistantObservation } from "./home-assistant.js";
import { connectPacket, disconnectPacket, type InPacket, packetReader, pingPacket, pubackPacket, subscribePacket } from "./mqtt-wire.js";
import { defaultSleep, type Ending, keepConnected, sourceStatus } from "./reconnect.js";

/**
 * MQTT as a sensor source, for a broker that carries Home Assistant's discovery messages (Zigbee2MQTT, ESPHome,
 * Tasmota): it reads each entity's discovery config under `<prefix>/<component>/[<node>/]<object>/config`, and for the
 * entities the person listed, and no other, subscribes to its state topic. A state is mapped as Home Assistant maps it
 * (`homeAssistantObservation`), by the entity's component and device class; only kinds and numbers are kept, never a
 * name or text the broker sends.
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

const defaultEvery = (tick: () => void, ms: number): (() => void) => {
  const timer = setInterval(tick, ms);
  timer.unref?.();
  return () => clearInterval(timer);
};

/** An entity's discovery config, as much of it as the source reads (full names or Home Assistant's abbreviations). */
interface Discovered {
  readonly entity: string;
  readonly stateTopic: string;
  readonly deviceClass?: string;
  readonly unit?: string;
  readonly valueKey?: string;
  readonly payloadOn: string;
  readonly payloadOff: string;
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
  if (value === undefined || value === null || typeof value === "object") return undefined;
  const text = String(value);
  // An event's message without its type is no event.
  if (discovered.entity.startsWith("event.") && text.trim() === "") return undefined;
  if (discovered.entity.startsWith("binary_sensor."))
    return text === discovered.payloadOn ? "on" : text === discovered.payloadOff ? "off" : undefined;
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

export function createMqttSource(options: MqttSourceOptions): SensorSource {
  const entities = [...new Set(options.entities)].filter((entity) => HOME_ASSISTANT_ENTITY_PATTERN.test(entity));
  const listed = new Set(entities);
  const sensors = entities.map((entity) => `${MQTT_SOURCE_ID}:${entity}`);
  const prefix = options.discoveryPrefix ?? DEFAULT_DISCOVERY_PREFIX;
  const open = options.open ?? defaultOpen;
  const sleep = options.sleep ?? defaultSleep;
  const monotonicMs = options.monotonicMs ?? (() => performance.now());
  const every = options.every ?? defaultEvery;
  const clientId = options.clientId ?? `tavi-${Math.random().toString(36).slice(2, 10)}`;
  const status = sourceStatus(entities.length);
  let sent = 0;

  const once = (password: string | undefined, emit: (emission: SensorSourceEmission) => void, signal: AbortSignal): Promise<Ending> =>
    new Promise<Ending>((resolve) => {
      if (signal.aborted) {
        resolve({ refused: false, reason: "stopped", authed: false });
        return;
      }
      /** The listed entities found, by state topic; and which of them have said their state once. */
      const byTopic = new Map<string, Discovered[]>();
      const heard = new Set<string>();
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
        const observation = homeAssistantObservation(
          discovered.entity,
          state,
          {
            ...(discovered.deviceClass === undefined ? {} : { device_class: discovered.deviceClass }),
            ...(discovered.unit === undefined ? {} : { unit_of_measurement: discovered.unit }),
          },
          changed,
        );
        if (observation === undefined) return;
        sent += 1;
        status.set({ lastEventAt: options.now().toISOString() });
        emit({ eventId: `mqtt-${String(sent)}`, sensor: `${MQTT_SOURCE_ID}:${discovered.entity}`, ...observation });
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
          return;
        }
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
        once: async (password) => await once(password, handlers.emit, signal),
        status,
        down: () => handlers.down(sensors),
        sleep,
      });
    },
    status: status.get,
  };
}
