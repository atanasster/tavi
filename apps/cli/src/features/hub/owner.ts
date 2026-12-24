import {
  DEFAULT_HUB_PORT,
  HubListenSchema,
  HubPortSchema,
  PersonNameSchema,
  type HubListen,
  type HubMode,
  type HubPayload,
  type HubReach,
  type HubStatus,
  type PeopleRepositoryPort,
  type SignInStateResult,
} from "@tavi/contracts";
import { definedOnly } from "@tavi/contracts/util";
import { serialLock } from "@tavi/node-kit";

import { refuseKeyed, type IpcAnswer } from "../../shared/ipc-decisions.js";
import { isPage, type Caller } from "../people/caller.js";
import { passwordRefusal } from "../people/passwords.js";
import type { SignIns } from "../people/sign-ins.js";
import { HOST_ADDRESSES, homeAddresses, homeName, isPrivateAddress, type HostAddresses } from "./addresses.js";
import { servedHosts } from "./hosts.js";
import { MODE_SETTING } from "./mode.js";

/**
 * Whether Tavi is one person's or the household's, and where the web UI is reached then.
 *
 * The owner decides and the web bridge opens: a bridge is told of each change, asks for the state, and says where it
 * answers. The settings are the owner's, in its database, so they outlast both.
 */

/** A JSON array of addresses; absent or `auto`, whatever this computer has on a home network. */
const LISTEN_SETTING = "hub.listen";
const PORT_SETTING = "hub.port";
const HOME_SETTING = "hub.home";

/** How often this computer's own addresses are looked at again: a laptop changes networks, a router its leases. */
const LOOK_EVERY_MS = 30_000;
/** How long turning the hub on or off waits for the bridge to have opened or closed its addresses. */
const SETTLE_MS = 3_000;

export interface HubOptions {
  readonly settings: {
    readonly get: (key: string) => Promise<string | undefined>;
    readonly set: (key: string, value: string) => Promise<void>;
  };
  readonly people: PeopleRepositoryPort;
  readonly workspaceId: string;
  readonly signIns: SignIns;
  /** Told once the hub is turned on or off, before the answer: who may act in the home has changed. */
  readonly onMode?: () => Promise<void>;
  readonly onError: (message: string, error: unknown) => void;
  readonly host?: HostAddresses;
  readonly lookEveryMs?: number;
}

/** What one bridge last said of where it answers. */
export interface HubServer {
  readonly served: (revision: number, origins: readonly string[]) => void;
  readonly gone: () => void;
}

export interface Hub {
  readonly mode: () => HubMode;
  /** What a bridge goes by. */
  readonly state: () => SignInStateResult;
  /** The web UI's addresses on the network, the ones that answer now first; none while the hub is off. */
  readonly urls: () => readonly string[];
  /** A bridge that is told of changes from now on, until it is `gone`. */
  readonly attach: (onChanged: () => void) => HubServer;
  readonly command: (payload: HubPayload, caller: Caller) => Promise<IpcAnswer<HubStatus>>;
  readonly close: () => void;
}

interface Settings {
  readonly mode: HubMode;
  readonly listen: HubListen;
  readonly port: number;
  readonly home: string | undefined;
  /** Somebody said which mode it is to be. */
  readonly chosen: boolean;
}

interface Bridge {
  readonly onChanged: () => void;
  /** The revision of the state it last acted on, once it has. */
  revision: number | undefined;
  origins: readonly string[];
}

