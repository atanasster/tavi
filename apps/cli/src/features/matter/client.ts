import { englishOf, textRef } from "@tavi/contracts";
import { errorMessage } from "@tavi/contracts/util";
import { makePrivateDirectory } from "@tavi/node-kit";

import { EXIT } from "../../cli/exit.js";
import type { CliIo } from "../../cli/io.js";
import type { ResolvedDataDirectory } from "../../cli/store.js";
import { socketPathTooLong } from "../../server/device-endpoint.js";
import { terminalText } from "../../shared/terminal-text.js";
import { answersAt, loadMatterAddOn, matterFolderOf, matterRunsOn } from "../things/matter.js";
import type { MatterCommandOptions } from "./parse.js";

/** `tavi matter serve`: the Matter server, in this process until it is told to end. */
export async function matterCommand(
  { dataDirectory, isOffline, isLoud }: ResolvedDataDirectory<MatterCommandOptions>,
  io: CliIo,
): Promise<number> {
  const refuse = (why: string): number => {
    io.stderr(`tavi matter serve: ${terminalText(why)}\n`);
    return EXIT.unavailable;
  };
  if (!matterRunsOn(process.platform)) return refuse(englishOf(textRef("error.home.matterNotHere")));
  try {
    const { matterSocketOf, runMatterServer } = await loadMatterAddOn();
    const folder = matterFolderOf(dataDirectory);
    const socket = matterSocketOf(folder);
    const tooLong = socketPathTooLong(socket, "The Matter server", "--data-dir");
    if (tooLong !== undefined) return refuse(tooLong.message);
    // Two of them would write over each other's keys.
    if (await answersAt(socket)) return refuse("it runs already for this data directory");
    process.umask(0o077);
    makePrivateDirectory(folder);
    await runMatterServer({ folder, ...(isOffline === true ? { isOffline } : {}), ...(isLoud === true ? { isLoud } : {}) });
  } catch (error) {
    return refuse(errorMessage(error));
  }
  // It sees to its own end.
  return await new Promise<never>(() => undefined);
}
