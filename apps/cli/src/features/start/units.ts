import { DEFAULT_SERVICE_LABEL, renderServiceUnit } from "../service/unit.js";
import { BESIDE, renderBesideUnit } from "../service/beside-unit.js";
import { unitNamesDataDirectory } from "../onboard/facts.js";
import type { StepSystem } from "../onboard/steps.js";
import type { Ran, ServiceManager } from "./manager.js";
import type { StartRecord } from "./record.js";

/** What Tavi is made of, in the order it is started: the owner first, which the others are clients of. */
export const PARTS = ["serve", "ui", "door", "matter"] as const;
export type Part = (typeof PARTS)[number];

export const labelOf = (part: Part): string => (part === "serve" ? DEFAULT_SERVICE_LABEL : BESIDE[part].label);

export type UnitSystem = Pick<
  StepSystem,
  "dataDirectory" | "nodePath" | "entryPath" | "windowsUser" | "readText" | "writeText" | "remove" | "run"
>;

export interface UnitWish {
  readonly part: Part;
  readonly atLogin: boolean;
  /** The page's, where it is not the one it takes by itself. */
  readonly port?: number;
}

/** One that keeps something else running, or that an administrator put there: not this command's to change. */
export interface Taken {
  readonly path: string;
  readonly ours: boolean;
}

function rendered(manager: ServiceManager, system: UnitSystem, { part, atLogin, port }: UnitWish): string {
  const common = {
    kind: manager.kind,
    nodePath: system.nodePath,
    executablePath: system.entryPath,
    dataDirectory: system.dataDirectory,
    label: labelOf(part),
    ...(manager.kind === "systemd" ? { systemd: { scope: "user" as const } } : {}),
    ...(manager.kind === "task" && system.windowsUser !== undefined ? { windowsUser: system.windowsUser, atLogon: atLogin } : {}),
  };
  if (part === "serve") return renderServiceUnit(common);
  return renderBesideUnit({ ...common, which: part, ownerLabel: DEFAULT_SERVICE_LABEL, ...(port === undefined ? {} : { port }) });
}

/** Where the part's file is now, and whether a login reads it; undefined where there is none for this data directory. */
export async function partAt(manager: ServiceManager, system: UnitSystem, part: Part): Promise<Unit | undefined> {
  for (const atLogin of [true, false]) {
    const path = manager.path(labelOf(part), atLogin);
    const text = await system.readText(path);
    if (text === undefined || !unitNamesDataDirectory(text, system.dataDirectory)) continue;
    // Task Scheduler keeps both kinds in one place: only what the file says tells them apart.
    return { path, atLogin: manager.kind === "task" ? text.includes("<LogonTrigger>") : atLogin, text };
  }
  return undefined;
}

/** What already has the part's name and is not this data directory's, or not this account's; undefined when the name is free. */
export async function partTaken(manager: ServiceManager, system: UnitSystem, part: Part): Promise<Taken | undefined> {
  const label = labelOf(part);
  const systemWide = manager.systemPath(label);
  if (systemWide !== undefined) {
    const text = await system.readText(systemWide);
    if (text !== undefined && unitNamesDataDirectory(text, system.dataDirectory)) return { path: systemWide, ours: true };
  }
  for (const atLogin of [true, false]) {
    const path = manager.path(label, atLogin);
    const text = await system.readText(path);
    if (text !== undefined && !unitNamesDataDirectory(text, system.dataDirectory)) return { path, ours: false };
  }
  const other = await manager.others(label);
  return other === undefined ? undefined : { path: other, ours: false };
}

/** The port a page's unit names; undefined where it takes its own. */
export function portIn(text: string): number | undefined {
  const named = /--port\D{1,24}(\d{4,5})/u.exec(text)?.[1];
  return named === undefined ? undefined : Number(named);
}

export type Unit = Readonly<{ path: string; atLogin: boolean; text: string }>;

/** Whether `tavi start` wrote the file, or would write the same: anything else is a person's own, and stays as they have it. */
export function isWritten(manager: ServiceManager, system: UnitSystem, part: Part, unit: Unit, record: StartRecord): boolean {
  const port = part === "ui" ? portIn(unit.text) : undefined;
  const same = (): string => rendered(manager, system, { part, atLogin: unit.atLogin, ...(port === undefined ? {} : { port }) });
  return record.wrote(part, unit.text) || unit.text === same();
}

/** What became of a part: the command that failed, if one did, and whether a login starts it. */
export interface Up {
  readonly failed?: Ran;
  readonly atLogin: boolean;
  /** `tavi start` wrote its file. */
  readonly written: boolean;
}

/**
 * Has the part running as wished: its file written where it differs, and started. A file that somebody else wrote for this
 * data directory is started as it is. `build` is this Tavi's: what `tavi start` started with another is started again, as
 * is anything with `again`.
 */
export async function bringUp(
  manager: ServiceManager,
  system: UnitSystem,
  wish: UnitWish,
  { record, build, again }: { readonly record: StartRecord; readonly build: string; readonly again: boolean },
): Promise<Up> {
  const { part } = wish;
  const label = labelOf(part);
  const there = await partAt(manager, system, part);
  const text = rendered(manager, system, wish);
  const written = there === undefined || isWritten(manager, system, part, there, record);
  if (there !== undefined && (!written || (there.text === text && there.atLogin === wish.atLogin))) {
    const failed = await manager.start(label, there.atLogin, again || record.olderThan(part, build));
    if (failed === undefined && written) {
      if (!record.wrote(part, there.text)) record.writing(part, there.text);
      record.started(part, build);
    }
    return { ...(failed === undefined ? {} : { failed }), atLogin: there.atLogin, written };
  }
  if (there !== undefined) await takeDown(manager, system, part, there);
  record.writing(part, text);
  const path = manager.path(label, wish.atLogin);
  // schtasks reads a task as UTF-16 with a byte order mark.
  if (manager.kind === "task") await system.writeText(path, `\ufeff${text}`, "utf16le");
  else await system.writeText(path, text);
  let failed = await manager.start(label, wish.atLogin, there !== undefined);
  // Another start at the same moment may have been first: then it runs from this file, and a second look finds that.
  if (failed !== undefined && there === undefined && (await manager.start(label, wish.atLogin, false)) === undefined) failed = undefined;
  if (failed === undefined) record.started(part, build);
  // One that never ran is not left for a login to try.
  else if (there === undefined) await system.remove(path);
  return { ...(failed === undefined ? {} : { failed }), atLogin: wish.atLogin, written: true };
}

/** Stops the part and takes it out of the service manager, its file with it. Answers the command that failed, if one did. */
export async function takeDown(manager: ServiceManager, system: UnitSystem, part: Part, there: Unit): Promise<Ran | undefined> {
  const failed = await manager.forget(labelOf(part), there.atLogin);
  // Without its file it would still be started, and no longer be known.
  if (failed !== undefined) return failed;
  await system.remove(there.path);
  if (manager.kind === "systemd") await system.run("systemctl", ["--user", "daemon-reload"]);
  return undefined;
}
