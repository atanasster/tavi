import type { HardwareDoor } from "@tavi/contracts";
import { serialLock } from "@tavi/node-kit";

import { BUILD_ID } from "../../build-id.js";
import type { Door } from "../door/owner.js";
import { defaultStepSystem, userScopeRunner, type StepSystem } from "../onboard/steps.js";
import { comesBack, keptBy, runBeside } from "./beside.js";

/**
 * The door turned on from a page: its program is a process of its own, which `tavi start` would start the next time. Here
 * the owner has the same service manager start it now, so that nobody has to go to a terminal for a device.
 */

/** How long the program has to say that it listens before the answer is given without it. */
const HEARD_WAIT_MS = 10_000;
const LOOK_MS = 250;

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
    const kept = await keptBy(system);
    if (!door.running()) {
      const unkept = await runBeside("door", kept, system, build);
      if (unkept !== undefined) return { door: door.state(), unkept };
    }
    const { open, port } = await heard(door, system);
    if (!door.running()) return { door: door.state(), unkept: { why: "starting" } };
    if (open.length === 0) return { door: door.state(), unkept: { why: "closed", port } };
    return { door: door.state(), kept: kept !== undefined && (await comesBack("door", kept, system)) ? "login" : "now" };
  });
}

/** Where the program listens, once it says so, or as it is when it had its time. */
async function heard(door: Pick<Door, "listening">, system: StepSystem): Promise<ReturnType<Door["listening"]>> {
  for (let waited = 0; door.listening().open.length === 0 && waited < HEARD_WAIT_MS; waited += LOOK_MS) await system.sleep(LOOK_MS);
  return door.listening();
}
