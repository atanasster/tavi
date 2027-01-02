import {
  homeAssistantUrlProblem,
  keyedError,
  MQTT_PREFIX_PATTERN,
  mqttUrlProblem,
  NO_HOME,
  type Home,
  type ThingProvider,
  type ThingsConnecting,
  type ThingsList,
  type ThingsSystems,
} from "@tavi/contracts";
import { errorMessage } from "@tavi/contracts/util";
import type { CoreT } from "@tavi/contracts/locales/core";
import { serialLock } from "@tavi/node-kit";

import { optionalImport, packInstalled } from "../../shared/optional-import.js";
import type { WritableCredentialStore } from "../credentials/store.js";
import { SENSORS_PLUGIN_ID } from "../sensor/ids.js";
import { homeAssistantAddress, isHomeAssistant, type HomeAssistantKey, type HomeAssistantSignIns } from "./home-assistant.js";
import { HOME_ASSISTANT_WAY, MQTT_WAY } from "./ids.js";
import type { HomeThings } from "./owner.js";

/**
 * The systems that a home runs already and its things come in by: its Home Assistant, and an MQTT broker. Each is one of the
 * home's (`home.homeAssistant`, `home.mqtt`), and is heard for as long as it is there.
 */

/** What each is called in the ids of its things: a home has one of each. */
const SERVER = "home";
const BROKER_REF = "things-mqtt";

type SystemsAddOn = typeof import("@tavi/plugin-sensors");
/** `@tavi/plugin-sensors`, or the refusal that names how to add it: a smaller install leaves its pack out. */
export async function loadSystemsAddOn(): Promise<SystemsAddOn> {
  const addOn = packInstalled("@tavi/plugin-sensors")
    ? await optionalImport<SystemsAddOn>("@tavi/plugin-sensors", "@tavi/plugin-sensors", async () => await import("@tavi/plugin-sensors"))
    : undefined;
  if (addOn === undefined) throw keyedError("UNAVAILABLE", "error.plugin.notInstalled", { pluginId: SENSORS_PLUGIN_ID });
  return addOn;
}

type ChangeHome = (edit: (home: Home | undefined) => Home | undefined) => Promise<void>;
export interface HomeSystems {
  /** Hears of the things of each that `home` has now; of none while they are turned off. */
  renew(home: Home | undefined, isOn: boolean): Promise<void>;
  /** How the home's Home Assistant is, for a list. */
  about(home: Home | undefined): Pick<ThingsList, "homeAssistant" | "mqtt">;
  find(): Promise<ThingsSystems>;
  /** Begins to let Tavi in at what somebody typed; `changeHome` writes it down once it is let in. */
  connect(typed: string, origin: string, t: CoreT, changeHome: ChangeHome): Promise<ThingsConnecting>;
  connecting(): ThingsConnecting;
  /** Out of the home with it, and with all that came by it. */
  disconnect(home: Home | undefined, changeHome: ChangeHome): Promise<void>;
  broker(
    asked: Readonly<Record<"username" | "secret" | "prefix", string | undefined>> & { readonly url: string | null },
    home: Home | undefined,
    changeHome: ChangeHome,
  ): Promise<void>;
  /** What opens the home's Home Assistant now, where it is let in. */
  token(url: string): Promise<string | undefined>;
}
export interface HomeSystemsOptions {
  readonly things: Pick<HomeThings, "attach" | "ways">;
  readonly key: HomeAssistantKey;
  readonly signIns: HomeAssistantSignIns;
  readonly secrets: () => WritableCredentialStore;
  readonly fetch: typeof globalThis.fetch;
  readonly now: () => number;
  readonly warn: (message: string, fields: Readonly<Record<string, unknown>>) => void;
  /** Makes each way in; those of `@tavi/plugin-sensors` by default. */
  readonly load?: () => Promise<Pick<SystemsAddOn, "createHomeAssistantProvider" | "createMqttProvider">>;
}

const without = (home: Home | undefined, way: string): Home => {
  const { things, ...rest } = home ?? NO_HOME;
  return { ...rest, things: things.filter(({ id }) => !id.startsWith(`${way}/`)) };
};

