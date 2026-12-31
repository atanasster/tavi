import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

/**
 * The Matter server, run in this process: the Open Home Foundation's, as it is published. It holds the keys of the home's
 * things, and as it comes it answers anybody on the home's network. Here it answers on a socket in a folder that only
 * Tavi's account opens, and shows no page.
 */

/** Its keys and what it knows of each thing, in the folder it is given. */
const STORAGE = "server";
/** Where it answers: short, as a socket's path may be. */
const SOCKET = "matter.sock";
export const matterSocketOf = (folder: string): string => join(folder, SOCKET);

export interface MatterServerOptions {
  readonly folder: string;
  /** Asks nothing of the internet: a thing whose maker is newer than this server cannot be told from a false one, and is refused. */
  readonly isOffline?: boolean;
  /** Lets things in that no maker stands behind: the pretend ones of a test. */
  readonly takesPretend?: boolean;
  /** Its own words, for whoever looks for what is wrong. */
  readonly isLoud?: boolean;
}

/** The Bluetooth of this computer that the system's own service holds, by its number: what a new thing is reached by. */
function bluetoothAdapter(): number | undefined {
  // Elsewhere the system lets no program without a window have it.
  if (process.platform !== "linux" || !["/run/dbus/system_bus_socket", "/var/run/dbus/system_bus_socket"].some((path) => existsSync(path)))
    return undefined;
  try {
    const numbers = readdirSync("/sys/class/bluetooth").flatMap((name) => {
      const number = /^hci(\d{1,3})$/u.exec(name)?.[1];
      return number === undefined ? [] : [Number(number)];
    });
    return numbers.length === 0 ? undefined : Math.min(...numbers);
  } catch {
    return undefined;
  }
}

/**
 * Has it hold the Wi-Fi that a new thing is given in memory alone. As it comes it writes each password into its folder in
 * clear, where it stays in a log after it was taken out again, and goes with every backup.
 */
async function holdsWifiInMemory(): Promise<void> {
  const { ConfigStorage } = await import("@matter-server/ws-controller");
  const held = new Map<string, { readonly ssid: string; readonly credentials: string }>();
  const keeps = ConfigStorage.prototype;
  keeps.setWifiCredentials = async (id, ssid, credentials = "") => void held.set(id, { ssid, credentials });
  keeps.getWifiCredentials = (id) => held.get(id);
  keeps.listWifiCredentials = () => [...held].map(([id, its]) => ({ id, ...its }));
  keeps.removeWifiCredentials = async (id = ConfigStorage.DEFAULT_CREDENTIAL_ID) => void held.delete(id);
}

/** Runs it until the process is told to end, which it sees to itself. */
export async function runMatterServer({ folder, isOffline, takesPretend, isLoud }: MatterServerOptions): Promise<void> {
  const adapter = bluetoothAdapter();
  // Through the system's service, which asks for no right that this account has not got.
  if (adapter !== undefined) process.env["NOBLE_BINDINGS"] ??= "dbus";
  // It reads its arguments from the process's own.
  process.argv = [
    ...process.argv.slice(0, 2),
    ...["--storage-path", join(folder, STORAGE)],
    ...["--listen-address", matterSocketOf(folder)],
    ...["--default-fabric-label", "Tavi"],
    ...["--log-level", isLoud === true ? "info" : "warn"],
    "--disable-dashboard",
    // Nothing here offers a maker's new firmware, so nothing asks for it.
    "--disable-ota",
    ...(isOffline === true ? ["--dcl-offline"] : []),
    ...(takesPretend === true ? ["--enable-test-net-dcl"] : []),
    ...(adapter === undefined ? [] : ["--bluetooth-adapter", String(adapter)]),
  ];
  await import("matter-server");
  // Its parts load in an order of their own, so not before it. It opens its folder first, and answers nobody until then.
  await holdsWifiInMemory();
}
