import { readdir, realpath } from "node:fs/promises";

const BY_ID = "/dev/serial/by-id";
/** The names a USB board's port has: on a Mac the one that waits for no modem's carrier. */
const MAC_PORT = /^cu\.(usb|wchusb|SLAB_|PL2303)/i;
const LINUX_PORT = /^tty(ACM|USB)\d+$/;

export interface PortFolders {
  readonly readdir: (folder: string) => Promise<readonly string[]>;
  readonly realpath: (path: string) => Promise<string>;
}

const FOLDERS: PortFolders = { readdir, realpath };
/** What a port's name leads to; the name itself where nothing is there. */
const target = async (path: string, folders: PortFolders): Promise<string> => await folders.realpath(path).catch(() => path);

/** The one of `ports` that is `port`, under whichever of its names it is there. */
export async function samePort(port: string, ports: readonly string[], folders = FOLDERS): Promise<string | undefined> {
  if (ports.includes(port)) return port;
  // One of a board that carries others is no file of this computer's.
  if (!port.startsWith("/")) return undefined;
  const device = await target(port, folders);
  for (const one of ports) if ((await target(one, folders)) === device) return one;
  return undefined;
}

/**
 * This computer's serial ports that a USB board may be on, each once, without those of `taken` under any of their names.
 * On Linux that is the link that stays the same whichever socket the board is in, where there is one. None is opened: that
 * restarts many boards.
 */
export async function freePorts(
  taken: readonly string[],
  platform: NodeJS.Platform = process.platform,
  folders = FOLDERS,
): Promise<string[]> {
  if (platform !== "darwin" && platform !== "linux") return [];
  const namesIn = async (folder: string): Promise<string[]> => [...(await folders.readdir(folder).catch(() => []))].sort();
  const links = platform === "linux" ? (await namesIn(BY_ID)).map((name) => `${BY_ID}/${name}`) : [];
  const own = platform === "linux" ? LINUX_PORT : MAC_PORT;
  const plain = (await namesIn("/dev")).filter((name) => own.test(name)).map((name) => `/dev/${name}`);
  const known = new Set(await Promise.all(taken.map(async (path) => await target(path, folders))));
  const free: string[] = [];
  for (const path of [...links, ...plain]) {
    const device = await target(path, folders);
    if (known.has(device)) continue;
    known.add(device);
    free.push(path);
  }
  return free;
}
