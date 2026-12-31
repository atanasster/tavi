import { errorMessage } from "@tavi/contracts/util";

import { defaultDataDirectory } from "../../shared/data-directory.js";
import { shellQuoted, terminalText } from "../../shared/terminal-text.js";
import type { StepSystem } from "../onboard/steps.js";
import { BESIDE, type BesideKind } from "../service/beside-unit.js";
import { serviceManager, type ServiceManager } from "./manager.js";
import { startRecord } from "./record.js";
import { bringUp, partAt, partTaken } from "./units.js";

/**
 * A program that runs beside the owner, started by the owner itself once a home has a use for it: it is a process of its own,
 * which `tavi start` would start the next time, and the same service manager starts it now.
 */

/** The most of what a service manager said that a page is told. */
const SAID_MAX = 300;

/** Why the program is not kept running here. */
export type Unkept =
  | { readonly why: "by-hand"; readonly command: string }
  | { readonly why: "service"; readonly path: string }
  | { readonly why: "failed"; readonly said: string };

/** The service manager that keeps programs of this account running, where there is one that answers. */
export async function keptBy(system: StepSystem): Promise<ServiceManager | undefined> {
  const manager = system.wsl === 1 ? undefined : serviceManager(system);
  return manager !== undefined && (await manager.answers()) ? manager : undefined;
}

/** Has the program run, now and at every login where the rest of Tavi does; else why it does not. */
export async function runBeside(
  part: BesideKind,
  manager: ServiceManager | undefined,
  system: StepSystem,
  build: string,
): Promise<Unkept | undefined> {
  const byHand = { why: "by-hand", command: commandFor(part, system) } as const;
  if (manager === undefined) return byHand;
  const taken = await partTaken(manager, system, part);
  // An administrator's is theirs to start; another data directory's keeps its name, and this one's runs beside it.
  if (taken !== undefined) return taken.ours ? { why: "service", path: terminalText(taken.path) } : byHand;
  const atLogin = await restAtLogin(manager, system);
  try {
    const record = startRecord(system.dataDirectory);
    const { failed } = await bringUp(manager, system, { part, atLogin }, { record, build, again: false });
    return failed === undefined ? undefined : { why: "failed", said: shown(`${failed.command}: ${failed.output}`) };
  } catch (error) {
    // A folder this account may not write in, or a full disk.
    return { why: "failed", said: shown(errorMessage(error)) };
  }
}

const shown = (text: string): string => terminalText(text).trim().slice(0, SAID_MAX);

/** What a person types to run it, for this data directory where it is not the one a bare command takes. */
function commandFor(part: BesideKind, { dataDirectory, platform }: StepSystem): string {
  const command = `tavi ${BESIDE[part].command.join(" ")}`;
  if (dataDirectory === defaultDataDirectory()) return command;
  return `${command} --data-dir ${platform === "win32" ? `"${dataDirectory}"` : shellQuoted(dataDirectory)}`;
}

/** Whether the rest of Tavi starts by itself: with this account's login, or as an administrator set it up. */
async function restAtLogin(manager: ServiceManager, system: StepSystem): Promise<boolean> {
  const mine = (await partAt(manager, system, "serve")) ?? (await partAt(manager, system, "ui"));
  return mine === undefined ? (await partTaken(manager, system, "serve"))?.ours === true : mine.atLogin;
}

/** Whether the program is started again after a restart of the computer. */
export async function comesBack(part: BesideKind, manager: ServiceManager, system: StepSystem): Promise<boolean> {
  const mine = await partAt(manager, system, part);
  return mine === undefined ? (await partTaken(manager, system, part))?.ours === true : mine.atLogin;
}
