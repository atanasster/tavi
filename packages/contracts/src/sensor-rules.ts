import { z } from "zod";

import { SENSOR_DEBOUNCE_MS, SENSOR_TURNS_PER_HOUR } from "./device-ipc.js";
import { localDateTime, SCHEDULE_TIME_PATTERN } from "./schedule-time.js";
import { SENSOR_KINDS, isSafetyKind, isSensorKind } from "./sensor-kinds.js";

/**
 * The hard rules a sensor's observation meets before anything decides whether it is worth acting on: quiet hours,
 * and how soon and how often one kind may start something. Rules only refuse; nothing a model learns passes them.
 */

/** A daily span of quiet, in the workspace's zone: `start` inclusive, `end` exclusive; one that crosses midnight is `22:00`–`08:00`. */
export interface SensorQuietHours {
  readonly start: string;
  readonly end: string;
}

/** Quiet hours with no heartbeat to take them from: ten at night to eight in the morning. */
export const DEFAULT_SENSOR_QUIET_HOURS: SensorQuietHours = { start: "22:00", end: "08:00" };

const HHMM = z.string().regex(SCHEDULE_TIME_PATTERN, "expected a 24-hour HH:MM time");

/** `sensor.quietHours` as stored: a span, or `off` (no quiet hours at all). */
export const SensorQuietHoursSchema = z.union([
  z.literal("off"),
  z.strictObject({ start: HHMM, end: HHMM }).refine((hours) => hours.start !== hours.end, "quiet hours start and end must differ"),
]);
export type SensorQuietHoursSetting = z.infer<typeof SensorQuietHoursSchema>;

/** `sensor.quietHours` as typed: `22:00-08:00` or `off`; undefined when it is neither. */
export function parseSensorQuietHours(value: string): SensorQuietHoursSetting | undefined {
  const trimmed = value.trim().toLowerCase();
  if (trimmed === "off") return "off";
  const match = /^(\d{2}:\d{2})\s*[-–]\s*(\d{2}:\d{2})$/.exec(trimmed);
  if (match === null) return undefined;
  const parsed = SensorQuietHoursSchema.safeParse({ start: match[1], end: match[2] });
  return parsed.success ? parsed.data : undefined;
}

/** `sensor.quietHours` as `tavi config get` prints it. */
export const formatSensorQuietHours = (hours: SensorQuietHoursSetting): string => (hours === "off" ? "off" : `${hours.start}-${hours.end}`);

/**
 * The quiet hours in force: the setting when there is one (`off`: none); else, with a heartbeat turned on, the
 * hours outside its active hours; else `DEFAULT_SENSOR_QUIET_HOURS`.
 */
export function sensorQuietHoursOf(
  setting: SensorQuietHoursSetting | undefined,
  heartbeatActiveHours: SensorQuietHours | undefined,
): SensorQuietHours | undefined {
  if (setting === "off") return undefined;
  if (setting !== undefined) return setting;
  if (heartbeatActiveHours !== undefined) return { start: heartbeatActiveHours.end, end: heartbeatActiveHours.start };
  return DEFAULT_SENSOR_QUIET_HOURS;
}

const minutesOf = (hhmm: string): number => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

/**
 * Whether `at` is within `hours` on the wall clock of `timeZone`: a span that crosses midnight is quiet before its
 * end and from its start. Read on the wall clock, a daylight-saving change inside the span moves nothing: 23:30 is
 * quiet whatever the offset.
 */
export function inSensorQuietHours(hours: SensorQuietHours | undefined, at: Date, timeZone: string): boolean {
  if (hours === undefined) return false;
  const local = localDateTime(at, timeZone);
  const now = local.hour * 60 + local.minute;
  const start = minutesOf(hours.start);
  const end = minutesOf(hours.end);
  return start < end ? now >= start && now < end : now >= start || now < end;
}

/** Whether quiet hours hold `kind` back: every kind but the safety kinds (`safety.*`), which pass by rule. */
export const quietHoursApplyTo = (kind: string): boolean => !isSafetyKind(kind);

/** The most milliseconds a kind's debounce may be: a day. */
export const MAX_SENSOR_DEBOUNCE_MS = 86_400_000;
/** The most turns a kind may start in an hour. */
export const MAX_SENSOR_TURNS_PER_HOUR = 60;

/**
 * Whether a kind's turns may be limited by setting: not an alarm (`safety.*`, whose own cap is not the person's to
 * lift or tighten to silence), and not the device's own reports (the mute switch), which start no turn.
 */
const limitedKind = (kind: string): boolean => isSensorKind(kind) && !["safety", "device"].includes(SENSOR_KINDS[kind].class);

