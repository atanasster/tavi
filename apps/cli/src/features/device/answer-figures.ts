import {
  FIGURES_DAYS_MAX,
  FIGURES_DAYS_MIN,
  FIGURES_PARTS_MAX,
  FIGURES_PARTS_MIN,
  type DeviceFigures,
  DeviceFiguresSchema,
  type LocalDate,
  localDateTime,
} from "@tavi/contracts";

import { cutToLength } from "./display-fit.js";

/**
 * The numbers of an answer that was a table of them, for a screen that draws bars and parts. Code reads the tables out of
 * what the turn's tools returned and says which can be drawn; the model only picks one of them and gives it a title, so no
 * figure and no day on the glass is its own.
 */

/** So many rows by their names, and each column of figures beside them. */
interface FigureTable {
  readonly names: readonly string[];
  readonly columns: readonly { readonly name: string; readonly unit: string | undefined; readonly values: readonly (number | null)[] }[];
}
/** One that can be drawn, under the name that the model picks it by. */
export interface FigureChoice {
  readonly column: string;
  readonly unit: string | undefined;
  readonly draws:
    | Pick<Extract<DeviceFigures, { kind: "bars" }>, "kind" | "days">
    | Pick<Extract<DeviceFigures, { kind: "parts" }>, "kind" | "parts">;
}

/** The most columns that are offered, and how much of what a tool returned is looked through. */
const CHOICES_MAX = 8;
const ROWS_MAX = 60;
const DEPTH_MAX = 6;
const TEXT_MAX = 200_000;

const DAY_MS = 86_400_000;
const dayNumber = ({ year, month, day }: LocalDate): number => Date.UTC(year, month - 1, day) / DAY_MS;

