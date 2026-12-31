import { existsSync } from "node:fs";
import { connect } from "node:net";
import { join } from "node:path";

import { keyedError, OWN_MATTER_SERVER, type Home, type ThingProvider } from "@tavi/contracts";
import { errorMessage } from "@tavi/contracts/util";
import { makePrivateDirectory, serialLock } from "@tavi/node-kit";
import type { MatterProvider } from "@tavi/matter";

import { optionalImport, packInstalled } from "../../shared/optional-import.js";
import type { HomeThings } from "./owner.js";

/**
 * The home's things that speak Matter: through the server that Tavi runs beside the owner once a home has a use for it,
 * and through those that the home runs itself and a person named (`home.matter`).
 */

/** What the server's keys and its socket are kept in, in the data directory. It is there once somebody adds a thing. */
export const MATTER_FOLDER = "matter";
export const matterFolderOf = (dataDirectory: string): string => join(dataDirectory, MATTER_FOLDER);
/** Whether the home has its own server: what that keeps is there once it ran, and a folder alone is a start that failed. */
export const hasMatterServer = (dataDirectory: string): boolean => existsSync(join(matterFolderOf(dataDirectory), "server"));
/** Where the server answers in it, as `matterSocketOf` of the add-on has it, for whoever asks before the add-on is loaded. */
export const MATTER_SOCKET = "matter.sock";
export const matterRunsOn = (platform: NodeJS.Platform): boolean => platform === "darwin" || platform === "linux";
const MATTER_PACK = "matter";

type MatterAddOn = typeof import("@tavi/matter");
/** The add-on; refused where it is not installed. */
export async function loadMatterAddOn(): Promise<MatterAddOn> {
  const addOn = packInstalled("@tavi/matter")
    ? await optionalImport<MatterAddOn>("@tavi/matter", "@tavi/matter", async () => await import("@tavi/matter"))
    : undefined;
  if (addOn === undefined) throw keyedError("UNAVAILABLE", "error.plugin.notInstalled", { pluginId: MATTER_PACK });
  return addOn;
}

/** Whether something answers at a socket. */
export const answersAt = async (path: string): Promise<boolean> =>
  await new Promise((resolve) => {
    const socket = connect(path);
    const over = (is: boolean) => () => {
      socket.destroy();
      resolve(is);
    };
    socket.once("connect", over(true));
    socket.once("error", over(false));
  });

export interface MatterWays {
  /** Hears of the things of each server that there is now. */
  renew(home: Home | undefined): Promise<void>;
  /** Tavi's own, turned on where it is not yet. */
  own(): Promise<ThingProvider>;
  /** The same where it is on already. */
  running(): ThingProvider | undefined;
  /** What Tavi's own says of itself, where it is on. */
  about(): Promise<{ readonly hasBluetooth: boolean } | undefined>;
}
export interface MatterWaysOptions {
  readonly dataDirectory: string;
  readonly things: Pick<HomeThings, "attach">;
  /** Has the server's program run, now and at each login where the rest of Tavi does; throws with why it does not. */
  readonly turnOn: (dataDirectory: string) => Promise<void>;
  readonly warn: (message: string, fields: Readonly<Record<string, unknown>>) => void;
  readonly platform?: NodeJS.Platform;
}

export function createMatterWays({ dataDirectory, things, turnOn, warn, platform = process.platform }: MatterWaysOptions): MatterWays {
  const running = new Map<string, { readonly at: string; readonly provider: MatterProvider; readonly leave: () => Promise<void> }>();
  const folder = matterFolderOf(dataDirectory);
  /** One at a time: two would each start one, and one that is late would bring back a server that was forgotten meanwhile. */
  const alone = serialLock();
  const attach = async (server: string, url: string | undefined): Promise<MatterProvider> => {
    const at = url ?? "";
    const before = running.get(server);
    if (before?.at === at) return before.provider;
    const { createMatterProvider, matterSocketOf } = await loadMatterAddOn();
    void before?.leave();
    const provider = createMatterProvider({ server, at: url === undefined ? { socket: matterSocketOf(folder) } : { url } });
    running.set(server, { at, provider, leave: things.attach(provider) });
    return provider;
  };
  return {
    renew: async (home) =>
      await alone(async () => {
        const named = Object.entries(home?.matter ?? {});
        for (const [server, { leave }] of running) {
          if (server === OWN_MATTER_SERVER || named.some(([name]) => name === server)) continue;
          running.delete(server);
          void leave();
        }
        const isOn = matterRunsOn(platform) && hasMatterServer(dataDirectory);
        for (const [server, url] of [...(isOn ? [[OWN_MATTER_SERVER, undefined] as const] : []), ...named])
          await attach(server, url).catch((error: unknown) =>
            warn("things that speak Matter are not heard of", { server, error: errorMessage(error) }),
          );
      }),
    own: async () => {
      if (!matterRunsOn(platform)) throw keyedError("UNAVAILABLE", "error.home.matterNotHere");
      const { matterSocketOf } = await loadMatterAddOn();
      return await alone(async () => {
        makePrivateDirectory(folder);
        if (!(await answersAt(matterSocketOf(folder)))) await turnOn(dataDirectory);
        return await attach(OWN_MATTER_SERVER, undefined);
      });
    },
    running: () => running.get(OWN_MATTER_SERVER)?.provider,
    about: async () => await running.get(OWN_MATTER_SERVER)?.provider.about(),
  };
}
