import { access } from "node:fs/promises";
import { release } from "node:os";

import type { HardwareServer } from "@tavi/contracts";

import { runCommand, type BoardCommand } from "../doctor/board.js";

/** What of this computer the answer depends on; a test passes its own. */
export interface HidingHost {
  readonly platform: NodeJS.Platform;
  readonly release: string;
  readonly run: BoardCommand;
  readonly has: (path: string) => Promise<boolean>;
}

const THIS: HidingHost = {
  platform: process.platform,
  release: release(),
  run: runCommand,
  has: async (path) =>
    await access(path).then(
      () => true,
      () => false,
    ),
};

/** The marks a container's maker leaves in it. */
const CONTAINER_MARKS = ["/.dockerenv", "/run/.containerenv"];

/**
 * Why a new device may look for this Tavi on the network and not find it, where that can be told: it runs in WSL2 behind
 * Windows' own address, or in a container, most of which hear nothing of what the network says to everybody.
 */
export async function hiddenFromNetwork({ platform, release: kernel, run, has }: HidingHost = THIS): Promise<HardwareServer["hidden"]> {
  if (platform !== "linux") return undefined;
  if ((await Promise.all(CONTAINER_MARKS.map(has))).includes(true)) return "container";
  if (!/microsoft/i.test(kernel)) return undefined;
  return (await run("wslinfo", ["--networking-mode"]))?.trim() === "mirrored" ? undefined : "wsl";
}
