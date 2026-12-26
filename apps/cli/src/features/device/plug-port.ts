import { DEFAULT_CABLE_BAUD, gatewayOf, type HardwareListening, type HardwareUnit, type HardwareUnits } from "@tavi/contracts";
import { sleep } from "@tavi/node-kit";

import { EXIT } from "../../cli/exit.js";
import type { CliIo } from "../../cli/io.js";
import type { AskOwner } from "./join-unit.js";
import type { DeviceCliOptions } from "./parse.js";

/** How long a board is waited for that restarted as its port was opened, and how often it is looked for. */
const SPEAKS = { speaksMs: 15_000, lookMs: 500 };

/**
 * `tavi device plug <port>`: has the door listen there, and says which board it is, by its own word. It waits for the
 * person as a unit does. Answers the exit code.
 */
export async function listenOnPort(
  options: DeviceCliOptions,
  io: CliIo,
  owner: AskOwner,
  /** A board that waits, with what a person looks at before they let it in. */
  shown: (unit: HardwareUnit) => string,
  /** A better name for the port, when there is one. */
  advice: string,
  { speaksMs, lookMs } = SPEAKS,
): Promise<number> {
  const cable = { port: options.port ?? "", baud: options.baud ?? DEFAULT_CABLE_BAUD };
  const listening = await owner<HardwareListening>({ action: "listen", cable });
  if ("exit" in listening) return listening.exit;
  // Under the name it is known by already, where that is another.
  const { port } = listening.result;
  for (const until = Date.now() + speaksMs; ; await sleep(lookMs)) {
    const units = await owner<HardwareUnits>({ action: "units" });
    if ("exit" in units) return units.exit;
    const come = units.result.units.find((unit) => unit.cable?.port === port && unit.cable.baud === cable.baud);
    if (come !== undefined) {
      io.stdout(options.format === "json" ? `${JSON.stringify({ unit: come }, null, 2)}\n` : shown(come));
      return EXIT.ok;
    }
    if (Date.now() >= until) break;
  }
  const gateway = gatewayOf(cable.port);
  const why =
    gateway === undefined
      ? `is its sketch on it, and is ${String(cable.baud)} baud its rate (--baud)?`
      : `is ${gateway.deviceId}/${gateway.part}, which carries it, connected, and is the door on?`;
  io.stderr(
    `nothing on ${cable.port} has said who it is: ${why} It is listened to for ten minutes, and tavi device waiting shows it once it does\n${advice}`,
  );
  return EXIT.resumeNotApplicable;
}
