import { z } from "zod";

import type { DeviceManifest } from "./device-manifest.js";
import type { HomeAlarmKind, HomeSensorKind } from "./home-sensors.js";

/**
 * What a device's sensor watches when it says a state and no number: something that is open, that sounds or that is
 * there. A manifest names each such sensor once among its `events`, by its id and one of these kinds, and the device
 * says how it is now (`EventMessageSchema` with `DeviceStateDataSchema`): whenever it was let in, at once when that
 * changes, and again every so often (`DEVICE_STATE_AGAIN_MS`, `DEVICE_ALARM_AGAIN_MS`). A sensor that the device cannot
 * read is not said at all: `on: false` is only ever what a sensor measured.
 */
export const DEVICE_STATE_KINDS = ["contact.door", "contact.window", "safety.water", "safety.smoke", "safety.co", "presence.room"] as const;
export type DeviceStateKind = (typeof DEVICE_STATE_KINDS)[number];
export const isDeviceStateKind = (kind: string): kind is DeviceStateKind => (DEVICE_STATE_KINDS as readonly string[]).includes(kind);

/** What each is among a home's sensors. */
const HOME_KIND = {
  "contact.door": "door",
  "contact.window": "window",
  "safety.water": "water",
  "safety.smoke": "smoke",
  "safety.co": "co",
  "presence.room": "presence",
} as const satisfies Record<DeviceStateKind, HomeSensorKind>;
export type HomeStateKind = (typeof HOME_KIND)[DeviceStateKind];
/** What a sensor that says a state may be in a home. */
export const HOME_STATE_KINDS: readonly HomeStateKind[] = Object.values(HOME_KIND);
export const homeKindOfState = (kind: DeviceStateKind): HomeStateKind => HOME_KIND[kind];
/** Which alarm a sensor of that kind raises; undefined for one that raises none. */
export function alarmOfState(kind: DeviceStateKind): HomeAlarmKind | undefined {
  const is = homeKindOfState(kind);
  return is === "water" || is === "smoke" || is === "co" ? is : undefined;
}

/** What such a sensor says: that it is open, sounds or has somebody there, or that it is not so. */
export const DeviceStateDataSchema = z.strictObject({ on: z.boolean() });

/** How often a device says again how a sensor is, and how often one whose alarm sounds. */
export const DEVICE_STATE_AGAIN_MS = 10 * 60_000;
export const DEVICE_ALARM_AGAIN_MS = 60_000;

/** After so long with no word of it, a sensor of a device that can always be reached is not heard. */
const SILENT_MS = 30 * 60_000;
/** So long after its device went away, that is so for a sensor of one that does not say how often it wakes. */
const AWAY_MS = 2 * 60_000;
/** A device that sleeps may miss one wake: its sensors are not heard after two, and so much more. One that stays awake for a while says it again no sooner than any. */
const MISSED_WAKES = 2;
const WAKE_GRACE_MS = 5 * 60_000;
/** However seldom it wakes, a sensor that said nothing for so long is not heard. */
const SILENT_AT_MOST_MS = 6 * 60 * 60_000;

/** When a device's sensor is not heard any more. */
export interface StateSilence {
  /** So long after its own last word. */
  readonly silentMs: number;
  /** So long after its device went away; absent for a device that sleeps between two words, whose going away says nothing. */
  readonly awayMs?: number;
}
/** What of a manifest says whether its device sleeps, and how often it wakes, or comes and goes. */
export interface DeviceReach {
  readonly mode: "always" | "sleeps" | "comes";
  readonly wakes?: { readonly everyS: number } | undefined;
}
export function stateSilence(reach: DeviceReach | undefined): StateSilence {
  if (reach?.mode !== "sleeps" || reach.wakes === undefined) return { silentMs: SILENT_MS, awayMs: AWAY_MS };
  return {
    silentMs: Math.min(Math.max(MISSED_WAKES * reach.wakes.everyS * 1_000, DEVICE_STATE_AGAIN_MS) + WAKE_GRACE_MS, SILENT_AT_MOST_MS),
  };
}

/** A sensor of a device's own that says a state. */
export interface DeviceStateSensor {
  readonly id: string;
  readonly kind: DeviceStateKind;
  readonly reach: DeviceReach | undefined;
}
/** Those a manifest declares, its parts' included; a part that says nothing of how it is reached is reached as the device is. */
export const stateSensorsOf = (manifest: DeviceManifest): readonly DeviceStateSensor[] =>
  [manifest, ...(manifest.parts ?? [])].flatMap(({ capabilities, events = [] }) =>
    events.flatMap(({ id, kind }) =>
      isDeviceStateKind(kind) ? [{ id, kind, reach: capabilities?.reach ?? manifest.capabilities?.reach }] : [],
    ),
  );

/** What a device says of who came and who left, where it says that and no state: a board's radar, for one. */
const ARRIVALS = ["presence.entered", "presence.left"] as const;

/** A sensor of a device's own that a home may give a place: a door, an alarm or somebody's presence. */
export interface DeviceHomeSensor {
  readonly id: string;
  readonly is: HomeStateKind;
  /** When it is not heard any more; absent for one that only says who came and who left: a home system's sensor is silent as long. */
  readonly silence?: StateSilence;
}
/** Those of `manifest`, by their ids. What it says of who comes and goes is one sensor, however many events that takes. */
export function homeStatesOf(manifest: DeviceManifest): readonly DeviceHomeSensor[] {
  const events = [manifest, ...(manifest.parts ?? [])].flatMap(({ events: its = [] }) => its);
  const arrivals = ARRIVALS.flatMap((kind) => events.filter((event) => event.kind === kind))[0];
  return [
    ...stateSensorsOf(manifest).map(({ id, kind, reach }) => ({ id, is: homeKindOfState(kind), silence: stateSilence(reach) })),
    ...(arrivals === undefined ? [] : [{ id: arrivals.id, is: "presence" as const }]),
  ];
}
