import { capture } from "@tavi/test-support";

import { parseArgs } from "../../src/cli/parse.js";
import { deviceCliCommand, type DeviceCliHost } from "../../src/features/device/client.js";

/** `tavi device` with `argv`, and with no owner: on the database of `dataDirectory` itself. */
export async function runDevice(dataDirectory: string, ...argv: string[]) {
  const { device } = parseArgs(["device", ...argv]);
  const said = capture();
  const exit = await deviceCliCommand({ ...device, dataDirectory } as never, said.io, { platform: "linux" } as DeviceCliHost);
  return { exit, out: said.stdout(), err: said.stderr() };
}
