import { userInfo } from "node:os";

import {
  DEFAULT_HUB_PORT,
  HUB_MODE_KEY,
  HubListenSchema,
  HttpsOriginSchema,
  HubPortSchema,
  HubProxiesSchema,
  IPC_SESSION_ENDED,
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
import { isTrustedProxyEntry } from "@tavi/runtime";

import { refuseKeyed, type IpcAnswer, type IpcRefusal } from "../../shared/ipc-decisions.js";
import { isPage, type Caller } from "../people/caller.js";
import { passwordRefusal } from "../people/passwords.js";
import type { SignIns } from "../people/sign-ins.js";
import { HOST_ADDRESSES, homeAddresses, homeName, isPrivateAddress, type HostAddresses } from "./addresses.js";
import { servedHosts } from "./hosts.js";
import type { Tailscale, TailscaleRefusal } from "./tailscale.js";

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
/** The https origin Tailscale serves; empty once that is off again. */
const TAILSCALE_SETTING = "hub.tailscale";
/** The https origin of the household's own reverse proxy; empty for none. */
const PUBLIC_URL_SETTING = "hub.publicUrl";
/** A JSON array of the addresses and ranges that proxy is at. */
const PROXIES_SETTING = "hub.trustedProxies";
/** Where Tailscale serves from, and a proxy nobody said the place of. */
const THIS_COMPUTER = ["127.0.0.1", "::1"];
/** The port Tailscale was last told to pass on to, until it is known to have stopped: empty then. */
const TAILSCALE_PORT_SETTING = "hub.tailscalePort";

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
  readonly tailscale?: Tailscale;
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
  /** The web UI's addresses on the network, any over https first: those that answer now, or all while none does; none while the hub is off. */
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
  readonly tailscale: string | undefined;
  /** Where Tailscale passes requests on to, which may outlast `tailscale`: it could not always be told to stop. */
  readonly tailscalePort: number | undefined;
  readonly publicUrl: string | undefined;
  readonly trustedProxies: readonly string[];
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
  // Loaded once asked for: most homes never do.
  const tailscale = async (): Promise<Tailscale> => options.tailscale ?? (await import("./tailscale.js")).openTailscale();
  const reachOf = async ({ mode, listen, port, tailscale: served, publicUrl, trustedProxies }: Settings): Promise<HubReach> => {
    const addresses = mode === "solo" ? [] : listen === "auto" ? listed() : [...listen];
    // A name leads to an address: with none it leads nowhere.
    const name = addresses.length === 0 ? undefined : await homeName(host);
    const plain = { port, addresses, names: name === undefined ? [] : [name] };
    const urls = mode === "solo" ? [] : [...new Set([publicUrl, served].filter((url) => url !== undefined))];
    if (urls.length === 0) return plain;
    const here = served !== undefined || trustedProxies.length === 0 ? THIS_COMPUTER : [];
    return { ...plain, urls, proxies: [...new Set([...here, ...(publicUrl === undefined ? [] : trustedProxies)])] };
  };
  let reach = await reachOf(settings);

  const urlsOf = (): readonly string[] => {
    if (settings.mode === "solo") return [];
    // Over https first: a browser keeps the microphone and the camera for it. Then the addresses: one always works,
    // where a name needs the other device to look names up on the network.
    const own = `http://127.0.0.1:${String(reach.port)}`;
    const urls = reach.urls ?? [];
    const plain = [...servedHosts(own, reach.port, { addresses: reach.addresses, names: reach.names, urls: [] }).origins].filter(
      (origin) => origin !== own,
    );
    return [...urls, ...plain];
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
    if (next.tailscale !== settings.tailscale) await options.settings.set(TAILSCALE_SETTING, next.tailscale ?? "");
    if (next.publicUrl !== settings.publicUrl) await options.settings.set(PUBLIC_URL_SETTING, next.publicUrl ?? "");
    if (next.trustedProxies !== settings.trustedProxies) await options.settings.set(PROXIES_SETTING, JSON.stringify(next.trustedProxies));
    if (next.tailscalePort !== settings.tailscalePort)
      await options.settings.set(TAILSCALE_PORT_SETTING, next.tailscalePort === undefined ? "" : String(next.tailscalePort));
    await options.settings.set(HUB_MODE_KEY, next.mode);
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
        ...definedOnly({
          // Kept while the hub is off, but nothing answers there then.
          ...(settings.mode === "hub"
            ? {
                tailscale: settings.tailscale,
                publicUrl: settings.publicUrl,
                trustedProxies: settings.trustedProxies.length === 0 ? undefined : settings.trustedProxies,
              }
            : {}),
          home: settings.home,
        }),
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
    const stranger = payload.trustedProxies?.find((entry) => !isTrustedProxyEntry(entry));
    if (stranger !== undefined) return refuseKeyed("INVALID_INPUT", "error.channels.notAnAddress", { value: stranger });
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
    const port = payload.port ?? settings.port;
    const moved = await atPort(port);
    const left = moved.tailscale !== settings.tailscale && moved.tailscale === undefined;
    await save({
      mode: "hub",
      listen,
      port,
      home: payload.home ?? settings.home,
      ...moved,
      publicUrl: payload.publicUrl === undefined ? settings.publicUrl : payload.publicUrl === "" ? undefined : payload.publicUrl,
      trustedProxies: payload.trustedProxies === undefined ? settings.trustedProxies : [...new Set(payload.trustedProxies)],
      chosen: true,
    });
    await options.onMode?.();
    changed();
    await settled();
    // The hub is on all the same: only its Tailscale address is not.
    return left ? refuseKeyed("UNAVAILABLE", "error.hub.tailscaleLeft", { port: String(port) }) : await status();
  };

  /** What Tailscale serves once the hub's port is `port`: what it does now, moved there with it. */
  const atPort = async (port: number): Promise<Pick<Settings, "tailscale" | "tailscalePort">> => {
    const { tailscale: url, tailscalePort } = settings;
    if (url === undefined || port === settings.port) return { tailscale: url, tailscalePort };
    const served = await serveAt(port);
    if ("url" in served) return { tailscale: served.url, tailscalePort: port };
    options.onError("Tavi's address on Tailscale could not follow the hub to another port", served);
    return { tailscale: undefined, tailscalePort };
  };
  const serveAt = async (port: number) => await (await tailscale()).serve(port, settings.tailscalePort);
  /** Takes down what Tavi put up, wherever that leads; nothing once it is known to be gone. */
  const takeDown = async (): Promise<TailscaleRefusal | undefined> => {
    if (settings.tailscalePort === undefined) return undefined;
    const left = await (await tailscale()).stop(settings.tailscalePort);
    if (left === undefined) await save({ ...settings, tailscalePort: undefined });
    return left;
  };

  const turnTailscale = async (on: boolean): Promise<IpcAnswer<HubStatus>> => {
    if (on && settings.mode === "solo") return refuseKeyed("NOT_CONFIGURED", "error.hub.tailscaleNeedsHub");
    if (on) {
      const served = await serveAt(settings.port);
      if ("why" in served) return refusedBy(served);
      await save({ ...settings, tailscale: served.url, tailscalePort: settings.port });
    } else {
      const left = await takeDown();
      // With no program, nobody signed in to it or no https nothing is served now. Once that changes it would be again, to
      // a web UI that no longer answers to the name: the port stays known, to be taken down by asking again.
      if (left !== undefined && !["missing", "signedOut", "noHttps"].includes(left.why)) return refusedBy(left);
      if (settings.tailscale === undefined) return await status();
      await save({ ...settings, tailscale: undefined });
    }
    changed();
    await settled();
    return await status();
  };

  const turnOff = async (): Promise<IpcAnswer<HubStatus>> => {
    const was = settings;
    if (was.mode === "hub" || !was.chosen) await save({ ...was, mode: "solo", tailscale: undefined, chosen: true });
    if (was.mode === "hub") changed();
    // Off already or not: one that failed half way is made good by asking again.
    await options.onMode?.();
    await signEverybodyOut();
    await settled();
    // Last, and whatever comes of it: one that stays leads to a page that is not served.
    const left = await takeDown().catch((error: unknown) => error);
    if (left !== undefined) options.onError("could not take Tavi's address down from Tailscale", left);
    return await status();
  };

  return {
    mode: () => settings.mode,
    state: () => ({ mode: settings.mode, revision, ...(settings.mode === "hub" ? definedOnly({ reach, home: settings.home }) : {}) }),
    urls: () => {
      const [urls, answering] = [urlsOf(), answeringNow()];
      const open = urls.filter((url) => answering.has(url));
      return open.length > 0 ? open : urls;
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
      // Turned on it is by a terminal, or a page opened from its link. The rest an admin may ask, once proven (`people/owner.ts`).
      if (caller.via === "sign-in" && (payload.action === "on" || caller.role !== "admin"))
        return refuseKeyed("NOT_AUTHORIZED", "error.people.terminalOnly");
      /** A sign-in may end while an earlier request holds the turn, with a new role or a removal: asked again then. */
      const held = async (work: () => Promise<IpcAnswer<HubStatus>>): Promise<IpcAnswer<HubStatus>> =>
        await alone(async () =>
          caller.via === "sign-in" && !signIns.isLive({ signInId: caller.signInId, personId: caller.principalId })
            ? refuseKeyed(IPC_SESSION_ENDED, "error.people.signInEnded")
            : await work(),
        );
      switch (payload.action) {
        case "status":
          return await status();
        case "on":
          return await alone(async () => await turnOn(payload, isPage(caller)));
        case "tailscale":
          return await held(async () => await turnTailscale(payload.on));
        case "off":
          return await held(turnOff);
      }
    },
    close: () => {
      clearInterval(looking);
      bridges.clear();
    },
  };
}