/** As a result that is too long for the model, or was shortened later, says so (`tool-output.ts`, `compaction.ts`). */
const LEFT_OUT = /\[\d+ (?:more )?(?:characters|items) left out/u;

const NUMBER = /^([$€£]?)\s*(-?\d{1,3}(?:,\d{3})+(?:\.\d+)?|-?\d+(?:\.\d+)?|-?\d+,\d{1,2})\s*([^\d\s.,-][^\d]{0,7})?$/u;
/** A cell as a number, with its unit: undefined for what is none, or may be read as two. */
function numberIn(cell: unknown): { readonly value: number; readonly unit: string | undefined } | undefined {
  if (typeof cell === "number") return Number.isFinite(cell) ? { value: cell, unit: undefined } : undefined;
  if (typeof cell !== "string") return undefined;
  const [, before = "", digits = "", after = ""] = NUMBER.exec(cell.trim()) ?? [];
  if (digits === "") return undefined;
  // "1,234" and "1.234" are a thousand and more to one reader, and a little over one to another.
  if (/^-?[1-9]\d{0,2}[.,]\d{3}$/u.test(digits)) return undefined;
  // "$1.2M" beside "$900K": what stands after it may be a scale.
  if (before !== "" && after !== "") return undefined;
  const value = Number(/,\d{1,2}$/u.test(digits) ? digits.replace(",", ".") : digits.replaceAll(",", ""));
  const unit = (before === "" ? after : before).trim();
  return { value, unit: unit === "" ? undefined : unit };
}
const isEmpty = (cell: unknown): boolean =>
  cell === null || cell === undefined || (typeof cell === "string" && /^\s*[-–—]?\s*$/u.test(cell));
const NAMES = /name|title|label|category|име|категория/iu;
const DAY = /^(\d{4}-\d{2}-\d{2})(?:$|[T ])/u;
/** The day that a name is, since 1970: of a moment in the time of another zone, the one that it is at home. */
function dayIn(name: string, zone: string): number | undefined {
  const said = DAY.exec(name)?.[1];
  if (said === undefined) return undefined;
  const day = Date.parse(`${said}T00:00:00Z`) / DAY_MS;
  const moment = /[T ]\d.*(?:Z|[+-]\d{2}:?\d{2})$/iu.test(name) ? Date.parse(name.replace(" ", "T")) : undefined;
  // Midnight of UTC is how a day alone is written.
  if (Number.isNaN(day) || moment === undefined || (/Z$/iu.test(name) && moment % DAY_MS === 0)) return Number.isNaN(day) ? undefined : day;
  return Number.isNaN(moment) ? undefined : dayNumber(localDateTime(new Date(moment), zone));
}

/** Rows of named cells as a table: undefined where no column names each row once, or none is of figures. */
function tableOf(rows: readonly Readonly<Record<string, unknown>>[]): FigureTable | undefined {
  if (rows.length < FIGURES_PARTS_MIN || rows.length > ROWS_MAX) return undefined;
  const keys = Object.keys(rows[0] ?? {});
  const naming = keys.filter((key) => {
    const said = rows.map((row) => row[key]);
    return (
      said.every((cell) => typeof cell === "string" && cell.trim() !== "" && numberIn(cell) === undefined) &&
      new Set(said).size === rows.length
    );
  });
  // By its days first, then by what is called a name, before an id beside it.
  const by = naming.find((key) => rows.every((row) => DAY.test(String(row[key])))) ?? naming.find((key) => NAMES.test(key)) ?? naming[0];
  if (by === undefined) return undefined;
  const columns = keys.flatMap((key) => {
    if (key === by) return [];
    const cells = rows.map((row) => (isEmpty(row[key]) ? null : numberIn(row[key])));
    // One cell that is no figure, and it is no column of them.
    if (cells.some((cell) => cell === undefined)) return [];
    const units = new Set(cells.flatMap((cell) => (cell == null ? [] : [cell.unit])));
    if (units.size !== 1) return [];
    const inName = /\(([^()\d]{1,8})\)\s*$/u.exec(key)?.[1]?.trim();
    return [{ name: key.trim(), unit: [...units][0] ?? inName, values: cells.map((cell) => cell?.value ?? null) }];
  });
  return columns.length === 0 ? undefined : { names: rows.map((row) => String(row[by]).trim()), columns };
}

/** The tables in a text: those of Markdown, and of lines with a tab, a semicolon or a comma between their cells. */
function tablesInText(text: string): readonly FigureTable[] {
  const found: FigureTable[] = [];
  // What is left of a table that was cut would be drawn as if it were the whole.
  if (LEFT_OUT.test(text) || text.length > TEXT_MAX) return found;
  let lines: (readonly string[])[] = [];
  let mark: string | undefined;
  // A row of other cells than the head has: with "Fridge, freezer" in one, nobody can tell which is which.
  let isTorn = false;
  const take = (): void => {
    const [head, ...rows] = lines;
    const isWhole = !isTorn;
    lines = [];
    isTorn = false;
    if (!isWhole || head === undefined || new Set(head).size !== head.length) return;
    const table = tableOf(rows.map((row) => Object.fromEntries(head.map((name, i) => [name, row[i]]))));
    if (table !== undefined) found.push(table);
  };
  // Bold, and the like, of Markdown is no part of a name or a figure.
  const cellOf = (cell: string): string => cell.trim().replaceAll(/^(?:\*+|_+|`+)|(?:\*+|_+|`+)$/gu, "");
  for (const line of text.split(/\r?\n/u)) {
    const between = ["|", "\t", ";", ","].find((one) => line.includes(one));
    // Words with a comma in them stand over a table of another kind.
    if (between !== mark) take();
    mark = between;
    if (between === undefined) continue;
    const cells = (between === "|" ? line.trim().replaceAll(/^\||\|$/gu, "") : line).split(between).map(cellOf);
    if (cells.every((cell) => /^:?-{2,}:?$/u.test(cell))) continue;
    isTorn ||= lines[0] !== undefined && lines[0].length !== cells.length;
    lines.push(cells);
  }
  take();
  return found;
}

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The tables in what a tool returned. */
function tablesIn(output: unknown, name = "", depth = 0): readonly FigureTable[] {
  if (depth > DEPTH_MAX) return [];
  if (typeof output === "string") {
    if (/^\s*[[{]/u.test(output) && output.length <= TEXT_MAX) {
      try {
        return tablesIn(JSON.parse(output), name, depth + 1);
      } catch {
        // Not JSON after all: words that begin with a bracket.
      }
    }
    return tablesInText(output);
  }
  if (Array.isArray(output)) {
    if (output.some((one) => typeof one === "string" && LEFT_OUT.test(one))) return [];
    const rows = output.filter(isRecord);
    const table = rows.length === output.length ? tableOf(rows) : undefined;
    return table === undefined ? output.slice(0, ROWS_MAX).flatMap((one: unknown) => tablesIn(one, name, depth + 1)) : [table];
  }
  if (!isRecord(output) || (output["truncated"] !== undefined && output["truncated"] !== false)) return [];
  const all = Object.entries(output);
  // {"heating": 12.1, "water": 4}: the names are the rows.
  if (all.length >= FIGURES_PARTS_MIN && all.every(([, value]) => typeof value === "number")) {
    const table = tableOf(all.map(([row, value]) => ({ row, [name === "" ? "value" : name]: value })));
    return table === undefined ? [] : [table];
  }
  return all.flatMap(([key, value]) => tablesIn(value, key, depth + 1));
}

/** What a screen draws a figure in: undefined for one that it cannot. */
const tenths = (value: number): number | undefined => {
  const drawn = Math.round(value * 10);
  return drawn < 0 || drawn > 9_999_999 ? undefined : drawn;
};

/** A column by its days, today the last: undefined where they are not days, or some are still to come. */
function daysOf(
  names: readonly string[],
  values: readonly (number | null)[],
  today: LocalDate,
  zone: string,
): readonly (number | null)[] | undefined {
  const last = dayNumber(today);
  const known = new Map<number, number>();
  for (const [i, name] of names.entries()) {
    const day = dayIn(name, zone);
    // Two rows of one day are no table of days.
    if (day === undefined || day > last || known.has(last - day)) return undefined;
    const value = values[i];
    const drawn = value == null ? undefined : tenths(value);
    if (value != null && drawn === undefined) return undefined;
    if (drawn !== undefined && last - day < FIGURES_DAYS_MAX) known.set(last - day, drawn);
  }
  if (known.size < FIGURES_DAYS_MIN) return undefined;
  const back = Math.max(...known.keys()) < 7 ? 7 : FIGURES_DAYS_MAX;
  return Array.from({ length: back }, (_, i) => known.get(back - 1 - i) ?? null);
}

/** How the row of a whole beside its parts is called. */
const TOTAL = /total|общо|обща|всичко|сума|^(?:sum|all|together)$/iu;
/** Whether one of `values` is what the others make together, but for what each was rounded by. */
const isWhole = (value: number, values: readonly number[]): boolean => {
  const others = values.reduce((sum, one) => sum + one, 0) - value;
  return value > 0 && Math.abs(value - others) <= Math.max(values.length, value / 100);
};
/** A name as a screen may show it, on one line. */
const oneLine = (name: string): string => name.replaceAll(/[\s\p{Cc}\p{Cf}]+/gu, " ").trim();

function partsOf(
  names: readonly string[],
  values: readonly (number | null)[],
): readonly { readonly name: string; readonly value: number }[] | undefined {
  const parts: { readonly name: string; readonly value: number }[] = [];
  const drawn = values.map((value) => tenths(value ?? Number.NaN) ?? Number.NaN);
  // A part that is not known would leave the others a whole that they are not.
  if (drawn.some((value) => Number.isNaN(value))) return undefined;
  for (const [i, name] of names.entries()) {
    const value = drawn[i] ?? 0;
    const shown = cutToLength(oneLine(name), 24);
    if (DAY.test(name) || shown === "") return undefined;
    const isAll = isWhole(value, drawn);
    if (TOTAL.test(name) && isAll) continue;
    // A total that the others do not make, and one of three or more that is as much as the others: nobody can tell what is a part.
    if (TOTAL.test(name) || (isAll && drawn.length > 2)) return undefined;
    parts.push({ name: shown, value });
  }
  return parts.length < FIGURES_PARTS_MIN || parts.length > FIGURES_PARTS_MAX || new Set(parts.map(({ name }) => name)).size < parts.length
    ? undefined
    : parts;
}

/** What of the tables that `outputs` have can be drawn, on `today` in the time zone that days are of. */
export function figureChoices(outputs: readonly unknown[], today: LocalDate, zone: string): readonly FigureChoice[] {
  const choices: FigureChoice[] = [];
  const names = new Set<string>();
  for (const { names: rows, columns } of outputs.flatMap((output) => tablesIn(output)))
    for (const { name, unit, values } of columns) {
      const days = daysOf(rows, values, today, zone);
      const parts = days === undefined ? partsOf(rows, values) : undefined;
      const draws =
        days !== undefined
          ? { kind: "bars" as const, days: [...days] }
          : parts !== undefined
            ? { kind: "parts" as const, parts: [...parts] }
            : undefined;
      if (draws === undefined || !DeviceFiguresSchema.safeParse({ ...draws, title: "?" }).success) continue;
      let column = cutToLength(oneLine(name), 40);
      if (column === "") continue;
      for (let n = 2; names.has(column); n += 1) column = `${cutToLength(oneLine(name), 40)} ${String(n)}`;
      names.add(column);
      choices.push({ column, unit, draws });
      if (choices.length === CHOICES_MAX) return choices;
    }
  return choices;
}

/** The column that the model picked, under the title it gave: its own name where that says nothing. */
export function figuresOf(choice: FigureChoice, title: string | undefined, unit: string | undefined): DeviceFigures | undefined {
  const own = oneLine(choice.column.replace(/\([^()]*\)\s*$/u, "").replaceAll("_", " "));
  const said = choice.unit ?? unit;
  const read = DeviceFiguresSchema.safeParse({
    ...choice.draws,
    title: cutToLength(title ?? (own === "" ? choice.column : own), 24),
    ...(said === undefined || said.length > 8 ? {} : { unit: said }),
  });
  return read.success ? read.data : undefined;
}
