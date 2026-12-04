import { HOME_ASSISTANT_ENTITY_PATTERN } from "@tavi/contracts";
import type { SensorSource, SensorSourceEmission, SensorSourceStatus } from "@tavi/plugin-types";

/**
 * Home Assistant as a sensor source: its WebSocket API, one long-lived access token, and `subscribe_entities` for the
 * entities the person listed and no other, so the server sends only theirs. Each state is mapped by the entity's
 * domain and `device_class` to a kind from the registry: presence, a door or window, an alarm, a reading, a button or
 * a doorbell. Nothing Home Assistant names reaches the observation: no friendly name, no state text, only the kind,
 * numbers, and the entity id the person listed.
 */

/** The source's id: every sensor it names is `ha:<entity id>`. */
export const HOME_ASSISTANT_SOURCE_ID = "ha";

/** The kinds a Home Assistant source may send. */
export const HOME_ASSISTANT_KINDS = [
  "presence.entered",
  "presence.left",
  "contact.opened",
  "contact.closed",
  "safety.smoke",
  "safety.co",
  "safety.water",
  "env.reading",
  "button.pressed",
  "audio.event",
] as const;

/** The first wait before connecting again, doubled each time it fails, up to `RECONNECT_MAX_MS`. */
export const RECONNECT_FIRST_MS = 1_000;
export const RECONNECT_MAX_MS = 60_000;
/** How long before trying a refused token again: the person may have stored a new one. */
export const REFUSED_RETRY_MS = 5 * 60_000;
/** The largest message parsed; a bigger one ends the connection, and the doctor says why. */
export const MAX_MESSAGE_BYTES = 256 * 1024;

/** What the source needs of a WebSocket: the browser's API, which Node has. */
export interface SocketLike {
  onopen: ((event: unknown) => void) | null;
  onmessage: ((event: { readonly data: unknown }) => void) | null;
  onclose: ((event: unknown) => void) | null;
  onerror: ((event: unknown) => void) | null;
  send(data: string): void;
  close(): void;
}

export interface HomeAssistantSourceOptions {
  /** Home Assistant's address, such as `http://homeassistant.local:8123`. */
  readonly url: string;
  readonly entities: readonly string[];
  /** The long-lived access token, read again before each connection; undefined when none is stored. */
  readonly token: () => Promise<string | undefined>;
  readonly now: () => Date;
  /** Opens a WebSocket; Node's own by default. */
  readonly connect?: (url: string) => SocketLike;
  /** Waits `ms`, or less when `signal` aborts; `setTimeout` by default. */
  readonly sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
}

/** `url`'s WebSocket endpoint: `ws` for `http`, `wss` for `https`, and `/api/websocket` under its path. */
export function homeAssistantSocketUrl(url: string): string {
  const parsed = new URL(url);
  const scheme = parsed.protocol === "https:" || parsed.protocol === "wss:" ? "wss:" : "ws:";
  const path = parsed.pathname.replace(/\/+$/, "");
  return `${scheme}//${parsed.host}${path}/api/websocket`;
}

type Attributes = Readonly<Record<string, unknown>>;
type Observation = Pick<SensorSourceEmission, "kind" | "data">;

const BINARY_KINDS: Readonly<Record<string, readonly [on: string | undefined, off: string | undefined]>> = {
  occupancy: ["presence.entered", "presence.left"],
  presence: ["presence.entered", "presence.left"],
  motion: ["presence.entered", "presence.left"],
  door: ["contact.opened", "contact.closed"],
  window: ["contact.opened", "contact.closed"],
  opening: ["contact.opened", "contact.closed"],
  garage_door: ["contact.opened", "contact.closed"],
  // An alarm that stops is not said: it lapses when Home Assistant stops saying it.
  smoke: ["safety.smoke", undefined],
  carbon_monoxide: ["safety.co", undefined],
  moisture: ["safety.water", undefined],
};

const READINGS: Readonly<Record<string, string>> = {
  temperature: "temperatureC",
  humidity: "humidityPct",
  illuminance: "illuminanceLux",
  carbon_dioxide: "co2Ppm",
  aqi: "airQualityIndex",
  sound_pressure: "noiseDb",
};

