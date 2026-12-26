import {
  isSetFromAfar,
  manifestBodies,
  stricterLevel,
  type DeviceManifest,
  type DeviceRecord,
  type ManifestSetting,
  type SettingLevel,
  type SettingValue,
} from "@tavi/contracts";
import { definedOnly } from "@tavi/contracts/util";

import { isOrder } from "./declared-tools.js";

/**
 * The settings that a device's boards declare, as a person approved them: which there are, who may change each, and
 * whether a value is one that it takes.
 */

type OfType<Type extends ManifestSetting["type"]> = Omit<Extract<ManifestSetting, { readonly type: Type }>, "default" | "level">;
/** A setting's range without the maker's level, and with a default only where the maker chose one. */
export type SettingShape = (OfType<"integer"> | OfType<"number"> | OfType<"boolean"> | OfType<"string">) & {
  readonly default?: SettingValue;
};

export interface DeclaredSetting {
  /** The board that has it: null, a device that is one thing. */
  readonly board: string | null;
  readonly setting: SettingShape;
  /** The least strict it may be held to. */
  readonly leastLevel: SettingLevel;
  /** Firmware that waits to be approved makes something else of it, or leaves it out. */
  readonly held: boolean;
}

export interface SettingsDeclaredBy {
  readonly device: Pick<DeviceRecord, "parts">;
  readonly approved: ReadonlyMap<string | null, DeviceManifest>;
  /** The settings that each board's next manifest, which waits, makes another thing of, or leaves out. */
  readonly changedSettings?: ReadonlyMap<string | null, ReadonlySet<string>>;
}

/** What a speaker's loudness is called, by its maker or else by the server. */
export const VOLUME_SETTING = "volume";

/** Names that are never a preference, whatever the maker says: whether it hears and sees, and what keeps it from harm. */
const PRIVATE_WORDS: readonly string[] = [
  ...["camera", "webcam", "cam", "video", "microphone", "mic", "listen", "listening", "hear", "hearing"],
  ...["record", "recording", "recorder", "mute", "muted", "unmute", "unmuted", "privacy"],
];
const SAFETY_WORDS: readonly string[] = ["deadman", "estop", "emergency", "torque", "force", "safety", "interlock"];
/** The same of a device that moves. */
const MOVER_WORDS: readonly string[] = ["speed", "velocity", "acceleration", "accel", "limit", "distance", "current"];

function leastLevelOf({ id, level }: Pick<ManifestSetting, "id" | "level">, moves: boolean): SettingLevel {
  // `mic2_on` and `cameras_on` name what `mic_on` and `camera_on` do.
  const words = id.split("_").flatMap((word) => {
    const one = word.replace(/\d+$/u, "");
    return [one, one.replace(/s$/u, "")];
  });
  const any = (names: readonly string[]): boolean => words.some((word) => names.includes(word));
  const byName = any(PRIVATE_WORDS) ? "private" : any(SAFETY_WORDS) || (moves && any(MOVER_WORDS)) ? "safety" : "preference";
  return stricterLevel(level, byName);
}

/** Whether what has this manifest moves. */
export const movesBy = (manifest: DeviceManifest): boolean =>
  manifestBodies(manifest).some(
    ({ capabilities, tools = [] }) => capabilities?.moves !== undefined || tools.some(({ exec }) => exec.class === "move"),
  );

/**
 * The settings of one board: those it declares, and the volume of a speaker whose loudness it says the range of. `moves`
 * says whether any board of its device moves.
 */
export function settingsIn(
  manifest: DeviceManifest,
  moves: boolean = movesBy(manifest),
): readonly Pick<DeclaredSetting, "setting" | "leastLevel">[] {
  const bodies = manifestBodies(manifest);
  const own = (manifest.settings ?? []).map((one) => {
    const { level: _level, ...setting } = one;
    return { setting, leastLevel: leastLevelOf(one, moves) };
  });
  const volume = bodies.flatMap(({ capabilities }) => capabilities?.speaks?.volume ?? [])[0];
  if (volume === undefined || own.some(({ setting }) => setting.id === VOLUME_SETTING)) return own;
  // A range such as 0 to 1 is in parts of one.
  const type = Number.isInteger(volume.min) && Number.isInteger(volume.max) && volume.max - volume.min >= 10 ? "integer" : "number";
  return [...own, { setting: { id: VOLUME_SETTING, type, ...volume }, leastLevel: "preference" }];
}

