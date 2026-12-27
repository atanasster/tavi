import type { WorkspaceSettingsAnswer } from "@tavi/contracts";
import { definedOnly } from "@tavi/contracts/util";

import { EXIT } from "../../cli/exit.js";
import type { CliIo } from "../../cli/io.js";
import { configCommand } from "../config/client.js";

/** The settings a sensor command reads and writes back whole: the home systems, and the home's rooms and sensors. */
const SETTING_OF = { "sensor.sources": "sensorSources", "sensor.home": "sensorHome" } as const;
type SensorSetting = keyof typeof SETTING_OF;
type SettingValue<Key extends SensorSetting> = WorkspaceSettingsAnswer["settings"][(typeof SETTING_OF)[Key]];

/** One of them as `tavi config get` answers it, read through the owner when one runs, else the database. */
export async function readSensorSetting<Key extends SensorSetting>(
  dataDirectory: string,
  key: Key,
  io: CliIo,
): Promise<{ readonly code: number; readonly value?: SettingValue<Key>; readonly revision?: number }> {
  let text = "";
  const code = await configCommand({ action: "get", key, format: "json", dataDirectory }, { ...io, stdout: (chunk) => (text += chunk) });
  if (code !== EXIT.ok) return { code };
  const answer = JSON.parse(text) as WorkspaceSettingsAnswer;
  const value: SettingValue<Key> | undefined = answer.settings[SETTING_OF[key]];
  return { code, ...definedOnly({ value, revision: answer.revision }) };
}

/** Saves one of them, in place of the one of `revision`: refused, saying so, where another was saved since. */
export async function saveSensorSetting(
  dataDirectory: string,
  key: SensorSetting,
  value: object,
  revision: number | undefined,
  io: CliIo,
): Promise<number> {
  return await configCommand(
    {
      action: "set",
      key,
      value: JSON.stringify(value),
      ...definedOnly({ expectedRevision: revision }),
      format: "json",
      dataDirectory,
    },
    { ...io, stdout: () => undefined },
  );
}
