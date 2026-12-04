import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";

import { DEFAULT_DISPLAY_ACCOUNT } from "../service/device-unit.js";
import { type BoardCommand, runCommand } from "./board.js";

/**
 * What `tavi doctor` says of a board's screen, under the device profile on Linux, once the display's account exists
 * (its group, `tavi-display` unless named): whether there is a panel (a DRM card) and a touch screen, and whether
 * each is open to that group, as the udev rules `tavi service unit --display` prints make them. The owner runs as an
 * account of its own, so it reads each device's group and mode rather than opening it.
 */
export interface DisplayPanelReport {
  /** The display's group, which the panel and the touch screen must be open to. */
  readonly account: string;
  /** The panel: absent when `/dev/dri` has no card. */
  readonly panel?: DeviceAccess;
  /** The touch screen: absent when no input device is one. */
  readonly touch?: DeviceAccess;
}

interface DeviceAccess {
  readonly path: string;
  /** Read and write for the display's group, or for everyone. */
  readonly open: boolean;
}

/** A device's group and mode, as `stat` gives them; undefined when it is not there. */
export type DeviceStat = (path: string) => Promise<{ readonly mode: number; readonly gid: number } | undefined>;

const statDevice: DeviceStat = (path) => stat(path).catch(() => undefined);

/** The group's id, from `getent group`; undefined when there is no such group. */
async function groupId(group: string, run: BoardCommand): Promise<number | undefined> {
  const entry = (await run("getent", ["group", group]))?.trim();
  const gid = entry?.split(":")[2];
  return gid === undefined || !/^\d+$/.test(gid) ? undefined : Number(gid);
}

/** Whether `path` can be read and written by a member of group `gid`, by its group or its mode for everyone. */
async function accessOf(path: string, gid: number, statOf: DeviceStat): Promise<DeviceAccess> {
  const found = await statOf(path);
  const mode = found?.mode ?? 0;
  const open = found !== undefined && ((found.gid === gid && (mode & 0o060) === 0o060) || (mode & 0o006) === 0o006);
  return { path, open };
}

/** The first of `paths` open to `gid`, else the first: what to report. */
async function bestOf(paths: readonly string[], gid: number, statOf: DeviceStat): Promise<DeviceAccess | undefined> {
  const reports = await Promise.all(paths.map((path) => accessOf(path, gid, statOf)));
  return reports.find((report) => report.open) ?? reports[0];
}

/** Device names in `folder` matching `pattern`, in number order. */
async function devicesIn(folder: string, pattern: RegExp): Promise<readonly string[]> {
  const names = await readdir(folder).catch(() => [] as string[]);
  const number = (name: string) => Number(/\d+$/.exec(name)?.[0] ?? 0);
  return names
    .filter((name) => pattern.test(name))
    .toSorted((a, b) => number(a) - number(b))
    .map((name) => join(folder, name));
}

/** The board's screen, for the display's group; nothing off Linux or where the display has no account. */
export async function displayPanelReport(
  options: {
    readonly platform?: NodeJS.Platform;
    readonly run?: BoardCommand;
    readonly devFolder?: string;
    readonly group?: string;
    readonly statOf?: DeviceStat;
  } = {},
): Promise<DisplayPanelReport | undefined> {
  if ((options.platform ?? process.platform) !== "linux") return undefined;
  const run = options.run ?? runCommand;
  const account = options.group ?? DEFAULT_DISPLAY_ACCOUNT;
  const statOf = options.statOf ?? statDevice;
  const gid = await groupId(account, run);
  if (gid === undefined) return undefined;
  const dev = options.devFolder ?? "/dev";
  const panel = await bestOf(await devicesIn(join(dev, "dri"), /^card\d+$/), gid, statOf);
  const events = await devicesIn(join(dev, "input"), /^event\d+$/);
  const marked = await Promise.all(
    events.map(async (path) => {
      const properties = await run("udevadm", ["info", "--query=property", `--name=${path}`]);
      return properties?.split("\n").some((line) => line.trim() === "ID_INPUT_TOUCHSCREEN=1") === true;
    }),
  );
  const touch = await bestOf(
    events.filter((_, index) => marked[index] === true),
    gid,
    statOf,
  );
  return { account, ...(panel === undefined ? {} : { panel }), ...(touch === undefined ? {} : { touch }) };
}
