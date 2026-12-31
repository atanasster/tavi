import {
  HOME_HISTORY_DAYS,
  HOME_HISTORY_HOUR_S,
  HOME_HISTORY_STEP_S,
  HOME_HISTORY_YEAR_DAYS,
  joinedStretch,
  type HomeHistoryBatch,
  type HomeHistoryKeep,
  type HomeHistoryKept,
  type HomeHistoryKind,
  type HomeHistoryKnown,
  type HomeHistoryMove,
  type HomeHistoryOf,
  type HomeHistoryStep,
  type HomeHistoryStretch,
} from "@tavi/contracts";

import { noteErasure } from "../erasure.js";
import type { HomeHistoryRepositoryPort } from "../internal-contracts.js";
import type { Database } from "../sqlite-loader.js";

interface SeriesRow {
  readonly series: number;
  readonly sensor: string;
  readonly kind: string;
  readonly keep: string;
  readonly until: number;
  readonly longest_ms: number;
  readonly second_ms: number;
  readonly followed_ms: number;
  readonly counter: number | null;
}

const DAY_S = 86_400;
const keyOf = ({ sensor, is }: { readonly sensor: string; readonly is: string }): string => `${sensor} ${is}`;

/** Deletes what is remembered of every reading but these, and the hours of one that is kept for a month now. Inside a transaction. */
export function forgetHomeHistory(db: Database, workspaceId: string, but: readonly HomeHistoryKept[]): void {
  const kept = new Map(but.map((one) => [keyOf(one), one.keep]));
  const rows = db.prepare("SELECT series, sensor, kind AS 'is', keep FROM tavi_home_series WHERE workspace_id = ?").all(workspaceId) as {
    readonly series: number;
    readonly sensor: string;
    readonly is: string;
    readonly keep: string;
  }[];
  for (const row of rows) {
    const keep = kept.get(keyOf(row));
    if (keep === undefined) {
      noteErasure(db);
      db.prepare("DELETE FROM tavi_home_series WHERE series = ?").run(row.series);
    } else if (keep === "month" && row.keep !== keep) {
      noteErasure(db);
      db.prepare("DELETE FROM tavi_home_stretches WHERE series = ? AND step = ?").run(row.series, HOME_HISTORY_HOUR_S);
      db.prepare("UPDATE tavi_home_series SET keep = ? WHERE series = ?").run(keep, row.series);
    }
  }
}

/**
 * What was remembered of one thing goes on as another's, which took its place. What was written of that one until then goes: the
 * two would be of the same time. Its counter is another. Inside a transaction.
 */
export function moveHomeHistory(db: Database, workspaceId: string, moves: readonly HomeHistoryMove[]): void {
  const seriesOf = db.prepare("SELECT series FROM tavi_home_series WHERE workspace_id = ? AND sensor = ? AND kind = ?");
  for (const { from, to } of moves) {
    if (seriesOf.get(workspaceId, from.sensor, from.is) === undefined) continue;
    if (seriesOf.get(workspaceId, to.sensor, to.is) !== undefined) {
      noteErasure(db);
      db.prepare("DELETE FROM tavi_home_series WHERE workspace_id = ? AND sensor = ? AND kind = ?").run(workspaceId, to.sensor, to.is);
    }
    db.prepare("UPDATE tavi_home_series SET sensor = ?, counter = NULL WHERE workspace_id = ? AND sensor = ? AND kind = ?").run(
      to.sensor,
      workspaceId,
      from.sensor,
      from.is,
    );
  }
}

/** What the home's readings were (`HomeHistoryRepositoryPort`). */
export class SqliteHomeHistoryRepository implements HomeHistoryRepositoryPort {
  readonly #db: () => Database;
  readonly #transaction: <T>(work: () => T) => T;

  constructor(db: () => Database, transaction: <T>(work: () => T) => T) {
    this.#db = db;
    this.#transaction = transaction;
  }

