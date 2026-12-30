import type { DeviceCan, DeviceFacts } from "@tavi/contracts";

/** What a device is and can do (`hardware` `facts`), as `tavi device show` prints it: how it is now is printed by its boards. */

const HEARS = { push: "at a press", wake: "at its wake word", open: "always" } as const;
const counted = (count: number, one: string): string => `${String(count)} ${one}${count === 1 ? "" : "s"}`;

/** A reading with all that is said of it: `air (temperatureC, Cel, -40 to 85, every 60 s at the latest)`. */
function measureText({ id, quantity, title, unit, min, max, everyS }: NonNullable<DeviceCan["measures"]>[number]): string {
  const range =
    min !== undefined && max !== undefined
      ? [`${String(min)} to ${String(max)}`]
      : [...(min === undefined ? [] : [`from ${String(min)}`]), ...(max === undefined ? [] : [`up to ${String(max)}`])];
  const about = [title ?? quantity, unit, ...range, ...(everyS === undefined ? [] : [`every ${String(everyS)} s at the latest`])];
  return `${id} (${about.join(", ")})`;
}

/** What it can do, a line for each. */
function canLines(can: DeviceCan): readonly string[] {
  const said = (name: string, of: readonly string[] | undefined): string[] => (of === undefined ? [] : [`${name}: ${of.join(", ")}`]);
  return [
    ...said(
      "hears",
      can.hears?.map(({ mics, trigger }) => `${counted(mics, "microphone")}, ${HEARS[trigger]}`),
    ),
    ...(can.speaks === undefined ? [] : ["speaks"]),
    ...said(
      "shows",
      can.shows?.map(
        ({ width, height, shape, touch }) =>
          `${String(width)} by ${String(height)} pixels${shape === "round" ? ", round" : ""}${touch ? ", touch" : ""}`,
      ),
    ),
    ...(can.sees === undefined ? [] : [`sees: ${counted(can.sees, "camera")}`]),
    ...said("moves", can.moves),
    ...said("buttons", can.buttons),
    ...(can.lights === undefined ? [] : ["lights"]),
    ...said("measures", can.measures?.map(measureText)),
    ...said("notices", can.notices),
    ...said(
      "watches",
      can.watches?.map(({ id, kind }) => `${id} (${kind})`),
    ),
    ...said(
      "tools",
      can.tools?.map(({ name }) => name),
    ),
    ...said("power", can.power),
    ...(can.sleeps === undefined ? [] : [`sleeps${can.sleeps.everyS === undefined ? "" : `, wakes every ${String(can.sleeps.everyS)} s`}`]),
    ...(can.comes === undefined ? [] : ["comes and goes: that it is away is no fault"]),
  ];
}

/** What each board is, its firmware first, and what waits for a person. */
function hardwareLines({ boards, waits = [] }: DeviceFacts): readonly string[] {
  const of = (board: string | null): string => (board === null ? "" : `${board}: `);
  return [
    ...boards.flatMap(({ board, made }) => {
      if (made === undefined) return [];
      const { firmware, model, maker, board: design, support } = made;
      const about = [
        `firmware ${firmware ?? "not said"}`,
        ...(model === undefined ? [] : [`model ${model}`]),
        ...(maker === undefined ? [] : [`by ${maker}`]),
        ...(design === undefined ? [] : [`on ${design}`]),
        ...(support === undefined ? [] : [`updated until ${support.until}`]),
      ];
      return [`${of(board)}${about.join(", ")}`];
    }),
    ...waits.map(
      ({ board, firmware }) => `${of(board)}${firmware === undefined ? "a new description" : `firmware ${firmware}`} waits for you`,
    ),
  ];
}

export const factsLines = (facts: DeviceFacts): readonly string[] => [...hardwareLines(facts), ...canLines(facts.can)];
