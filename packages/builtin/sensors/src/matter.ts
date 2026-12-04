import { MATTER_ENDPOINT_PATTERN } from "@tavi/contracts";
import type { SensorSource, SensorSourceEmission, SensorSourceStatus } from "@tavi/plugin-types";

import { MAX_MESSAGE_BYTES, type SocketLike } from "./home-assistant.js";
import { defaultSleep, type Ending, keepConnected } from "./reconnect.js";

/**
 * Matter as a sensor source, for a board with no Home Assistant: a client of matterjs-server's WebSocket API
 * (`ws://<host>:5580/ws`, Python Matter Server's protocol). Tavi neither runs nor installs the server. On connect it
 * sends `start_listening`, which answers every node with its attributes keyed `<endpoint>/<cluster>/<attribute>`, then
 * follows `attribute_updated` and `node_updated` events. Only the endpoints the person listed are read, each as
 * `<node id>/<endpoint>`, and mapped by the clusters on it: occupancy, a contact or a water leak (boolean state, by
 * the endpoint's device type), smoke and CO alarms, illuminance, temperature, humidity, and a switch's press. Only
 * kinds and numbers are kept. Checked against matterjs-server's ws-client model (2026-12); rs-matter-server, which
 * claims the same protocol, is untested.
 */

/** The source's id: every sensor it names is `matter:<node id>/<endpoint>`. */
export const MATTER_SOURCE_ID = "matter";

export const MATTER_KINDS = [
  "presence.entered",
  "presence.left",
  "contact.opened",
  "contact.closed",
  "safety.smoke",
  "safety.co",
  "safety.water",
  "env.reading",
  "button.pressed",
] as const;

/** The clusters read, by their decimal ids. */
const CLUSTER = {
  descriptor: 29,
  switch: 59,
  booleanState: 69,
  smokeCoAlarm: 92,
  illuminance: 1024,
  temperature: 1026,
  humidity: 1029,
  occupancy: 1030,
} as const;

/** The switch cluster's InitialPress event. */
const SWITCH_INITIAL_PRESS = 1;
/** The largest message read: a whole home's nodes come in one answer, larger than one Home Assistant message. */
const MAX_MATTER_MESSAGE_BYTES = 16 * MAX_MESSAGE_BYTES;

/** Device types that say what a boolean state means. */
const DEVICE_TYPE = { contactSensor: 21, waterLeakDetector: 67 } as const;

export interface MatterSourceOptions {
  /** The server's WebSocket, such as `ws://127.0.0.1:5580/ws`. */
  readonly url: string;
  /** Endpoints to read, `<node id>/<endpoint>`. */
  readonly endpoints: readonly string[];
  readonly now: () => Date;
  readonly connect?: (url: string) => SocketLike;
  readonly sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
}

type Attributes = ReadonlyMap<string, unknown>;
type Observation = Pick<SensorSourceEmission, "kind" | "data">;

/** The device types an endpoint's descriptor lists (each a struct, its first field the type, by name or number). */
function deviceTypesOf(attributes: Attributes, endpoint: string): number[] {
  const list = attributes.get(`${endpoint}/${String(CLUSTER.descriptor)}/0`);
  if (!Array.isArray(list)) return [];
  return list.flatMap((entry: unknown) => {
    if (entry === null || typeof entry !== "object") return [];
    const record = entry as Record<string, unknown>;
    const type = record["0"] ?? record["deviceType"];
    return typeof type === "number" ? [type] : [];
  });
}

/**
 * What one attribute of an endpoint says, as a kind and its data, or undefined. `changed` is false for the value as
 * first read: a switch's position as first read is not a press.
 */