/** A per-kind number, as `sensor.debounceMs` and `sensor.turnsPerHour` store it: `{ "presence.entered": 120000 }`. */
const perKind = (max: number, min: number) =>
  z
    .record(
      z.string().refine(limitedKind, "expected a sensor kind that starts turns (not an alarm or the device's own)"),
      z.number().int().min(min).max(max),
    )
    .refine((limits) => Object.keys(limits).length <= 32, "at most 32 kinds");
export const SensorDebounceSchema = perKind(MAX_SENSOR_DEBOUNCE_MS, 0);
export const SensorTurnsPerHourSchema = perKind(MAX_SENSOR_TURNS_PER_HOUR, 0);

/**
 * A per-kind list as typed, `presence.entered=120000,gesture.wave=30000`, checked against `schema`; `none` clears
 * it. Undefined when an entry is not `<kind>=<whole number>`, or the schema refuses it.
 */
export function parseSensorKindNumbers(value: string, schema: typeof SensorDebounceSchema): Readonly<Record<string, number>> | undefined {
  const trimmed = value.trim();
  if (trimmed === "none" || trimmed === "") return {};
  const entries: [string, number][] = [];
  for (const part of trimmed.split(",")) {
    const match = /^\s*([a-z][a-z0-9.]*)\s*=\s*(\d{1,9})\s*$/.exec(part);
    if (match === null) return undefined;
    entries.push([match[1] as string, Number(match[2])]);
  }
  const parsed = schema.safeParse(Object.fromEntries(entries));
  return parsed.success ? parsed.data : undefined;
}

/** A per-kind list as `tavi config get` prints it. */
export const formatSensorKindNumbers = (limits: Readonly<Record<string, number>>): string =>
  Object.entries(limits)
    .map(([kind, value]) => `${kind}=${String(value)}`)
    .join(",") || "none";

/** How soon after the last and how many an hour a kind may start something: its setting, else the defaults. */
export interface SensorLimits {
  readonly debounceMs: number;
  readonly turnsPerHour: number;
}

export function sensorLimitsOf(
  kind: string,
  debounce: Readonly<Record<string, number>> | undefined,
  turnsPerHour: Readonly<Record<string, number>> | undefined,
): SensorLimits {
  return {
    debounceMs: debounce?.[kind] ?? SENSOR_DEBOUNCE_MS,
    turnsPerHour: turnsPerHour?.[kind] ?? SENSOR_TURNS_PER_HOUR,
  };
}

/**
 * `sensor.decide`: whether the decision model (`@tavi/sensors`' `decideSensor`) chooses what a sensor's observation
 * does: `off` (the hard rules alone), `shadow` (the model decides and its decision is logged, but the device acts as
 * with `off`), or `on`.
 */
export const SENSOR_DECIDE_MODES = ["off", "shadow", "on"] as const;
export type SensorDecideMode = (typeof SENSOR_DECIDE_MODES)[number];
export const SensorDecideSchema = z.enum(SENSOR_DECIDE_MODES);
/** The model decides and logs, but acts on nothing, until replayed real use shows it is right. */
export const DEFAULT_SENSOR_DECIDE: SensorDecideMode = "shadow";

/**
 * `sensor.learn`: whether the decision model's prior is moved by what the person's answers taught it (a turn or an
 * effect they let stand or dismissed), per kind and part of the day, within bounds. `tavi sensor review` shows it.
 */
export const SENSOR_LEARN_MODES = ["off", "on"] as const;
export type SensorLearnMode = (typeof SENSOR_LEARN_MODES)[number];
export const SensorLearnSchema = z.enum(SENSOR_LEARN_MODES);
export const DEFAULT_SENSOR_LEARN: SensorLearnMode = "off";

/**
 * `sensor.os`: which of this computer's probes are read (`@tavi/sensors`' OS probes): how long since the last input,
 * whether another program uses the microphone, power and heat, and Do Not Disturb. Each is off until named here, and
 * none runs on a device's owner (`--profile device`).
 */
export const SENSOR_OS_PROBES = ["idle", "mic", "power", "focus"] as const;
export type SensorOsProbe = (typeof SENSOR_OS_PROBES)[number];
export const SensorOsSchema = z.array(z.enum(SENSOR_OS_PROBES)).max(SENSOR_OS_PROBES.length);

/** How much one source may send: `SENSOR_FLOOD_PER_SECOND` sustained, bursts of `SENSOR_FLOOD_BURST`. More is dropped (`flooded`). */
export const SENSOR_FLOOD_PER_SECOND = 20;
export const SENSOR_FLOOD_BURST = 50;
