import { describe, expect, it } from "vitest";
import { createBunSqliteConstructor } from "../src/persistence/bun-sqlite-adapter.js";
import { isBunSqliteActive, loadBetterSqlite3 } from "../src/persistence/sqlite-loader.js";

describe("SQLite driver loader & bun:sqlite adapter", () => {
  it("loads a working SQLite constructor for the current runtime", () => {
    const Database = loadBetterSqlite3();
    const db = new Database(":memory:");
    try {
      expect(db.open).toBe(true);
      expect(db.inTransaction).toBe(false);
      db.exec("CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT)");
      const insert = db.prepare("INSERT INTO items (name) VALUES (?)");
      const res = insert.run("alpha");
      expect(res.changes).toBe(1);
      expect(db.prepare("SELECT name FROM items WHERE id = ?").get(1)).toEqual({ name: "alpha" });
      expect(db.prepare("SELECT name FROM items WHERE id = ?").get(999)).toBeUndefined();
      expect(db.pragma("cache_size", { simple: true })).toBeTypeOf("number");
    } finally {
      db.close();
      expect(db.open).toBe(false);
    }
  });

  it("reports bun:sqlite inactive on Node.js", () => {
    const isBun = typeof (process.versions as Record<string, string | undefined>)["bun"] === "string";
    expect(isBunSqliteActive()).toBe(isBun);
  });

  it("normalizes bun:sqlite null get() to undefined, supports simple pragma, pluck, iterate, and transactions", () => {
    const rows = [{ id: 1, name: "one" }];
    class FakeBunDatabase {
      readonly filename: string;
      inTransaction = false;
      closed = false;
      readonly executed: string[] = [];
      constructor(filename = ":memory:") {
        this.filename = filename;
      }
      exec(sql: string) {
        this.executed.push(sql);
      }
      query(sql: string) {
        return this.prepare(sql);
      }
      prepare(sql: string) {
        return {
          get: (id?: unknown) => (id === 999 ? null : rows[0]),
          all: () => (sql.startsWith("PRAGMA ") ? [{ cache_size: -4000 }] : rows),
          run: () => ({ changes: 1, lastInsertRowid: 1 }),
          *iterate() {
            yield* rows;
          },
          finalize: () => {},
        };
      }
      transaction<F extends (...args: unknown[]) => unknown>(fn: F) {
        const invoke = (...args: Parameters<F>): ReturnType<F> => {
          this.inTransaction = true;
          try {
            return fn(...args) as ReturnType<F>;
          } finally {
            this.inTransaction = false;
          }
        };
        return Object.assign(invoke, { deferred: invoke, immediate: invoke, exclusive: invoke });
      }
      close() {
        this.closed = true;
      }
    }

    const Compat = createBunSqliteConstructor(FakeBunDatabase);
    const db = new Compat(":memory:");
    expect(db.open).toBe(true);
    expect(db.pragma("cache_size", { simple: true })).toBe(-4000);
    expect(db.prepare("SELECT * FROM t WHERE id = ?").get(999)).toBeUndefined();
    expect(db.prepare("SELECT * FROM t WHERE id = ?").pluck().get(1)).toBe(1);
    expect([...db.prepare("SELECT * FROM t").iterate()]).toEqual(rows);
    const txResult = db.transaction(() => (db.inTransaction ? "inside" : "outside")).immediate();
    expect(txResult).toBe("inside");
    expect(db.inTransaction).toBe(false);
    db.close();
    expect(db.open).toBe(false);

    // Supports non-`new` invocation (matching `better-sqlite3`, used by `readRecordedOwner`).
    const callable = Compat as unknown as (path: string, opts?: { readonly?: boolean }) => InstanceType<typeof Compat>;
    const noNew = callable(":memory:");
    expect(noNew.open).toBe(true);
    noNew.close();
  });

  it("applies PRAGMA query_only = ON for readonly file opens and falls back cleanly on error", () => {
    const instances: { opts: unknown; executed: string[]; closed: boolean }[] = [];
    let failFirstExec = false;
    class TrackingBunDatabase {
      readonly filename: string;
      readonly inTransaction = false;
      readonly executed: string[] = [];
      closed = false;
      constructor(filename = ":memory:", opts?: unknown) {
        this.filename = filename;
        instances.push({ opts, executed: this.executed, closed: false });
      }
      exec(sql: string) {
        if (failFirstExec) {
          failFirstExec = false;
          throw new Error("read-only fs");
        }
        this.executed.push(sql);
      }
      query() {
        return this.prepare();
      }
      prepare() {
        return {
          get: () => null,
          all: () => [],
          run: () => ({ changes: 0, lastInsertRowid: 0 }),
          *iterate() {},
          finalize: () => {},
        };
      }
      transaction<F extends (...args: unknown[]) => unknown>(fn: F) {
        const invoke = (...args: Parameters<F>): ReturnType<F> => fn(...args) as ReturnType<F>;
        return Object.assign(invoke, { deferred: invoke, immediate: invoke, exclusive: invoke });
      }
      close() {
        this.closed = true;
        const entry = instances[instances.length - 1];
        if (entry) entry.closed = true;
      }
    }

    const Compat = createBunSqliteConstructor(TrackingBunDatabase);
    const ro = new Compat("/tmp/fake.sqlite", { readonly: true });
    expect(instances[0]?.executed).toContain("PRAGMA query_only = ON");
    // `better-sqlite3`'s 5 s busy wait unless the opener names its own `timeout`.
    expect(instances[0]?.executed).toContain("PRAGMA busy_timeout = 5000");
    ro.close();
    new Compat("/tmp/fake.sqlite", { readonly: true, timeout: 0 }).close();
    expect(instances[instances.length - 1]?.executed).toContain("PRAGMA busy_timeout = 0");

    failFirstExec = true;
    const beforeCount = instances.length;
    const roFallback = new Compat("/tmp/fake.sqlite", { readonly: true });
    expect(instances.length).toBe(beforeCount + 2);
    expect(instances[beforeCount]?.closed).toBe(true);
    expect(instances[beforeCount + 1]?.opts).toEqual({ readonly: true, create: false, strict: true });
    roFallback.close();
  });

  it("finalizes every statement it prepared before closing, so a lazy close cannot keep the connection and its lock (INST-6)", () => {
    const log: string[] = [];
    class StatementTrackingDatabase {
      readonly filename = "/tmp/owner.lock";
      inTransaction = false;
      #next = 0;
      exec(sql: string) {
        log.push(`exec ${sql}`);
      }
      query(sql: string) {
        return this.prepare(sql);
      }
      prepare(sql: string) {
        const id = (this.#next += 1);
        return {
          get: () => undefined,
          all: () => [],
          run: () => ({ changes: 1, lastInsertRowid: 1 }),
          *iterate() {},
          finalize: () => log.push(`finalize ${String(id)} ${sql}`),
        };
      }
      transaction<F extends (...args: unknown[]) => unknown>(fn: F) {
        const invoke = (...args: Parameters<F>): ReturnType<F> => fn(...args) as ReturnType<F>;
        return Object.assign(invoke, { deferred: invoke, immediate: invoke, exclusive: invoke });
      }
      close() {
        log.push("close");
      }
    }
    const Compat = createBunSqliteConstructor(StatementTrackingDatabase);
    const db = new Compat("/tmp/owner.lock");
    // A pragma's statement is finalized at once.
    db.pragma("locking_mode = EXCLUSIVE");
    expect(log).toContain("finalize 1 PRAGMA locking_mode = EXCLUSIVE");
    // The ownership record's INSERT, never finalized by its caller (better-sqlite3 has no finalize), is finalized at close.
    db.prepare("INSERT INTO tavi_owner (session_id, pid, acquired_at) VALUES (?, ?, ?)").run("s", 1, "now");
    db.close();
    const insert = log.findIndex((line) => line.startsWith("finalize 2 INSERT INTO tavi_owner"));
    expect(insert).toBeGreaterThan(-1);
    expect(insert).toBeLessThan(log.indexOf("close"));
    // Closed once only.
    db.close();
    expect(log.filter((line) => line === "close")).toHaveLength(1);
  });
});