/**
 * What an entity's state says, as a kind and its data, or undefined when it says nothing Tavi reads. `changed` is
 * false for the state as first read: a button or a doorbell is pressed only when its state changes.
 */
export function homeAssistantObservation(
  entityId: string,
  state: string,
  attributes: Attributes,
  changed: boolean,
): Observation | undefined {
  if (state === "unavailable" || state === "unknown") return undefined;
  const domain = entityId.slice(0, entityId.indexOf("."));
  const deviceClass = typeof attributes["device_class"] === "string" ? attributes["device_class"] : undefined;
  if (domain === "binary_sensor" && deviceClass !== undefined) {
    const kinds = BINARY_KINDS[deviceClass];
    const kind = state === "on" ? kinds?.[0] : state === "off" ? kinds?.[1] : undefined;
    return kind === undefined ? undefined : { kind };
  }
  if (domain === "sensor" && deviceClass !== undefined) {
    const quantity = READINGS[deviceClass];
    const value = Number(state);
    if (quantity === undefined || state.trim() === "" || !Number.isFinite(value)) return undefined;
    const celsius = quantity === "temperatureC" && attributes["unit_of_measurement"] === "°F" ? ((value - 32) * 5) / 9 : value;
    return { kind: "env.reading", data: { quantity, value: Math.round(celsius * 10) / 10 } };
  }
  if (domain === "event" && changed) {
    if (deviceClass === "doorbell") return { kind: "audio.event", data: { label: "doorbell" } };
    if (deviceClass === "button") return { kind: "button.pressed" };
  }
  return undefined;
}

const defaultSleep = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    const timer = setTimeout(done, ms);
    function done(): void {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done, { once: true });
  });

const defaultConnect = (url: string): SocketLike => new WebSocket(url) as unknown as SocketLike;

interface EntityState {
  state: string;
  attributes: Record<string, unknown>;
}

const recordOf = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

/** How one connection ended: closed or failed (try again soon), or the token was refused (try again much later). */
type Ending = { readonly refused: boolean; readonly reason: string; readonly authed: boolean };

/** How long before asking for the token again when none is stored: soon, as the person was just told to store one. */
export const NO_TOKEN_RETRY_MS = 10_000;