export async function openHub(options: HubOptions): Promise<Hub> {
  const { people, workspaceId, signIns } = options;
  const host = options.host ?? HOST_ADDRESSES;
  const alone = serialLock();
  const bridges = new Set<Bridge>();
  const settling = new Set<() => void>();
  let settings = await readSettings(options.settings.get);
  let revision = 0;

  /** This computer's addresses could not be listed at the last look, and that was said. */
  let unlisted = false;
  const listed = (): string[] => {
    try {
      const addresses = [...homeAddresses(host)];
      unlisted = false;
      return addresses;
    } catch (error) {
      if (!unlisted) options.onError("could not list this computer's network addresses", error);
      unlisted = true;
      return [];
    }
  };
  const reachOf = async ({ mode, listen, port }: Settings): Promise<HubReach> => {
    const addresses = mode === "solo" ? [] : listen === "auto" ? listed() : [...listen];
    // A name leads to an address: with none it leads nowhere.
    const name = addresses.length === 0 ? undefined : await homeName(host);
    return { port, addresses, names: name === undefined ? [] : [name] };
  };
  let reach = await reachOf(settings);

  const urlsOf = (): readonly string[] => {
    if (settings.mode === "solo") return [];
    // The addresses first: one always works, where a name needs the other device to look names up on the network.
    const own = `http://127.0.0.1:${String(reach.port)}`;
    return [...servedHosts(own, reach.port, { ...reach, urls: [] }).origins].filter((origin) => origin !== own);
  };

  /** Where a bridge answers now. */
  const answeringNow = (): ReadonlySet<string> => new Set([...bridges].flatMap((bridge) => bridge.origins));

  const changed = (): void => {
    revision += 1;
    for (const bridge of [...bridges]) bridge.onChanged();
  };
  const settled = async (): Promise<void> => {
    // One that never said where it answers opens nothing here (`tavi device ui`, or a page of another computer's).
    const waits = (): boolean => [...bridges].some((bridge) => bridge.revision !== undefined && bridge.revision !== revision);
    if (!waits()) return;
    await new Promise<void>((resolve) => {
      const done = (): void => {
        clearTimeout(timer);
        settling.delete(look);
        resolve();
      };
      const look = (): void => {
        if (!waits()) done();
      };
      const timer = setTimeout(done, SETTLE_MS);
      settling.add(look);
    });
  };

  const look = async (): Promise<void> => {
    if (settings.mode === "solo") return;
    const now = await reachOf(settings);
    if (JSON.stringify(now) === JSON.stringify(reach)) return;
    reach = now;
    changed();
  };
  const looking = setInterval(() => {
    alone(look).catch((error: unknown) => options.onError("could not look at this computer's network addresses", error));
  }, options.lookEveryMs ?? LOOK_EVERY_MS);
  looking.unref();

  const save = async (next: Settings): Promise<void> => {
    // The mode last: until it is written the rest changes nothing.
    await options.settings.set(LISTEN_SETTING, JSON.stringify(next.listen));
    await options.settings.set(PORT_SETTING, String(next.port));
    if (next.home !== undefined) await options.settings.set(HOME_SETTING, next.home);
    await options.settings.set(MODE_SETTING, next.mode);
    settings = next;
    reach = await reachOf(next);
  };
  const signEverybodyOut = async (): Promise<void> => {
    for (const person of await people.list(workspaceId)) await signIns.endAll(person.principalId);
  };

  const mainAdmin = async () => (await people.list(workspaceId)).find((person) => person.primary);

  const status = async (): Promise<IpcAnswer<HubStatus>> => {
    const admin = await mainAdmin();
    if (admin === undefined) return refuseKeyed("NOT_FOUND", "error.people.noAccounts");
    const urls = urlsOf();
    const answering = answeringNow();
    const hasPassword = (await people.passwordOf({ workspaceId, principalId: admin.principalId })) !== undefined;
    return {
      ok: true,
      result: {
        mode: settings.mode,
        chosen: settings.chosen,
        port: settings.port,
        listen: settings.listen,
        urls,
        open: urls.filter((url) => answering.has(url)),
        followed: [...bridges].some((bridge) => bridge.revision !== undefined),
        ...definedOnly({ home: settings.home }),
        admin: { name: admin.name, hasPassword },
      },
    };
  };

  const turnOn = async (payload: Extract<HubPayload, { action: "on" }>, fromPage: boolean): Promise<IpcAnswer<HubStatus>> => {
    const admin = await mainAdmin();
    if (admin === undefined) return refuseKeyed("NOT_FOUND", "error.people.noAccounts");
    const listen = payload.listen ?? settings.listen;
    const open = listen === "auto" ? undefined : listen.find((address) => !isPrivateAddress(address));
    if (open !== undefined) return refuseKeyed("INVALID_INPUT", "error.hub.notPrivate", { address: open });
    const ref = { workspaceId, principalId: admin.principalId };
    const hasPassword = (await people.passwordOf(ref)) !== undefined;
    if (payload.password === undefined && !hasPassword)
      return refuseKeyed("NOT_CONFIGURED", "error.hub.passwordNeeded", { name: admin.name });
    // A page left open on this computer sets the first password, never another in its place.
    if (fromPage && payload.password !== undefined && hasPassword)
      return refuseKeyed("NOT_AUTHORIZED", "error.hub.hasPassword", { name: admin.name });
    const name = payload.name ?? admin.name;
    if (payload.password !== undefined) {
      const refused = passwordRefusal(payload.password, name);
      if (refused !== undefined) return refused;
    }
    const person = name === admin.name ? admin : await people.update(ref, { name });
    if (payload.password !== undefined) await signIns.setPassword(person, payload.password);
    // One left from the last time it was on is nobody's now.
    if (settings.mode === "solo") await signEverybodyOut();
    await save({ mode: "hub", listen, port: payload.port ?? settings.port, home: payload.home ?? settings.home, chosen: true });
    await options.onMode?.();
    changed();
    await settled();
    return await status();
  };

  const turnOff = async (): Promise<IpcAnswer<HubStatus>> => {
    const was = settings;
    if (was.mode === "hub" || !was.chosen) await save({ ...was, mode: "solo", chosen: true });
    if (was.mode === "hub") changed();
    // Off already or not: one that failed half way is made good by asking again.
    await options.onMode?.();
    await signEverybodyOut();
    await settled();
    return await status();
  };

  return {
    mode: () => settings.mode,
    state: () => ({ mode: settings.mode, revision, ...(settings.mode === "hub" ? definedOnly({ reach, home: settings.home }) : {}) }),
    urls: () => {
      const answering = answeringNow();
      return urlsOf().toSorted((one, other) => Number(answering.has(other)) - Number(answering.has(one)));
    },
    attach: (onChanged) => {
      const bridge: Bridge = { onChanged, revision: undefined, origins: [] };
      bridges.add(bridge);
      return {
        served: (at, origins) => {
          bridge.revision = at;
          bridge.origins = origins;
          for (const look of [...settling]) look();
        },
        gone: () => {
          bridges.delete(bridge);
          for (const look of [...settling]) look();
        },
      };
    },
    command: async (payload, caller) => {
      // Nobody signed in asks: the terminal does, or a page opened from its link.
      if (caller.via === "sign-in") return refuseKeyed("NOT_AUTHORIZED", "error.people.terminalOnly");
      switch (payload.action) {
        case "status":
          return await status();
        case "on":
          return await alone(async () => await turnOn(payload, isPage(caller)));
        case "off":
          return await alone(turnOff);
      }
    },
    close: () => {
      clearInterval(looking);
      bridges.clear();
    },
  };
}

/** The settings as stored; one that cannot be read is its default, and a mode that cannot is the closed one. */
async function readSettings(get: HubOptions["settings"]["get"]): Promise<Settings> {
  const [mode, listen, port, home] = await Promise.all([get(MODE_SETTING), get(LISTEN_SETTING), get(PORT_SETTING), get(HOME_SETTING)]);
  const parsedListen = HubListenSchema.safeParse(jsonOf(listen));
  const parsedPort = HubPortSchema.safeParse(Number(port));
  return {
    mode: mode === "hub" ? "hub" : "solo",
    listen: parsedListen.success ? parsedListen.data : "auto",
    port: parsedPort.success ? parsedPort.data : DEFAULT_HUB_PORT,
    home: PersonNameSchema.safeParse(home).data,
    chosen: mode !== undefined,
  };
}

function jsonOf(text: string | undefined): unknown {
  try {
    return text === undefined ? undefined : JSON.parse(text);
  } catch {
    return undefined;
  }
}