export function createHomeSystems(options: HomeSystemsOptions): HomeSystems {
  const { things, key, signIns, secrets, fetch, now, warn, load = loadSystemsAddOn } = options;
  const running = new Map<string, { readonly at: string; readonly leave: () => Promise<void> }>();
  const alone = serialLock();
  /** How often somebody let Tavi in anew: what is heard by an old key is begun again. */
  let grants = 0;
  const attach = async (way: string, at: string, make: () => Promise<ThingProvider>): Promise<void> => {
    if (running.get(way)?.at === at) return;
    const provider = await make();
    void running.get(way)?.leave();
    running.set(way, { at, leave: things.attach(provider) });
  };
  const leave = (way: string): void => {
    void running.get(way)?.leave();
    running.delete(way);
  };
  const atNow = (): Date => new Date(now());
  const howOf = (way: string): "there" | "down" | "off" => {
    if (!running.has(way)) return "off";
    return things.ways().some(({ by, isDown }) => by === way && !isDown) ? "there" : "down";
  };
  return {
    renew: async (home, isOn) =>
      await alone(async () => {
        const { homeAssistant, mqtt } = isOn ? (home ?? NO_HOME) : NO_HOME;
        const fails = (way: string) => (error: unknown) =>
          warn("the things of one of the home's systems are not heard of", { by: way, error: errorMessage(error) });
        if (homeAssistant === undefined) leave(HOME_ASSISTANT_WAY);
        else
          await attach(HOME_ASSISTANT_WAY, JSON.stringify([homeAssistant.url, grants]), async () =>
            (await load()).createHomeAssistantProvider({
              ...{ server: SERVER, url: homeAssistant.url, now: atNow },
              token: async (refused) => await key.token(homeAssistant.url, refused),
            }),
          ).catch(fails(HOME_ASSISTANT_WAY));
        if (mqtt === undefined) leave(MQTT_WAY);
        else
          await attach(MQTT_WAY, JSON.stringify([mqtt, grants]), async () =>
            (await load()).createMqttProvider({
              ...{ server: SERVER, url: mqtt.url, now: atNow },
              ...(mqtt.username === undefined ? {} : { username: mqtt.username }),
              ...(mqtt.prefix === undefined ? {} : { discoveryPrefix: mqtt.prefix }),
              password: async () => (await secrets().getSecret(BROKER_REF)) ?? undefined,
            }),
          ).catch(fails(MQTT_WAY));
      }),
    about: (home) => ({
      ...(home?.homeAssistant === undefined
        ? {}
        : {
            homeAssistant: {
              url: home.homeAssistant.url,
              how: howOf(HOME_ASSISTANT_WAY) === "down" && key.isSignedOut() ? "signedOut" : howOf(HOME_ASSISTANT_WAY),
            },
          }),
      ...(home?.mqtt === undefined ? {} : { mqtt: { url: home.mqtt.url, how: howOf(MQTT_WAY) } }),
    }),
    find: async () => await (await import("./find-systems.js")).findSystems(),
    connect: async (typed, origin, t, changeHome) => {
      // Said before anybody signs in for nothing.
      await load();
      const url = homeAssistantAddress(typed);
      if (homeAssistantUrlProblem(url) !== undefined) throw keyedError("INVALID_INPUT", "error.home.badHomeAssistant", { url: typed });
      if (!(await isHomeAssistant(url, fetch))) throw keyedError("UNAVAILABLE", "error.home.noHomeAssistant", { url });
      return signIns.begin(url, origin, t, async (code, clientId) => {
        await key.take(url, clientId, code);
        grants += 1;
        // The same one may have moved to another address: its things keep their ids.
        try {
          await changeHome((home) => ({ ...(home ?? NO_HOME), homeAssistant: { url } }));
        } catch (error) {
          // A permission that the home does not know of is one that nobody can see or take back.
          await key.forget();
          throw error;
        }
      });
    },
    connecting: () => signIns.look(),
    disconnect: async (home, changeHome) => {
      if (home?.homeAssistant === undefined) throw keyedError("NOT_FOUND", "error.home.notConnected");
      await changeHome((now) => {
        const { homeAssistant: _its, ...rest } = without(now, HOME_ASSISTANT_WAY);
        return rest;
      });
      await key.forget();
    },
    broker: async ({ url, username, secret, prefix }, home, changeHome) => {
      if (url === null) {
        if (home?.mqtt === undefined) throw keyedError("NOT_FOUND", "error.home.noBroker");
        await changeHome((now) => {
          const { mqtt: _its, ...rest } = without(now, MQTT_WAY);
          return rest;
        });
        await secrets().deleteSecret(BROKER_REF);
        return;
      }
      await load();
      if (mqttUrlProblem(url) !== undefined) throw keyedError("INVALID_INPUT", "error.home.badBroker", { url });
      if (prefix !== undefined && !MQTT_PREFIX_PATTERN.test(prefix)) throw keyedError("INVALID_INPUT", "error.home.badPrefix", { prefix });
      if (secret === undefined) await secrets().deleteSecret(BROKER_REF);
      else await secrets().setSecret(BROKER_REF, secret);
      grants += 1;
      try {
        await changeHome((now) => ({
          ...(now ?? NO_HOME),
          mqtt: { url, ...(username === undefined ? {} : { username }), ...(prefix === undefined ? {} : { prefix }) },
        }));
      } catch (error) {
        // A password of a broker that the home does not know of is one that nobody can see or take back. One that
        // took the place of another's stays: the home still names that broker.
        if (home?.mqtt === undefined) await secrets().deleteSecret(BROKER_REF);
        throw error;
      }
    },
    token: async (url) => await key.token(url),
  };
}