export function matterObservation(
  attributes: Attributes,
  endpoint: string,
  cluster: number,
  attribute: number,
  changed: boolean,
): Observation | undefined {
  const value = attributes.get(`${endpoint}/${String(cluster)}/${String(attribute)}`);
  if (value === undefined || value === null) return undefined;
  const reading = (quantity: string, measured: number): Observation => ({
    kind: "env.reading",
    data: { quantity, value: Math.round(measured * 10) / 10 },
  });
  switch (cluster) {
    case CLUSTER.occupancy:
      if (attribute !== 0 || typeof value !== "number") return undefined;
      return { kind: (value & 1) === 1 ? "presence.entered" : "presence.left" };
    case CLUSTER.booleanState: {
      if (attribute !== 0 || typeof value !== "boolean") return undefined;
      const types = deviceTypesOf(attributes, endpoint);
      // A water leak detector's state is a leak, a contact sensor's is closed when true; a rain or freeze sensor's is
      // neither, and says nothing.
      if (types.includes(DEVICE_TYPE.waterLeakDetector)) return value ? { kind: "safety.water" } : undefined;
      if (types.includes(DEVICE_TYPE.contactSensor)) return { kind: value ? "contact.closed" : "contact.opened" };
      return undefined;
    }
    case CLUSTER.smokeCoAlarm:
      // SmokeState (1) and COState (2): 1 a warning, 2 critical.
      if (typeof value !== "number" || value < 1) return undefined;
      if (attribute === 1) return { kind: "safety.smoke" };
      if (attribute === 2) return { kind: "safety.co" };
      return undefined;
    case CLUSTER.illuminance:
      // 10000 × log10(lux) + 1; 0 is too dark to measure.
      if (attribute !== 0 || typeof value !== "number") return undefined;
      return reading("illuminanceLux", value === 0 ? 0 : 10 ** ((value - 1) / 10_000));
    case CLUSTER.temperature:
      if (attribute !== 0 || typeof value !== "number") return undefined;
      return reading("temperatureC", value / 100);
    case CLUSTER.humidity:
      if (attribute !== 0 || typeof value !== "number") return undefined;
      return reading("humidityPct", value / 100);
    case CLUSTER.switch:
      // CurrentPosition (1): a press moves it from 0.
      if (attribute !== 1 || typeof value !== "number" || !changed || value === 0) return undefined;
      return { kind: "button.pressed" };
    default:
      return undefined;
  }
}

/** The attributes an endpoint is read for, as `[cluster, attribute]`. */
const READ: readonly (readonly [number, number])[] = [
  [CLUSTER.occupancy, 0],
  [CLUSTER.booleanState, 0],
  [CLUSTER.smokeCoAlarm, 1],
  [CLUSTER.smokeCoAlarm, 2],
  [CLUSTER.illuminance, 0],
  [CLUSTER.temperature, 0],
  [CLUSTER.humidity, 0],
  [CLUSTER.switch, 1],
];

const defaultConnect = (url: string): SocketLike => new WebSocket(url) as unknown as SocketLike;

const recordOf = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