/** What to do about Tailscale, for each reason it does not serve Tavi. */
function refusedBy(refusal: TailscaleRefusal): IpcRefusal {
  switch (refusal.why) {
    case "missing":
      return refuseKeyed("NOT_CONFIGURED", "error.hub.tailscaleMissing");
    case "signedOut":
      return refuseKeyed("NOT_CONFIGURED", "error.hub.tailscaleSignedOut");
    case "noHttps":
      return refuseKeyed("NOT_CONFIGURED", "error.hub.tailscaleNoHttps");
    // Not `NOT_AUTHORIZED`: a page takes that for a wrong password, and asks for it again.
    case "denied":
      return process.platform === "win32"
        ? refuseKeyed("NOT_CONFIGURED", "error.hub.tailscaleDeniedWindows")
        : refuseKeyed("NOT_CONFIGURED", "error.hub.tailscaleDenied", { user: userInfo().username });
    case "taken":
      return refuseKeyed("CONFLICT", "error.hub.tailscaleTaken", { url: refusal.url });
    case "funnel":
      return refuseKeyed("CONFLICT", "error.hub.tailscaleFunnel", { url: refusal.url });
    case "failed":
      return refuseKeyed("UNAVAILABLE", "error.hub.tailscaleFailed", { reason: refusal.said });
  }
}

