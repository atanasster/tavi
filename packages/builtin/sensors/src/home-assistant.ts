import { definedOnly, errorMessage } from "@tavi/contracts/util";
import { HOME_ASSISTANT_ENTITY_PATTERN, homeReadingOf } from "@tavi/contracts";
import type { HomeSensorFact, SensorSource, SensorSourceEmission, SensorSourceHandlers } from "@tavi/contracts";

import { readAtMost } from "./home-assistant-camera.js";
import { defaultEvery, defaultSleep, type Ending, keepConnected, sourceStatus } from "./reconnect.js";

/**
 * Home Assistant as a sensor source: its WebSocket API, one long-lived access token, and `subscribe_entities` for the
 * entities the person listed and no other, so the server sends only theirs. Each state is mapped by the entity's
 * domain and `device_class` to a kind from the registry: presence, a door or window, an alarm, a reading, a button or
 * a doorbell. Nothing Home Assistant names reaches the observation: no friendly name, no state text, only the kind,
 * numbers, and the entity id the person listed.
 *
 * It sends a state only when that changes, so a sensor that says the same all day looks as silent as one with an empty
 * battery. When each was last heard (`last_reported`) is therefore asked for every few minutes, over its REST API.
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

/** The largest message parsed; a bigger one ends the connection, and the doctor says why. */
export const MAX_MESSAGE_BYTES = 256 * 1024;

/** How often it is asked when each entity was last heard; and how long it has to answer for one. */
const HEARD_EVERY_MS = 5 * 60_000;
const HEARD_TIMEOUT_MS = 10_000;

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
  readonly fetch?: typeof globalThis.fetch;
  /** Runs `tick` every `ms` until the returned stop is called; an unref'd `setInterval` by default. */
  readonly every?: (tick: () => void, ms: number) => () => void;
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
  if (isAway(state)) return undefined;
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

/** The alarms a page shows, by the class they are read from. */
const FACT_ALARMS = { smoke: "smoke", carbon_monoxide: "co", moisture: "water" } as const;

/** What an entity's state says of how it is now, an alarm that is over among it; undefined when that is nothing a page shows. */
export function homeAssistantFact(entityId: string, state: string, attributes: Attributes): HomeSensorFact | undefined {
  const deviceClass = String(attributes["device_class"] ?? "");
  if (entityId.startsWith("binary_sensor.") && (state === "on" || state === "off")) {
    const on = state === "on";
    if (Object.hasOwn(FACT_ALARMS, deviceClass)) return { is: FACT_ALARMS[deviceClass as keyof typeof FACT_ALARMS], on };
    const kind = BINARY_KINDS[deviceClass]?.[0];
    if (kind === "contact.opened") return { is: "contact", open: on };
    return kind === "presence.entered" ? { is: "presence", there: on } : undefined;
  }
  if (entityId.startsWith("sensor.") && deviceClass === "battery") {
    const pct = Number(state);
    return state.trim() === "" || !(pct >= 0 && pct <= 100) ? undefined : { is: "battery", pct };
  }
  const { quantity, value } = homeAssistantObservation(entityId, state, attributes, false)?.data ?? {};
  const is = homeReadingOf(quantity);
  return is === undefined || typeof value !== "number" ? undefined : { is, value };
}

const defaultConnect = (url: string): SocketLike => new WebSocket(url) as unknown as SocketLike;

interface EntityState {
  state: string;
  attributes: Record<string, unknown>;
  /** When it became so, and when it was last written, in seconds since 1970 as Home Assistant says them. */
  changed?: number;
  updated?: number;
}
/** What a compressed state says of its times: `lu` is left out where it is the same as `lc`. */
const timesOf = (state: Record<string, unknown>): Pick<EntityState, "changed" | "updated"> => {
  const { lc, lu } = state;
  return {
    ...(typeof lc === "number" ? { changed: lc, updated: lc } : {}),
    ...(typeof lu === "number" ? { updated: lu } : {}),
  };
};

const idOf = (entity: string): string => `${HOME_ASSISTANT_SOURCE_ID}:${entity}`;
/** Home Assistant knows nothing of it now. */
const isAway = (state: string): boolean => state === "unavailable" || state === "unknown";

const recordOf = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

