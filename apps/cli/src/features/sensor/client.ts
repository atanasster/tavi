import { readFile } from "node:fs/promises";

import { definedOnly, errorMessage } from "@tavi/contracts/util";
import type { LearnedShift } from "@tavi/sensors";

import { EXIT } from "../../cli/exit.js";
import { attachToOwner } from "../../cli/owner.js";
import type { CliIo } from "../../cli/io.js";
import type { ResolvedDataDirectory } from "../../cli/store.js";
import { readAllDeviceDecisions } from "../device/decisions.js";
import { deviceNow } from "../device/device-time.js";
import { deviceStateDirectoryOf } from "../device/state.js";
import { parseAdoptedShifts, readLearned, relearn, writeLearned, type LearnedFile, type RelearnResult } from "../device/learned.js";
import { homeCommand } from "./home.js";
import type { SensorCliOptions, SensorPick, SensorReportKind } from "./parse.js";

/** One statement of what was learned, as `review` lists it. */
interface SensorStatement {
  readonly number: number;
  readonly key: string;
  readonly statement: string;
  readonly accepted: boolean;
  readonly samples: number;
  readonly acceptRate: number;
}

/**
 * `tavi sensor review|report|place|unplace|room|home`. The time is the device's: real, unless an owner started with `--simulate` stepped
 * its clock, when a reset is stamped in that stepped time, as the decisions it hides were.
 */
export async function sensorCliCommand(
  options: ResolvedDataDirectory<SensorCliOptions>,
  io: CliIo,
  now: () => Date = () => deviceNow(deviceStateDirectoryOf(options)),
): Promise<number> {
  switch (options.action) {
    case "report":
      return await reportCommand(options, io, now);
    case "review":
      return await reviewCommand(options, io, now);
    default:
      return await homeCommand(options, io);
  }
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

/** `tavi sensor review`: the learned shifts in the owner's state folder as statements, after accepting or resetting one. */
async function reviewCommand(
  options: ResolvedDataDirectory<SensorCliOptions>,
  io: CliIo,
  now: () => Date = () => new Date(),
): Promise<number> {
  const directory = deviceStateDirectoryOf(options);
  if (options.relearn === true) return await relearnCommand(directory, options, io, now);
  const { shiftKey, shiftStatement } = await import("@tavi/sensors");
  let file: LearnedFile;
  try {
    file = await readLearned(directory, (reason) => io.stderr(`sensor review: ${reason}; read as nothing learned\n`));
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
    // `all` also forgets the answers of groups nothing was learned of yet: the person said things changed, and an
    // answer from before would otherwise teach the old lesson again.
    if (options.reset === "all") {
      const { periodOf, samplesOf } = await import("@tavi/sensors");
      for (const { decision } of samplesOf(await readAllDeviceDecisions(directory)))
        keys.add(shiftKey({ kind: decision.kind, period: periodOf(Number(decision.local.slice(0, 2))) }));
    }
    // Nothing to forget: nothing is written.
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

/**
 * `tavi sensor review --relearn [--dry-run] [--adopt <file>]`: learns again from the folder's log in this command, as
 * the owner does at most hourly, and prints the gate's two scores and whether the candidate was adopted. Needs no
 * owner: it reads and writes the folder's own files.
 */
async function relearnCommand(
  directory: string,
  options: ResolvedDataDirectory<SensorCliOptions>,
  io: CliIo,
  now: () => Date,
): Promise<number> {
  let adopt: LearnedShift[] | undefined;
  if (options.adopt !== undefined) {
    try {
      adopt = await parseAdoptedShifts(await readFile(options.adopt, "utf8"));
    } catch (error) {
      io.stderr(`sensor review: ${options.adopt} was not adopted: ${errorMessage(error)}\n`);
      return EXIT.usage;
    }
  }
  let result: RelearnResult;
  try {
    // Read twice (before learning, and again before adopting): said once.
    const told = new Set<string>();
    const onUnparsable = (reason: string): void => {
      if (told.has(reason)) return;
      told.add(reason);
      io.stderr(`sensor review: ${reason}; read as nothing learned\n`);
    };
    result = await relearn(directory, now(), definedOnly({ dryRun: options.dryRun, adopt, onUnparsable }));
  } catch (error) {
    io.stderr(`sensor review: ${errorMessage(error)}\n`);
    return EXIT.unavailable;
  }
  const { promoted, promotes, current, candidate } = result;
  if (options.format === "json") {
    io.stdout(`${JSON.stringify({ promoted, promotes, current, candidate, shifts: result.shifts, changes: result.changes }, null, 2)}\n`);
    return EXIT.ok;
  }
  const score = (replay: typeof current) =>
    `${String(replay.falseInterrupts)} false interrupts, ${String(replay.missedWanted)} missed, ${String(replay.guardrailViolations)} guardrails broken, of ${String(replay.samples)}`;
  io.stdout(
    `In use: ${score(current)}\nCandidate: ${score(candidate)}\n${
      promoted
        ? "Adopted."
        : promotes
          ? "It scores better; not adopted (--dry-run, or a review changed the file meanwhile)."
          : "Kept the lessons in use: the candidate scores no better."
    }\n`,
  );
  return EXIT.ok;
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
    // True whether learning is on or not: it read as advice to turn on what was already on (SER8 DEV-18).
    io.stdout(
      "Nothing learned yet. While sensor.learn is on (tavi config get sensor.learn says if it is), the device learns from the times you let it speak or stop it.\n",
    );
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
