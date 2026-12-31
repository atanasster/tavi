import { spawn } from "node:child_process";
import { join } from "node:path";

import { OWN_MATTER_SERVER, TaviError, type ThingHears } from "@tavi/contracts";
import { errorMessage } from "@tavi/contracts/util";

import { defaultStepSystem, userScopeRunner, type StepSystem } from "../onboard/steps.js";
import { serviceManager } from "../start/manager.js";
import { startRecord } from "../start/record.js";
import { isWritten, labelOf, partAt, takeDown } from "../start/units.js";
import { answersAt, hasMatterServer, loadMatterAddOn, MATTER_SOCKET, matterFolderOf } from "../things/matter.js";

/** What became of the things when a home was given up, each by what it calls itself. */
export interface MatterLeft {
  readonly left: readonly string[];
  /** These go on believing that they are this home's, until somebody resets each. */
  readonly notReached: readonly string[];
  /** The server could not be asked, so nobody knows which there were. */
  readonly why?: string;
}

const STARTS_WITHIN_MS = 30_000;
const ENDS_WITHIN_MS = 15_000;

/** Runs the server for as long as `use` takes. */
async function withServer<T>(folder: string, socket: string, system: StepSystem, use: () => Promise<T>): Promise<T> {
  const { nodePath, entryPath, dataDirectory } = system;
  // It asks nothing of the internet: letting go of a thing needs none of it.
  const child = spawn(nodePath, [entryPath, "matter", "serve", "--offline", "--data-dir", dataDirectory], { stdio: "ignore" });
  const ended = new Promise<void>((resolve) => {
    child.once("exit", () => resolve());
    child.once("error", () => resolve());
  });
  let isOver = false;
  void ended.then(() => (isOver = true));
  try {
    for (let waited = 0; !(await answersAt(socket)); waited += LOOK_MS) {
      if (isOver || waited >= STARTS_WITHIN_MS) throw new Error(`the server for ${folder} did not start`);
      await system.sleep(LOOK_MS);
    }
    return await use();
  } finally {
    child.kill();
    const isKilled = await Promise.race([ended.then(() => true), system.sleep(ENDS_WITHIN_MS).then(() => false)]);
    if (!isKilled) child.kill("SIGKILL");
    await ended;
  }
}
const LOOK_MS = 250;
/** A thing that did not come up by then is most likely off. */
const FOUND_WITHIN_MS = 10_000;

/** Refuses where the server is not this account's to end: it would make its folder again, and its things would be let go of for nothing. */
export async function mayLeaveMatter(
  dataDirectory: string,
  system: StepSystem = defaultStepSystem(dataDirectory, userScopeRunner),
): Promise<void> {
  if (!hasMatterServer(dataDirectory) || !(await answersAt(socketOf(dataDirectory)))) return;
  const manager = serviceManager(system);
  if (manager !== undefined && manager.kind !== "task" && (await partAt(manager, system, "matter")) !== undefined) return;
  throw notMine();
}
const socketOf = (dataDirectory: string): string => join(matterFolderOf(dataDirectory), MATTER_SOCKET);
const notMine = (): TaviError =>
  new TaviError(
    "UNAVAILABLE",
    `the server for the home's lights and plugs runs, and not as this account's service, so nothing was let go of or deleted: end it where it was started, or stop ${labelOf("matter")} as the administrator, then try again`,
  );

/** Has each thing leave the home, with the server's service ended first; undefined where there is no server of Tavi's. */
export async function leaveMatter(
  dataDirectory: string,
  system: StepSystem = defaultStepSystem(dataDirectory, userScopeRunner),
): Promise<MatterLeft | undefined> {
  if (!hasMatterServer(dataDirectory)) return undefined;
  const folder = matterFolderOf(dataDirectory);
  await mayLeaveMatter(dataDirectory, system);
  await endService(system);
  if (await answersAt(socketOf(dataDirectory))) throw notMine();
  try {
    const { createMatterProvider, matterSocketOf } = await loadMatterAddOn();
    const socket = matterSocketOf(folder);
    return await withServer(folder, socket, system, async () => {
      const provider = createMatterProvider({ server: OWN_MATTER_SERVER, at: { socket } });
      const over = new AbortController();
      const there = new Set<string>();
      const nothing = (): void => undefined;
      const hears: ThingHears = {
        ...{
          value: nothing,
          senses: nothing,
          pressed: nothing,
          gone: nothing,
          away: nothing,
          unsure: nothing,
          down: nothing,
          back: nothing,
        },
        thing: ({ id, there: isThere }) => void (isThere && there.add(id.split("-")[0] ?? id)),
      };
      const ran = provider.start(hears, over.signal);
      try {
        const nodes = await provider.nodes();
        // The server was started just now, and finds them one by one.
        for (let waited = 0; waited < FOUND_WITHIN_MS && nodes.some(({ id }) => !there.has(id)); waited += LOOK_MS)
          await system.sleep(LOOK_MS);
        const ends = await Promise.all(
          nodes.map(async ({ id, title = id }) => ({ title, isTold: await provider.remove(id).catch(() => false) })),
        );
        const which = (isTold: boolean) => ends.filter((one) => one.isTold === isTold).map(({ title }) => title);
        return { left: which(true), notReached: which(false) };
      } finally {
        over.abort();
        await ran;
      }
    });
  } catch (error) {
    return { left: [], notReached: [], why: errorMessage(error) };
  }
}

/** Ends the program that keeps the server running: it would make its folder again. */
async function endService(system: StepSystem): Promise<void> {
  const manager = serviceManager(system);
  if (manager === undefined || manager.kind === "task") return;
  const there = await partAt(manager, system, "matter");
  if (there === undefined) return;
  if (isWritten(manager, system, "matter", there, startRecord(system.dataDirectory))) await takeDown(manager, system, "matter", there);
  else await manager.stop(labelOf("matter"), there.atLogin);
}

/** What a reset says of it. */
export function matterLeftLines({ left, notReached, why }: MatterLeft): string {
  if (why !== undefined)
    return `the home's lights and plugs could not be told that they are nobody's now (${why}): reset each of them before another home can have it\n`;
  return [
    ...(left.length === 0 ? [] : [`lights and plugs let go of: ${left.join(", ")}\n`]),
    ...(notReached.length === 0
      ? []
      : [
          `these did not answer, and still believe that they are yours: ${notReached.join(", ")}. Reset each before another home can have it\n`,
        ]),
  ].join("");
}
