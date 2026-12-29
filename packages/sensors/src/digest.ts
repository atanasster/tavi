import { BATTERY_LOW_PCT, type CameraZone } from "@tavi/contracts";

import type { WorldSnapshot } from "./world-state.js";

/**
 * What the world state says in words a model or a heartbeat can use, built only from numbers and fixed phrases: a
 * source's names and labels are untrusted, so none reaches a prompt from here.
 */

/** The alarms the digest and the signals name, by kind. */
const ALARM_WORDS: Readonly<Record<string, string>> = {
  "safety.smoke": "the smoke alarm",
  "safety.co": "the carbon monoxide alarm",
  "safety.water": "a water leak alarm",
};

/** Where a point went, as the line says it. */
const POINT_WORDS: Readonly<Record<CameraZone, string>> = {
  center: "ahead",
  left: "to the left",
  right: "to the right",
  top: "up",
  bottom: "down",
};

/** The heartbeat's title for each alarm sounding. */
const ALARM_TITLES: Readonly<Record<string, string>> = {
  "safety.smoke": "The smoke alarm is sounding",
  "safety.co": "The carbon monoxide alarm is sounding",
  "safety.water": "A water leak alarm is sounding",
};

/**
 * The longest the digest is, in characters: about 40 tokens of English. Past it the least needed parts are left out,
 * the temperature first and an alarm last.
 */
export const WORLD_DIGEST_MAX_CHARS = 160;

/** How long a door or window is open before the heartbeat hears of it. */
export const OPEN_TOO_LONG_MS = 10 * 60_000;

/**
 * One short line for Home's step note: who is here, whether they face the device or are on a call, an alarm, an
 * open door, the temperature, where someone pointed and what the camera sees. Values are bucketed (whole degrees, "more than one person") so it changes rarely, and
 * it is undefined when no source is live or nothing is known: then the note has no line at all.
 */
export function worldDigest(world: WorldSnapshot): string | undefined {
  if (world.sources.live.length === 0) return undefined;
  /** Each part with how much it is needed: the lowest goes first when the line is too long. */
  const parts: { readonly text: string; readonly need: number }[] = [];
  const push = (need: number, text: string): void => {
    parts.push({ text, need });
  };
  const { presence, attention, ambient } = world;
  if (presence.state === "present")
    push(
      5,
      presence.count !== undefined && presence.count > 1
        ? "More than one person is here."
        : attention.facing === true
          ? "Someone is here, facing the device."
          : "Someone is here.",
    );
  else if (presence.state === "away") push(5, "Nobody is here.");
  else if (presence.state === "unknown" && attention.idle === "away") push(5, "Nobody has used the computer for a while.");
  if (attention.micInUse === true) push(4, "They are on a call.");
  if (attention.busy === true) push(3, "They asked not to be disturbed.");
  const alarms = ambient.alarms.flatMap((kind) => ALARM_WORDS[kind] ?? []);
  if (alarms.length > 0) push(6, `Sounding: ${alarms.join(", ")}.`);
  if (ambient.open.length > 0) push(2, ambient.open.length === 1 ? "A door or window is open." : "Doors or windows are open.");
  const temperature = ambient.readings["temperatureC"];
  if (temperature !== undefined && Number.isFinite(temperature)) push(1, `${String(Math.round(temperature))}°C.`);
  // What the camera sees, by the detector's fixed labels: the first to go when the line is long.
  if (world.visual.pointZone !== undefined) push(1, `Someone pointed ${POINT_WORDS[world.visual.pointZone]}.`);
  const seen = world.visual.objects.map((object) => (object.count > 1 ? `${object.label} (${String(object.count)})` : object.label));
  if (seen.length > 0) push(0, `The camera sees: ${seen.join(", ")}.`);
  const line = (kept: readonly { readonly text: string }[]): string => kept.map((part) => part.text).join(" ");
  let kept = parts;
  while (kept.length > 1 && line(kept).length > WORLD_DIGEST_MAX_CHARS) {
    const least = Math.min(...kept.map((part) => part.need));
    kept = kept.filter((part) => part.need !== least);
  }
  return kept.length === 0 ? undefined : line(kept);
}

/** A heartbeat signal the world state raises: its key, a hash that changes when it does, and a fixed title. */
export interface WorldSignal {
  readonly key: string;
  readonly hash: string;
  readonly title: string;
  readonly data?: Readonly<Record<string, string | number>>;
}

/** A source's name as part of an item key: its own characters where a key allows them, at most 64. */
function keyPart(source: string): string {
  return source.replace(/[^A-Za-z0-9_.:@/-]/gu, "_").slice(0, 64);
}

/** How the keys begin of an alarm of `source`, whenever it began, and which key a door or a window of it has. */
export const alarmKeys = (kind: string, source: string): string => `sensor:alarm:${kind}:${keyPart(source)}:`;
export const openKey = (source: string): string => `sensor:open:${keyPart(source)}`;

/**
 * What the world state has that the heartbeat should hear of, at `nowMs` (the owner's monotonic clock): an alarm
 * sounding, a door or window open for `OPEN_TOO_LONG_MS`, a battery nearly empty. Each is one signal while it lasts. An
 * alarm that begins again is another item, which the last one being told lately does not hold back.
 */
export function worldSignals(world: WorldSnapshot, nowMs: number): readonly WorldSignal[] {
  const signals: WorldSignal[] = [];
  for (const { kind, source, sinceMs } of world.ambient.sounding) {
    const title = ALARM_TITLES[kind];
    const began = String(Math.round(sinceMs));
    if (title !== undefined) signals.push({ key: `${alarmKeys(kind, source)}${began}`, hash: "sounding", title, data: { source } });
  }
  for (const source of world.ambient.open) {
    const since = world.ambient.openSince[source];
    if (since === undefined || nowMs - since < OPEN_TOO_LONG_MS) continue;
    signals.push({
      key: openKey(source),
      hash: String(since),
      title: "A door or window has been open for a while",
      data: { source, minutes: Math.floor((nowMs - since) / 60_000) },
    });
  }
  const { batteryPct, charging, onBattery } = world.device;
  if (batteryPct !== undefined && batteryPct < BATTERY_LOW_PCT && charging !== true && onBattery !== false)
    signals.push({
      key: "sensor:battery",
      hash: "low",
      title: "The device's battery is nearly empty",
      data: { batteryPct: Math.round(batteryPct) },
    });
  return signals;
}
