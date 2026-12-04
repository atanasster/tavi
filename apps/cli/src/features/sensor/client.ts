import { errorMessage } from "@tavi/contracts/util";
import type { LearnedShift } from "@tavi/sensors";

import { EXIT } from "../../cli/exit.js";
import { attachToOwner } from "../../cli/owner.js";
import type { CliIo } from "../../cli/io.js";
import type { ResolvedDataDirectory } from "../../cli/store.js";
import { deviceDirectoryOf } from "../device/folder.js";
import { readLearned, writeLearned, type LearnedFile } from "../device/learned.js";
import type { SensorCliOptions, SensorPick, SensorReportKind } from "./parse.js";

/** One statement of what was learned, as `review` lists it. */
export interface SensorStatement {
  readonly number: number;
  readonly key: string;
  readonly statement: string;
  readonly accepted: boolean;
  readonly samples: number;
  readonly acceptRate: number;
}

/** `tavi sensor review|report`. */
export async function sensorCliCommand(
  options: ResolvedDataDirectory<SensorCliOptions>,
  io: CliIo,
  now: () => Date = () => new Date(),
): Promise<number> {
  return options.action === "report" ? await reportCommand(options, io, now) : await reviewCommand(options, io, now);
}

/** What each reported kind's `on` is called in its data. */
const REPORT_FIELDS: Readonly<Record<SensorReportKind, string>> = { "os.focus": "on", "os.mic": "inUse", "os.meeting": "on" };

/** `tavi sensor report <kind> <on|off>`: told to the running owner as the person's own report. */
async function reportCommand(options: ResolvedDataDirectory<SensorCliOptions>, io: CliIo, now: () => Date): Promise<number> {
  const { kind, on } = options;
  if (kind === undefined || on === undefined) return EXIT.usage;
  const payload = { action: "report", kind, data: { [REPORT_FIELDS[kind]]: on }, eventId: `report-${String(now().getTime())}` };
  let ignored = false;
  const answered = await attachToOwner(options.dataDirectory, "device", payload, io, undefined, undefined, (result) => {
    ignored = (result as { kind?: string }).kind === "ignored";
    if (options.format === "json") io.stdout(`${JSON.stringify(result, null, 2)}\n`);
    else io.stdout(ignored ? `Not noted: ${String((result as { reason?: string }).reason)}\n` : `Noted: ${kind} ${on ? "on" : "off"}\n`);
  });
  // A Shortcut or script can tell a report the owner did not take.
  if (answered !== undefined) return answered === EXIT.ok && ignored ? EXIT.taskFailed : answered;
  io.stderr("sensor report: no owner is running; start it with tavi serve\n");
  return EXIT.unavailable;
}

/** `tavi sensor review`: the device folder's learned shifts as statements, after accepting or resetting one. */
async function reviewCommand(
  options: ResolvedDataDirectory<SensorCliOptions>,
  io: CliIo,
  now: () => Date = () => new Date(),
): Promise<number> {
  const directory = deviceDirectoryOf(options);
  const { shiftKey, shiftStatement } = await import("@tavi/sensors");
  let file: LearnedFile;
  try {
    file = await readLearned(directory);
  } catch (error) {
    io.stderr(`sensor review: ${errorMessage(error)}\n`);
    return EXIT.unavailable;
  }
  const pick = options.accept ?? options.reset;
  if (pick !== undefined) {
    const chosen = picked(file.shifts, pick);
    if (chosen === undefined) {
      io.stderr(
        `sensor review: there is no statement ${String(pick)}; there ${file.shifts.length === 1 ? "is 1" : `are ${String(file.shifts.length)}`}\n`,
      );
      return EXIT.usage;
    }
    const keys = new Set(chosen.map(shiftKey));
    // Nothing learned yet: `all` names nothing, and nothing is written.
    if (keys.size === 0) return review(file, options, io, shiftKey, shiftStatement);
    file =
      options.accept !== undefined
        ? { ...file, accepted: [...new Set([...file.accepted, ...keys])] }
        : {
            ...file,
            shifts: file.shifts.filter((shift) => !keys.has(shiftKey(shift))),
            accepted: file.accepted.filter((key) => !keys.has(key)),
            resets: { ...file.resets, ...Object.fromEntries([...keys].map((key) => [key, now().toISOString()])) },
          };
    await writeLearned(directory, file);
  }
  return review(file, options, io, shiftKey, shiftStatement);
}

/** Prints `file`'s statements, numbered. */
function review(
  file: LearnedFile,
  options: SensorCliOptions,
  io: CliIo,
  shiftKey: (shift: LearnedShift) => string,
  shiftStatement: (shift: LearnedShift) => string,
): number {
  const accepted = new Set(file.accepted);
  const statements: SensorStatement[] = file.shifts.map((shift, index) => ({
    number: index + 1,
    key: shiftKey(shift),
    statement: shiftStatement(shift),
    accepted: accepted.has(shiftKey(shift)),
    samples: shift.samples,
    acceptRate: shift.acceptRate,
  }));
  if (options.format === "json") {
    io.stdout(`${JSON.stringify({ statements, ...(file.learnedAt === undefined ? {} : { learnedAt: file.learnedAt }) }, null, 2)}\n`);
    return EXIT.ok;
  }
  if (statements.length === 0) {
    io.stdout("Nothing learned yet. With tavi config set sensor.learn on, the device learns from the times you let it speak or stop it.\n");
    return EXIT.ok;
  }
  const lines = statements.map(
    (one) =>
      `${String(one.number)}. ${one.statement} (from ${String(one.samples)} times, ${String(Math.round(one.acceptRate * 100))}% let stand)${one.accepted ? ", accepted" : ""}`,
  );
  io.stdout(`${lines.join("\n")}\nAccept one with --accept <n>, or forget it with --reset <n>.\n`);
  return EXIT.ok;
}

/** The shifts `pick` names; undefined when there is no such number. */
function picked(shifts: readonly LearnedShift[], pick: SensorPick): readonly LearnedShift[] | undefined {
  if (pick === "all") return shifts;
  const shift = shifts[pick - 1];
  return shift === undefined ? undefined : [shift];
}