/** All of a device's settings, a board after another. */
export function settingsOf({ device, approved, changedSettings }: SettingsDeclaredBy): readonly DeclaredSetting[] {
  const boards = device.parts.length === 0 ? [null] : device.parts.map(({ part }) => part);
  const moves = [...approved.values()].some(movesBy);
  return boards.flatMap((board) => {
    const manifest = approved.get(board);
    if (manifest === undefined) return [];
    return settingsIn(manifest, moves).map((one) => ({
      ...one,
      board,
      held: changedSettings?.get(board)?.has(one.setting.id) === true,
    }));
  });
}

/** Whether a chat may be told of it: neither it nor a value of it reads like an order. */
export const isTold = ({ setting }: Pick<DeclaredSetting, "setting">): boolean =>
  ![setting.id, ...(setting.type === "string" ? setting.values : [])].some(isOrder);

/** Whether a chat may change it now, with or without a person asked. */
export const mayBeSet = (one: DeclaredSetting & { readonly level: SettingLevel }): boolean =>
  !one.held && isSetFromAfar(one.level) && isTold(one);

/** How far a value may be from a step of its setting's, as a share of the step: what sums of fractions leave. */
const STEP_SLACK = 1e-6;
/** The range that a number of it is in, in words: `0 to 100 %, in steps of 5`. */
function rangeOf({ min, max, step, unit }: Extract<SettingShape, { readonly type: "integer" | "number" }>): string {
  return `${String(min)} to ${String(max)}${unit === undefined ? "" : ` ${unit}`}${step === undefined ? "" : `, in steps of ${String(step)}`}`;
}
/** What a setting takes, in words for a model. */
export function takesOfSetting(setting: SettingShape): string {
  switch (setting.type) {
    case "boolean":
      return "true or false";
    case "string":
      return `one of ${setting.values.join(", ")}`;
    default:
      return `${setting.type === "integer" ? "a whole number, " : ""}${rangeOf(setting)}`;
  }
}

/** Whether `value` is one that the setting may have. */
export function takesValue(setting: SettingShape, value: unknown): value is SettingValue {
  switch (setting.type) {
    case "boolean":
      return typeof value === "boolean";
    case "string":
      return typeof value === "string" && setting.values.includes(value);
    default: {
      if (typeof value !== "number" || !Number.isFinite(value) || value < setting.min || value > setting.max) return false;
      if (setting.type === "integer" && !Number.isInteger(value)) return false;
      if (setting.step === undefined || value === setting.max) return true;
      const steps = (value - setting.min) / setting.step;
      return Math.abs(steps - Math.round(steps)) <= STEP_SLACK;
    }
  }
}

/** Whether a device may say that this is in force: of the right kind, though a board may stand outside its own range. */
export const mayBeInForce = (setting: SettingShape, value: SettingValue): boolean =>
  setting.type === "boolean"
    ? typeof value === "boolean"
    : setting.type === "string"
      ? typeof value === "string" && setting.values.includes(value)
      : typeof value === "number" && Number.isFinite(value);

/** The nearest that a setting that is a number may be. */
export function nearestOf(setting: Extract<SettingShape, { readonly type: "integer" | "number" }>, wanted: number): number {
  const { min, max, type } = setting;
  const step = setting.step ?? (type === "integer" ? 1 : undefined);
  const within = Math.min(max, Math.max(min, wanted));
  if (step === undefined) return within;
  // Without the tail that adding fractions leaves.
  return Math.min(max, Number((min + Math.round((within - min) / step) * step).toPrecision(12)));
}

/** A setting's shape as a page draws a control for it. */
export const shapeShown = (setting: SettingShape) => {
  const number = setting.type === "integer" || setting.type === "number" ? setting : undefined;
  return {
    id: setting.id,
    type: setting.type,
    ...definedOnly({
      title: setting.title,
      min: number?.min,
      max: number?.max,
      step: number?.step,
      unit: number?.unit,
      values: setting.type === "string" ? [...setting.values] : undefined,
      default: setting.default,
    }),
    restarts: setting.applies === "restart",
  };
};
