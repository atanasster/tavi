import type { ShownDeviceSetting } from "@tavi/contracts";

import { takesOfSetting, type SettingShape } from "./declared-settings.js";

/** The settings of a device as `tavi device setting` prints them. */

const LEVELS = {
  preference: "a chat you let may change it",
  behaviour: "you are asked each time a chat would change it",
  safety: "changed at the device alone, for safety",
  private: "changed at the device alone, for privacy",
} as const satisfies Record<ShownDeviceSetting["level"], string>;
const STATUS = {
  applied: undefined,
  local: "chosen at the device",
  clamped: "the nearest it allows",
  pending: "it changes once the device has started again",
  refused: "it did not take the other",
} as const satisfies Record<NonNullable<ShownDeviceSetting["said"]>["status"], string | undefined>;

/** `volume: 40 % (takes a whole number, 0 to 100 %)`, and a line for each thing more there is to say of it. */
export function settingText(shown: ShownDeviceSetting): string {
  const { id, board, title, unit, said, wanted, waits, pinned, level, held } = shown;
  const figure = (value: unknown): string => `${String(value)}${unit === undefined || typeof value !== "number" ? "" : ` ${unit}`}`;
  const status = said === undefined ? undefined : STATUS[said.status];
  const differs = wanted !== undefined && wanted !== said?.value;
  return [
    `${id}${board === null ? "" : ` of ${board}`}${title === undefined ? "" : ` (${JSON.stringify(title)})`}: ${
      said === undefined ? "the device has not said yet" : figure(said.value)
    }${status === undefined ? "" : `, ${status}`}`,
    ...(differs ? [`  wanted: ${figure(wanted)}${waits ? ", once the device takes it" : ""}`] : []),
    ...(pinned ? ["  pinned: it goes back to that when it is changed at the device"] : []),
    `  takes ${takesOfSetting(shown as SettingShape)}; ${LEVELS[level]}`,
    ...(held ? ["  its new firmware makes something else of it: look at that and approve it first"] : []),
  ].join("\n");
}