export function createMatterSource(options: MatterSourceOptions): SensorSource {
  const endpoints = [...new Set(options.endpoints)].filter((endpoint) => MATTER_ENDPOINT_PATTERN.test(endpoint));
  const listed = new Set(endpoints);
  const sensors = endpoints.map((endpoint) => `${MATTER_SOURCE_ID}:${endpoint}`);
  const connect = options.connect ?? defaultConnect;
  const sleep = options.sleep ?? defaultSleep;
  let status: { -readonly [Key in keyof SensorSourceStatus]: SensorSourceStatus[Key] } = { state: "connecting", sensors: endpoints.length };
  let sent = 0;

  const once = (emit: (emission: SensorSourceEmission) => void, signal: AbortSignal): Promise<Ending> =>
    new Promise<Ending>((resolve) => {
      if (signal.aborted) {
        resolve({ refused: false, reason: "stopped", authed: false });
        return;
      }
      /** Each node's attributes, by node id. */
      const nodes = new Map<string, Map<string, unknown>>();
      let listening = false;
      let settled = false;
      let socket: SocketLike;
      const end = (reason: string): void => {
        if (settled) return;
        settled = true;
        signal.removeEventListener("abort", abort);
        try {
          socket.close();
        } catch {
          // Already closed.
        }
        resolve({ refused: false, reason, authed: listening });
      };
      const abort = (): void => end("stopped");
      const say = (node: string, endpoint: string, cluster: number, attribute: number, changed: boolean): void => {
        const key = `${node}/${endpoint}`;
        const attributes = nodes.get(node);
        if (!listed.has(key) || attributes === undefined) return;
        const observation = matterObservation(attributes, endpoint, cluster, attribute, changed);
        if (observation === undefined) return;
        sent += 1;
        status = { ...status, lastEventAt: options.now().toISOString() };
        emit({ eventId: `matter-${String(sent)}`, sensor: `${MATTER_SOURCE_ID}:${key}`, ...observation });
      };
      /** A node as the server holds it: its attributes replace what was known, and each listed endpoint says its state. */
      const onNode = (value: unknown): void => {
        const node = recordOf(value);
        const id = String(node["node_id"] ?? "");
        if (id === "") return;
        const before = nodes.get(id);
        const attributes = new Map(Object.entries(recordOf(node["attributes"])));
        nodes.set(id, attributes);
        for (const endpoint of endpoints) {
          if (!endpoint.startsWith(`${id}/`)) continue;
          const local = endpoint.slice(id.length + 1);
          for (const [cluster, attribute] of READ) {
            const path = `${local}/${String(cluster)}/${String(attribute)}`;
            if (before !== undefined && JSON.stringify(before.get(path)) === JSON.stringify(attributes.get(path))) continue;
            say(id, local, cluster, attribute, before !== undefined);
          }
        }
      };
      const onMessage = (text: string): void => {
        let message: Record<string, unknown>;
        try {
          message = recordOf(JSON.parse(text));
        } catch {
          return;
        }
        // The server's own information comes first: then it is asked for every node and what changes.
        if (message["schema_version"] !== undefined && !listening) {
          socket.send(JSON.stringify({ message_id: "listen", command: "start_listening" }));
          return;
        }
        if (message["message_id"] === "listen") {
          if (message["error_code"] !== undefined) {
            end(`the server refused to listen: ${String(message["details"] ?? message["error_code"])}`);
            return;
          }
          listening = true;
          status = { ...status, state: "connected" };
          delete status.reason;
          for (const node of Array.isArray(message["result"]) ? message["result"] : []) onNode(node);
          return;
        }
        if (message["event"] === "attribute_updated" && Array.isArray(message["data"])) {
          const [node, path, value] = message["data"] as [unknown, unknown, unknown];
          if (typeof path !== "string") return;
          const id = String(node);
          const attributes = nodes.get(id);
          const [endpoint, cluster, attribute] = path.split("/");
          if (attributes === undefined || endpoint === undefined || cluster === undefined || attribute === undefined) return;
          const before = JSON.stringify(attributes.get(path));
          attributes.set(path, value);
          if (before !== JSON.stringify(value)) say(id, endpoint, Number(cluster), Number(attribute), true);
          return;
        }
        // A switch's InitialPress (event 1): a quick press may never be seen as its position changing.
        if (message["event"] === "node_event") {
          const data = recordOf(message["data"]);
          if (data["cluster_id"] !== CLUSTER.switch || data["event_id"] !== SWITCH_INITIAL_PRESS) return;
          const key = `${String(data["node_id"])}/${String(data["endpoint_id"])}`;
          if (!listed.has(key)) return;
          sent += 1;
          status = { ...status, lastEventAt: options.now().toISOString() };
          emit({ eventId: `matter-${String(sent)}`, sensor: `${MATTER_SOURCE_ID}:${key}`, kind: "button.pressed" });
          return;
        }
        if (message["event"] === "node_added" || message["event"] === "node_updated") onNode(message["data"]);
      };
      try {
        socket = connect(options.url);
      } catch (error) {
        resolve({ refused: false, reason: error instanceof Error ? error.message : String(error), authed: false });
        return;
      }
      signal.addEventListener("abort", abort, { once: true });
      socket.onmessage = (event) => {
        const text = typeof event.data === "string" ? event.data : Buffer.isBuffer(event.data) ? event.data.toString("utf8") : undefined;
        if (text === undefined) return;
        if (Buffer.byteLength(text) > MAX_MATTER_MESSAGE_BYTES) {
          end(`the server sent a message larger than ${String(MAX_MATTER_MESSAGE_BYTES / 1024 / 1024)} MiB`);
          return;
        }
        onMessage(text);
      };
      socket.onerror = () => end("the connection failed");
      socket.onclose = () => end("the connection closed");
    });

  return {
    id: MATTER_SOURCE_ID,
    kinds: MATTER_KINDS,
    async start(handlers, signal) {
      await keepConnected({
        signal,
        secret: async () => undefined,
        secretRequired: false,
        missingReason: "",
        once: async () => await once(handlers.emit, signal),
        connecting: () => {
          status = { ...status, state: "connecting" };
        },
        ended: (ending) => {
          status = { ...status, state: "down", reason: ending.reason };
        },
        down: () => handlers.down(sensors),
        sleep,
      });
    },
    status: () => ({ ...status }),
  };
}