  keep(workspaceId: string, kept: readonly HomeHistoryKept[]): readonly HomeHistoryKnown[] {
    return this.#transaction(() => {
      const db = this.#db();
      const wanted = new Map(kept.map((one) => [keyOf(one), one]));
      const before = this.#series(workspaceId);
      for (const [key, { series, keep }] of before) {
        if (wanted.get(key)?.keep !== "year" || keep === "year") continue;
        db.prepare("UPDATE tavi_home_series SET keep = 'year' WHERE series = ?").run(series);
        this.#hours(series, 0, Number.MAX_SAFE_INTEGER);
      }
      const add = db.prepare("INSERT INTO tavi_home_series (workspace_id, sensor, kind, keep) VALUES (?, ?, ?, ?)");
      for (const [key, { sensor, is, keep }] of wanted) if (!before.has(key)) add.run(workspaceId, sensor, is, keep);
      const now = [...this.#series(workspaceId)].filter(([key]) => wanted.has(key));
      return now.map(([, row]) => ({
        sensor: row.sensor,
        is: row.kind as HomeHistoryKind,
        until: row.until,
        habit: { longestMs: row.longest_ms, secondMs: row.second_ms, followedMs: row.followed_ms },
        ...(row.counter === null ? {} : { counter: row.counter }),
      }));
    });
  }

  add(workspaceId: string, batches: readonly HomeHistoryBatch[], now: number): void {
    this.#transaction(() => {
      const db = this.#db();
      const all = this.#series(workspaceId);
      const there = db.prepare("SELECT at, low, mean, high, covered FROM tavi_home_stretches WHERE series = ? AND step = ? AND at = ?");
      const written = db.prepare(
        "UPDATE tavi_home_series SET until = ?, longest_ms = ?, second_ms = ?, followed_ms = ?, counter = ? WHERE series = ?",
      );
      for (const batch of batches) {
        const row = all.get(keyOf(batch));
        if (row === undefined) continue;
        for (const stretch of batch.stretches) {
          const held = there.get(row.series, HOME_HISTORY_STEP_S, stretch.at) as HomeHistoryStretch | undefined;
          this.#put(row.series, HOME_HISTORY_STEP_S, held === undefined ? stretch : joinedStretch(held, stretch, HOME_HISTORY_STEP_S));
        }
        const { longestMs, secondMs, followedMs } = batch.habit;
        written.run(batch.until, Math.round(longestMs), Math.round(secondMs), Math.round(followedMs), batch.counter ?? null, row.series);
        const [first] = batch.stretches;
        const last = batch.stretches.at(-1);
        if ((row.keep as HomeHistoryKeep) === "year" && first !== undefined && last !== undefined)
          this.#hours(row.series, first.at, last.at + 1);
      }
      if (!this.#clockHeld(workspaceId, now)) return;
      // One that is past its time goes, and one that is still to come: the clock was ahead when it was written. Each by itself, as
      // with both in one the whole of the series would be read.
      const past = db.prepare("DELETE FROM tavi_home_stretches WHERE series = ? AND step = ? AND at < ?");
      const ahead = db.prepare("DELETE FROM tavi_home_stretches WHERE series = ? AND step = ? AND at > ?");
      for (const { series } of all.values())
        for (const [step, days] of [
          [HOME_HISTORY_STEP_S, HOME_HISTORY_DAYS],
          [HOME_HISTORY_HOUR_S, HOME_HISTORY_YEAR_DAYS],
        ] as const) {
          past.run(series, step, now - days * DAY_S);
          ahead.run(series, step, now);
        }
    });
  }

  stretches(workspaceId: string, of: HomeHistoryOf, step: HomeHistoryStep, from: number, until: number): readonly HomeHistoryStretch[] {
    return this.#db()
      .prepare(
        `SELECT at, low, mean, high, covered FROM tavi_home_stretches
         WHERE series = (SELECT series FROM tavi_home_series WHERE workspace_id = ? AND sensor = ? AND kind = ?)
           AND step = ? AND at >= ? AND at < ? ORDER BY at`,
      )
      .all(workspaceId, of.sensor, of.is, step, from, until) as HomeHistoryStretch[];
  }

  /**
   * Whether `now` may say what is past its time. A computer with no battery for its clock starts in another year, until it is
   * told the time, and by that clock all that was remembered would go: one that is a day off what it was last deletes
   * nothing until it has held for a day.
   */
  #clockHeld(workspaceId: string, now: number): boolean {
    const db = this.#db();
    const before = db.prepare("SELECT seen, doubted FROM tavi_home_clock WHERE workspace_id = ?").get(workspaceId) as
      | { readonly seen: number; readonly doubted: number | null }
      | undefined;
    let doubted = before?.doubted ?? null;
    if (before !== undefined && Math.abs(now - before.seen) > DAY_S) doubted = now;
    else if (doubted !== null && now - doubted >= DAY_S) doubted = null;
    db.prepare("INSERT OR REPLACE INTO tavi_home_clock (workspace_id, seen, doubted) VALUES (?, ?, ?)").run(workspaceId, now, doubted);
    return doubted === null;
  }

  #series(workspaceId: string): ReadonlyMap<string, SeriesRow> {
    const rows = this.#db()
      .prepare("SELECT * FROM tavi_home_series WHERE workspace_id = ? ORDER BY series")
      .all(workspaceId) as SeriesRow[];
    return new Map(rows.map((row) => [keyOf({ sensor: row.sensor, is: row.kind }), row]));
  }

  #put(series: number, step: HomeHistoryStep, { at, low, mean, high, covered }: HomeHistoryStretch): void {
    this.#db()
      .prepare("INSERT OR REPLACE INTO tavi_home_stretches (series, step, at, low, mean, high, covered) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(series, step, at, low, mean, high, covered);
  }

  /** Makes the hours that hold what begins from `from` on and before `until` again, of their ten minutes. */
  #hours(series: number, from: number, until: number): void {
    const hourOf = (at: number): number => at - (at % HOME_HISTORY_HOUR_S);
    const tens = this.#db()
      .prepare(
        "SELECT at, low, mean, high, covered FROM tavi_home_stretches WHERE series = ? AND step = ? AND at >= ? AND at < ? ORDER BY at",
      )
      .all(series, HOME_HISTORY_STEP_S, hourOf(from), hourOf(until - 1) + HOME_HISTORY_HOUR_S) as HomeHistoryStretch[];
    const hours = new Map<number, HomeHistoryStretch>();
    for (const ten of tens) {
      const at = hourOf(ten.at);
      const hour = hours.get(at);
      hours.set(at, hour === undefined ? { ...ten, at } : joinedStretch(hour, ten, HOME_HISTORY_HOUR_S));
    }
    for (const hour of hours.values()) this.#put(series, HOME_HISTORY_HOUR_S, hour);
  }
}
