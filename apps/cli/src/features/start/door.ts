import type { HardwareDoor } from "@tavi/contracts";
import { errorMessage } from "@tavi/contracts/util";
import { serialLock } from "@tavi/node-kit";

import { BUILD_ID } from "../../build-id.js";
import { defaultDataDirectory } from "../../shared/data-directory.js";
import { shellQuoted, terminalText } from "../../shared/terminal-text.js";
import type { Door } from "../door/owner.js";
import { defaultStepSystem, userScopeRunner, type StepSystem } from "../onboard/steps.js";
import { serviceManager, type ServiceManager } from "./manager.js";
import { startRecord } from "./record.js";
import { bringUp, partAt, partTaken } from "./units.js";

/**
 * The door turned on from a page: its program is a process of its own, which `tavi start` would start the next time. Here
 * the owner has the same service manager start it now, so that nobody has to go to a terminal for a device.
 */

/** How long the program has to say that it listens before the answer is given without it. */
const HEARD_WAIT_MS = 10_000;
const LOOK_MS = 250;
/** The most of what a service manager said that a page is told. */
const SAID_MAX = 300;

/** One at a time: two pages would each start one. */
const alone = serialLock();

interface TurnOptions {
  readonly system?: StepSystem;
  readonly build?: string;
}

export async function turnDoor(
  door: Pick<Door, "turn" | "running" | "state" | "listening">,
  on: boolean,
  dataDirectory: string,
  { system = defaultStepSystem(dataDirectory, userScopeRunner), build = BUILD_ID }: TurnOptions = {},
): Promise<HardwareDoor> {
  return await alone(async () => {
    await door.turn(on);
    // Off, the program stays: it opens nothing, and still reads the boards that are on this computer's own cables.
    if (!on) return { door: door.state() };
    const manager = system.wsl === 1 ? undefined : serviceManager(system);
    const kept = manager !== undefined && (await manager.answers()) ? manager : undefined;
    if (!door.running()) {
      const unkept = await run(kept, system, build);
      if (unkept !== undefined) return { door: door.state(), unkept };
    }
    const { open, port } = await heard(door, system);
    if (!door.running()) return { door: door.state(), unkept: { why: "starting" } };
    if (open.length === 0) return { door: door.state(), unkept: { why: "closed", port } };
    return { door: door.state(), kept: kept !== undefined && (await comesBack(kept, system)) ? "login" : "now" };
  });
}

/** Where the program listens, once it says so, or as it is when it had its time. */
async function heard(door: Pick<Door, "listening">, system: StepSystem): Promise<ReturnType<Door["listening"]>> {
  for (let waited = 0; door.listening().open.length === 0 && waited < HEARD_WAIT_MS; waited += LOOK_MS) await system.sleep(LOOK_MS);
  return door.listening();
}

/** Has the door's program run, now and at every login where the rest of Tavi does; else why it does not. */
async function run(manager: ServiceManager | undefined, system: StepSystem, build: string): Promise<HardwareDoor["unkept"]> {
  const byHand = { why: "by-hand", command: commandFor(system) } as const;
  if (manager === undefined) return byHand;
  const taken = await partTaken(manager, system, "door");
  // An administrator's is theirs to start; another data directory's keeps its name, and this one's runs beside it.
  if (taken !== undefined) return taken.ours ? { why: "service", path: terminalText(taken.path) } : byHand;
  const atLogin = await restAtLogin(manager, system);
  try {
    const record = startRecord(system.dataDirectory);
    const { failed } = await bringUp(manager, system, { part: "door", atLogin }, { record, build, again: false });
    return failed === undefined ? undefined : { why: "failed", said: shown(`${failed.command}: ${failed.output}`) };
  } catch (error) {
    // A folder this account may not write in, or a full disk: the door is on by now, and nothing listens.
    return { why: "failed", said: shown(errorMessage(error)) };
  }
}

const shown = (text: string): string => terminalText(text).trim().slice(0, SAID_MAX);

/** What a person types to run it, for this data directory where it is not the one a bare command takes. */
function commandFor({ dataDirectory, platform }: StepSystem): string {
  if (dataDirectory === defaultDataDirectory()) return "tavi door serve";
  return `tavi door serve --data-dir ${platform === "win32" ? `"${dataDirectory}"` : shellQuoted(dataDirectory)}`;
}

/** Whether the rest of Tavi starts by itself: with this account's login, or as an administrator set it up. */
async function restAtLogin(manager: ServiceManager, system: StepSystem): Promise<boolean> {
  const mine = (await partAt(manager, system, "serve")) ?? (await partAt(manager, system, "ui"));
  return mine === undefined ? (await partTaken(manager, system, "serve"))?.ours === true : mine.atLogin;
}

/** Whether the door's program is started again after a restart of the computer. */
async function comesBack(manager: ServiceManager, system: StepSystem): Promise<boolean> {
  const mine = await partAt(manager, system, "door");
  return mine === undefined ? (await partTaken(manager, system, "door"))?.ours === true : mine.atLogin;
}
