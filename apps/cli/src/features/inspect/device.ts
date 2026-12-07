import { inspectText, type InspectEvent, type InspectPort, type SensorSourceCounts } from "@tavi/contracts";

import type { QosState } from "../device/qos.js";

type DeviceLine = Extract<InspectEvent, { kind: "sensor.decision" }>["line"];
type Scalar = DeviceLine[string];

/** The most keys a device line keeps on the feed, and the longest key. */
const LINE_KEYS = 64;
const KEY_CHARS = 64;

/**
 * A device log's line as the inspector feed carries it: nested objects flattened to dotted keys (`features.p`), text
 * scrubbed and cut (`inspectText`), numbers that are not finite dropped, and at most 64 keys, the first ones kept.
 */
export function deviceLine(line: object): DeviceLine {
  const flat: Record<string, Scalar> = {};
  let keys = 0;
  const visit = (value: unknown, key: string): void => {
    if (keys >= LINE_KEYS || value === undefined) return;
    if (typeof value === "object" && value !== null) {
      for (const [inner, nested] of Object.entries(value)) visit(nested, key === "" ? inner : `${key}.${inner}`);
      return;
    }
    let kept: Scalar | undefined;
    if (typeof value === "string") kept = inspectText(value);
    else if (value === null || typeof value === "boolean") kept = value;
    else if (typeof value === "number" && Number.isFinite(value)) kept = value;
    if (kept === undefined || key === "") return;
    flat[key.slice(0, KEY_CHARS)] = kept;
    keys += 1;
  };
  visit(line, "");
  return flat;
}

/** Tells the feed a line the device's `decisions.jsonl` or `stages.jsonl` got, while someone watches that kind. */
export function inspectDeviceLine(port: InspectPort, kind: "sensor.decision" | "stage.timing", line: object): void {
  if (port.active(kind)) port.emit({ kind, line: deviceLine(line) });
}

/** The sensors as `tavi device status` counts them: each source's counts and the switches. */
export interface DeviceSensorCounts {
  readonly sources: readonly SensorSourceCounts[];
  readonly muted: boolean;
  readonly paused: boolean;
  /** Speech not acted on for where it came from (`voice.ignoreDirections`), since the owner started. */
  readonly ignoredSpeech?: number;
}

/**
 * The board's load as the feed tells it (`device.state`), with the sensors' totals over every source and the switches:
 * never a source's name or anything it sent.
 */
export function deviceStateEvent(qos: QosState, sensors: DeviceSensorCounts | undefined): Extract<InspectEvent, { kind: "device.state" }> {
  const total = (key: "received" | "started" | "debounced" | "rateLimited" | "quiet" | "notWanted" | "flooded" | "unknown") =>
    sensors?.sources.reduce((sum, counts) => sum + counts[key], 0) ?? 0;
  return {
    kind: "device.state",
    qos: { level: qos.level, reasons: [...qos.reasons] },
    ...(sensors === undefined
      ? {}
      : {
          world: {
            sources: sensors.sources.length,
            received: total("received"),
            started: total("started"),
            heldBack: total("debounced") + total("rateLimited") + total("quiet") + total("notWanted") + total("flooded"),
            unknown: total("unknown"),
            muted: sensors.muted,
            paused: sensors.paused,
            ...(sensors.ignoredSpeech === undefined || sensors.ignoredSpeech === 0 ? {} : { ignoredSpeech: sensors.ignoredSpeech }),
          },
        }),
  };
}

/** Tells the feed the board's load changed (`deviceStateEvent`), while someone watches. */
export function inspectDeviceState(port: InspectPort, qos: QosState, sensors: DeviceSensorCounts | undefined): void {
  if (port.active("device.state")) port.emit(deviceStateEvent(qos, sensors));
}