export function createHomeAssistantSource(options: HomeAssistantSourceOptions): SensorSource {
  const entities = [...new Set(options.entities)].filter((entity) => HOME_ASSISTANT_ENTITY_PATTERN.test(entity));
  const listed = new Set(entities);
  const sensors = entities.map(idOf);
  const connect = options.connect ?? defaultConnect;
  const sleep = options.sleep ?? defaultSleep;
  const every = options.every ?? defaultEvery;
  const fetcher = options.fetch ?? globalThis.fetch;
  const status = sourceStatus(entities.length);
  let sent = 0;
  const agoOf = (seconds: number | undefined): number | undefined =>
    seconds === undefined ? undefined : Math.max(0, options.now().getTime() - seconds * 1_000);

  /** Asks when each entity was last heard, one after another. One that cannot be asked is not heard, which is what a page then says. */
  const askWhenHeard = async (
    token: string,
    known: ReadonlyMap<string, EntityState>,
    handlers: SensorSourceHandlers,
    signal: AbortSignal,
  ): Promise<void> => {
    const address = options.url.replace(/\/+$/, "").replace(/^ws/, "http");
    for (const entity of entities) {
      if (signal.aborted) return;
      const asked = known.get(entity);
      if (asked === undefined || homeAssistantFact(entity, asked.state, asked.attributes) === undefined) continue;
      try {
        const response = await fetcher(`${address}/api/states/${entity}`, {
          headers: { authorization: `Bearer ${token}` },
          // The token goes to the address the person gave, and to no other.
          redirect: "error",
          signal: AbortSignal.any([signal, AbortSignal.timeout(HEARD_TIMEOUT_MS)]),
        });
        if (!response.ok) {
          await response.body?.cancel();
          continue;
        }
        const answer = recordOf(JSON.parse(Buffer.from(await readAtMost(response, MAX_MESSAGE_BYTES)).toString("utf8")));
        const at = Date.parse(String(answer["last_reported"] ?? ""));
        // Another state may have come meanwhile: this answer is then of the one before it.
        const current = known.get(entity);
        if (signal.aborted || !Number.isFinite(at) || current === undefined || answer["state"] !== current.state) continue;
        const fact = homeAssistantFact(entity, current.state, current.attributes);
        if (fact !== undefined)
          handlers.heard?.({ sensor: idOf(entity), fact, ...definedOnly({ ageMs: agoOf(at / 1_000), sinceMs: agoOf(current.changed) }) });
      } catch (error) {
        // The next time is soon enough, and sooner than one after another could each be waited for.
        if (error instanceof Error && error.name === "TimeoutError") return;
      }
    }
  };

  /** One connection, until it closes or `signal` aborts. */
  const once = (token: string, handlers: SensorSourceHandlers, signal: AbortSignal): Promise<Ending> =>
    new Promise<Ending>((resolve) => {
      const known = new Map<string, EntityState>();
      let askedOnce = false;
      let authed = false;
      let settled = false;
      let socket: SocketLike;
      /** What asks when each was heard, for as long as this connection stands. */
      const asking = new AbortController();
      let isAsking = false;
      let stopAsking = (): void => {};
      const askAgain = (): void => {
        if (isAsking) return;
        isAsking = true;
        void askWhenHeard(token, known, handlers, asking.signal).finally(() => (isAsking = false));
      };
      const end = (ending: Omit<Ending, "authed">): void => {
        if (settled) return;
        settled = true;
        stopAsking();
        asking.abort();
        signal.removeEventListener("abort", abort);
        try {
          socket.close();
        } catch {
          // Already closed.
        }
        resolve({ ...ending, authed });
      };
      const abort = (): void => end({ refused: false, reason: "stopped" });
      /** How an entity is, for a page that shows it. */
      const tell = (entity: string): void => {
        const current = known.get(entity);
        if (current === undefined || !listed.has(entity)) return;
        const fact = homeAssistantFact(entity, current.state, current.attributes);
        // Away, or a state that says nothing: what it said before is not so any more.
        if (fact === undefined) handlers.silent?.([idOf(entity)]);
        else
          handlers.heard?.({
            sensor: idOf(entity),
            fact,
            ...definedOnly({ ageMs: agoOf(current.updated), sinceMs: agoOf(current.changed) }),
          });
      };
      const said = (entity: string, changed: boolean): void => {
        const current = known.get(entity);
        if (current === undefined || !listed.has(entity)) return;
        const observation = homeAssistantObservation(entity, current.state, current.attributes, changed);
        if (observation === undefined) return;
        sent += 1;
        handlers.emit({ eventId: `ha-${String(sent)}`, sensor: idOf(entity), ...observation });
      };
      const onEntities = (event: Record<string, unknown>): void => {
        // Added: the whole state. Changed: what was added (`+`) and removed (`-`) since.
        for (const [entity, value] of Object.entries(recordOf(event["a"]))) {
          const added = recordOf(value);
          known.set(entity, { state: String(added["s"] ?? ""), attributes: { ...recordOf(added["a"]) }, ...timesOf(added) });
          tell(entity);
          said(entity, false);
        }
        for (const [entity, value] of Object.entries(recordOf(event["c"]))) {
          const current = known.get(entity);
          if (current === undefined) continue;
          const plus = recordOf(recordOf(value)["+"]);
          const minus = recordOf(recordOf(value)["-"]);
          const stateChanged = plus["s"] !== undefined && String(plus["s"]) !== current.state;
          if (plus["s"] !== undefined) current.state = String(plus["s"]);
          Object.assign(current, timesOf(plus));
          Object.assign(current.attributes, recordOf(plus["a"]));
          for (const key of Array.isArray(minus["a"]) ? minus["a"] : []) delete current.attributes[String(key)];
          tell(entity);
          if (stateChanged) said(entity, true);
        }
        for (const entity of Array.isArray(event["r"]) ? event["r"] : [])
          if (known.delete(String(entity)) && listed.has(String(entity))) handlers.silent?.([idOf(String(entity))]);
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
            status.connected();
            socket.send(JSON.stringify({ id: 1, type: "subscribe_entities", entity_ids: entities }));
            stopAsking();
            stopAsking = every(askAgain, HEARD_EVERY_MS);
            return;
          case "auth_invalid":
            end({ refused: true, reason: "the token was refused" });
            return;
          case "result":
            if (message["id"] === 1 && message["success"] === false) end({ refused: false, reason: "the subscription was refused" });
            return;
          case "event":
            if (message["id"] !== 1) return;
            onEntities(recordOf(message["event"]));
            // The first event is every entity's state: from then on there is something to ask of.
            if (!askedOnce) askAgain();
            askedOnce = true;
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
        resolve({ refused: false, reason: errorMessage(error), authed });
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
      await keepConnected({
        signal,
        secret: options.token,
        secretRequired: true,
        missingReason: "no token is stored",
        once: async (token) => await once(token ?? "", handlers, signal),
        status,
        down: () => handlers.down(sensors),
        sleep,
      });
    },
    status: status.get,
  };
}