/** The settings as stored; one that cannot be read is its default, and a mode that cannot is the closed one. */
async function readSettings(get: HubOptions["settings"]["get"]): Promise<Settings> {
  const [mode, listen, port, home, tailscale, tailscalePort, publicUrl, trustedProxies] = await Promise.all(
    [
      HUB_MODE_KEY,
      LISTEN_SETTING,
      PORT_SETTING,
      HOME_SETTING,
      TAILSCALE_SETTING,
      TAILSCALE_PORT_SETTING,
      PUBLIC_URL_SETTING,
      PROXIES_SETTING,
    ].map(async (key) => await get(key)),
  );
  const parsedListen = HubListenSchema.safeParse(jsonOf(listen));
  const parsedPort = HubPortSchema.safeParse(Number(port));
  return {
    mode: mode === "hub" ? "hub" : "solo",
    listen: parsedListen.success ? parsedListen.data : "auto",
    port: parsedPort.success ? parsedPort.data : DEFAULT_HUB_PORT,
    home: PersonNameSchema.safeParse(home).data,
    tailscale: HttpsOriginSchema.safeParse(tailscale).data,
    publicUrl: HttpsOriginSchema.safeParse(publicUrl).data,
    trustedProxies: (HubProxiesSchema.safeParse(jsonOf(trustedProxies)).data ?? []).filter(isTrustedProxyEntry),
    tailscalePort: HubPortSchema.safeParse(Number(tailscalePort)).data,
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