export function createHomeAssistantSource(options: HomeAssistantSourceOptions): SensorSource {
  const entities = [...new Set(options.entities)].filter((entity) => HOME_ASSISTANT_ENTITY_PATTERN.test(entity));
  const listed = new Set(entities);
  const sensors = entities.map((entity) => `${HOME_ASSISTANT_SOURCE_ID}:${entity}`);
  const connect = options.connect ?? defaultConnect;
  const sleep = options.sleep ?? defaultSleep;
  let status: { -readonly [Key in keyof SensorSourceStatus]: SensorSourceStatus[Key] } = { state: "connecting", sensors: entities.length };
  let sent = 0;

  /** One connection, until it closes or `signal` aborts. */
  const once = (token: string, handlers: Parameters<SensorSource["start"]>[0], signal: AbortSignal): Promise<Ending> =>
    new Promise<Ending>((resolve) => {
      const known = new Map<string, EntityState>();
      let authed = false;
      let settled = false;
      let socket: SocketLike;
      const end = (ending: Omit<Ending, "authed">): void => {
        if (settled) return;
        settled = true;
        signal.removeEventListener("abort", abort);
        try {
          socket.close();
        } catch {
          // Already closed.
        }
        resolve({ ...ending, authed });
      };
      const abort = (): void => end({ refused: false, reason: "stopped" });
      const said = (entity: string, changed: boolean): void => {
        const current = known.get(entity);
        if (current === undefined || !listed.has(entity)) return;
        const observation = homeAssistantObservation(entity, current.state, current.attributes, changed);
        if (observation === undefined) return;
        sent += 1;
        status = { ...status, lastEventAt: options.now().toISOString() };
        handlers.emit({ eventId: `ha-${String(sent)}`, sensor: `${HOME_ASSISTANT_SOURCE_ID}:${entity}`, ...observation });
      };
      const onEntities = (event: Record<string, unknown>): void => {
        // Added: the whole state. Changed: what was added (`+`) and removed (`-`) since.
        for (const [entity, value] of Object.entries(recordOf(event["a"]))) {
          const added = recordOf(value);
          known.set(entity, { state: String(added["s"] ?? ""), attributes: { ...recordOf(added["a"]) } });
          said(entity, false);
        }
        for (const [entity, value] of Object.entries(recordOf(event["c"]))) {
          const current = known.get(entity);
          if (current === undefined) continue;
          const plus = recordOf(recordOf(value)["+"]);
          const minus = recordOf(recordOf(value)["-"]);
          const stateChanged = plus["s"] !== undefined && String(plus["s"]) !== current.state;
          if (plus["s"] !== undefined) current.state = String(plus["s"]);
          Object.assign(current.attributes, recordOf(plus["a"]));
          for (const key of Array.isArray(minus["a"]) ? minus["a"] : []) delete current.attributes[String(key)];
          if (stateChanged) said(entity, true);
        }
        for (const entity of Array.isArray(event["r"]) ? event["r"] : []) known.delete(String(entity));
      };
      const onMessage = (text: string): void => {
        let message: Record<string, unknown>;
        try {
          message = recordOf(JSON.parse(text));
        } catch {
          return;
        }
        switch (message["type"]) {
          case "auth_required":
            socket.send(JSON.stringify({ type: "auth", access_token: token }));
            return;
          case "auth_ok":
            authed = true;
            status = { ...status, state: "connected" };
            delete status.reason;
            socket.send(JSON.stringify({ id: 1, type: "subscribe_entities", entity_ids: entities }));
            return;
          case "auth_invalid":
            end({ refused: true, reason: "the token was refused" });
            return;
          case "result":
            if (message["id"] === 1 && message["success"] === false) end({ refused: false, reason: "the subscription was refused" });
            return;
          case "event":
            if (message["id"] === 1) onEntities(recordOf(message["event"]));
            return;
        }
      };
      // Stopped while the token was read: no connection is opened.
      if (signal.aborted) {
        resolve({ refused: false, reason: "stopped", authed });
        return;
      }
      try {
        socket = connect(homeAssistantSocketUrl(options.url));
      } catch (error) {
        resolve({ refused: false, reason: error instanceof Error ? error.message : String(error), authed });
        return;
      }
      signal.addEventListener("abort", abort, { once: true });
      socket.onmessage = (event) => {
        const text = typeof event.data === "string" ? event.data : Buffer.isBuffer(event.data) ? event.data.toString("utf8") : undefined;
        if (text === undefined) return;
        if (Buffer.byteLength(text) > MAX_MESSAGE_BYTES) {
          end({ refused: false, reason: "Home Assistant sent a message larger than 256 KiB" });
          return;
        }
        onMessage(text);
      };
      socket.onerror = () => end({ refused: false, reason: "the connection failed" });
      socket.onclose = () => end({ refused: false, reason: "the connection closed" });
    });

  return {
    id: HOME_ASSISTANT_SOURCE_ID,
    kinds: HOME_ASSISTANT_KINDS,
    async start(handlers, signal) {
      let wait = RECONNECT_FIRST_MS;
      while (!signal.aborted) {
        status = { ...status, state: "connecting" };
        const token = await options.token().catch(() => undefined);
        const missing = token === undefined || token === "";
        const ending: Ending = missing
          ? { refused: true, reason: "no token is stored", authed: false }
          : await once(token, handlers, signal);
        if (signal.aborted) break;
        // What it said goes stale: nothing from it is current while it is down.
        handlers.down(sensors);
        status = { ...status, state: ending.refused ? "refused" : "down", reason: ending.reason };
        if (ending.authed) wait = RECONNECT_FIRST_MS;
        await sleep(missing ? NO_TOKEN_RETRY_MS : ending.refused ? REFUSED_RETRY_MS : wait, signal);
        if (!ending.refused) wait = Math.min(RECONNECT_MAX_MS, wait * 2);
      }
      handlers.down(sensors);
    },
    status: () => ({ ...status }),
  };
}
