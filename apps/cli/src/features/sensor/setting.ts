import type { Home, WorkspaceSettingsAnswer } from "@tavi/contracts";
import { definedOnly } from "@tavi/contracts/util";

import { EXIT } from "../../cli/exit.js";
import type { CliIo } from "../../cli/io.js";
import { configCommand } from "../config/client.js";

/** The home's rooms and things as `tavi config get` answers them, read through the owner when one runs, else the database. */
export async function readHome(
  dataDirectory: string,
  io: CliIo,
): Promise<{ readonly code: number; readonly home?: Home; readonly revision?: number }> {
  let text = "";
  const quiet: CliIo = { ...io, stdout: (chunk) => (text += chunk) };
  const code = await configCommand({ action: "get", key: "home", format: "json", dataDirectory }, quiet);
  if (code !== EXIT.ok) return { code };
  const { settings, revision } = JSON.parse(text) as WorkspaceSettingsAnswer;
  return { code, ...definedOnly({ home: settings.home, revision }) };
}

/** Saves them in place of those of `revision`: refused, saying so, where others were saved since. */
export async function saveHome(dataDirectory: string, home: Home, revision: number | undefined, io: CliIo): Promise<number> {
  return await configCommand(
    {
      ...{ action: "set", key: "home", value: JSON.stringify(home), format: "json", dataDirectory },
      ...definedOnly({ expectedRevision: revision }),
    },
    { ...io, stdout: () => undefined },
  );
}
