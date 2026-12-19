import type BetterSqlite3 from "better-sqlite3";

/** How many statements a connection keeps weak hold of before dropping the ones already collected. */
const STATEMENT_SWEEP_AT = 1_024;

/** `better-sqlite3`'s `timeout` when an opener names none. */
const BETTER_SQLITE3_DEFAULT_TIMEOUT_MS = 5_000;

interface BunStatement {
  get(...params: unknown[]): unknown;
  all(...params: unknown[]): unknown[];
  run(...params: unknown[]): { changes: number; lastInsertRowid: number | bigint };
  iterate(...params: unknown[]): IterableIterator<unknown>;
  finalize(): void;
}

interface BunTransaction<F extends (...args: unknown[]) => unknown> {
  (...args: Parameters<F>): ReturnType<F>;
  deferred(...args: Parameters<F>): ReturnType<F>;
  immediate(...args: Parameters<F>): ReturnType<F>;
  exclusive(...args: Parameters<F>): ReturnType<F>;
}

interface BunDatabaseInstance {
  readonly filename: string;
  readonly inTransaction: boolean;
  exec(sql: string): void;
  query(sql: string): BunStatement;
  prepare(sql: string): BunStatement;
  transaction<F extends (...args: unknown[]) => unknown>(fn: F): BunTransaction<F>;
  close(throwOnError?: boolean): void;
}

interface BunDatabaseCtor {
  new (filename?: string, options?: { readonly?: boolean; create?: boolean; readwrite?: boolean; strict?: boolean }): BunDatabaseInstance;
}

/**
 * Wraps a `bun:sqlite` statement so its return values match `better-sqlite3`
 * (notably `get()` returning `undefined` instead of `null` when no row matches).
 */
function wrapStatement(stmt: BunStatement): BetterSqlite3.Statement {
  let plucked = false;
  const extract = (row: unknown): unknown => {
    if (row === null || row === undefined) return undefined;
    if (!plucked) return row;
    return Object.values(row as Record<string, unknown>)[0];
  };
  const wrapped = {
    get(...params: unknown[]) {
      return extract(stmt.get(...params));
    },
    all(...params: unknown[]) {
      const rows = stmt.all(...params);
      return plucked ? rows.map((row) => extract(row)) : rows;
    },
    run(...params: unknown[]) {
      return stmt.run(...params);
    },
    *iterate(...params: unknown[]) {
      for (const row of stmt.iterate(...params)) {
        yield extract(row);
      }
    },
    pluck(toggle = true) {
      plucked = toggle;
      return wrapped;
    },
  };
  return wrapped as unknown as BetterSqlite3.Statement;
}

/**
 * Creates a `better-sqlite3`-compatible Database constructor backed by `bun:sqlite`.
 */
export function createBunSqliteConstructor(BunDatabase: BunDatabaseCtor): typeof BetterSqlite3 {
  class BunSqliteCompat {
    readonly #db: BunDatabaseInstance;
    readonly #readonly: boolean;
    readonly #name: string;
    #open = true;
    /**
     * Every statement `prepare` made, finalized at `close`. `bun:sqlite` finalizes one only when it is collected, and
     * closes a connection that still has one lazily (`sqlite3_close_v2`): the connection, and the lock it holds, stay
     * open. The ownership lock is held with `locking_mode = EXCLUSIVE`, so its own INSERT statement kept the data
     * directory locked against this same process after a clean release (INST-6). Held weakly: a long-lived
     * connection's statements are still collected as they were.
     */
    readonly #statements = new Set<WeakRef<BunStatement>>();

    constructor(filename: string, options?: BetterSqlite3.Options) {
      const readonly = options?.readonly === true;
      const create = !readonly && options?.fileMustExist !== true;
      if (readonly && filename !== ":memory:") {
        // Opening a WAL-mode file with SQLITE_OPEN_READONLY fails with SQLITE_CANTOPEN
        // when no `-shm` file is present. Open readwrite + `PRAGMA query_only = ON` so
        // SQLite can initialize WAL shared memory while still refusing every write;
        // fall back to strict OS readonly if the file itself is unwritable.
        let opened: BunDatabaseInstance | undefined;
        try {
          opened = new BunDatabase(filename, { readonly: false, readwrite: true, create: false, strict: true });
          opened.exec("PRAGMA query_only = ON");
          this.#db = opened;
        } catch {
          opened?.close(false);
          this.#db = new BunDatabase(filename, { readonly: true, create: false, strict: true });
        }
      } else {
        this.#db = new BunDatabase(filename, {
          readonly,
          create,
          ...(readonly ? {} : { readwrite: true }),
          strict: true,
        });
      }
      // `better-sqlite3` waits `timeout` ms (5 s by default) on a busy database; `bun:sqlite` sets no
      // busy handler and fails at once. Every opener that does not set `busy_timeout` itself relies on the wait.
      const timeout = options?.timeout ?? BETTER_SQLITE3_DEFAULT_TIMEOUT_MS;
      if (Number.isSafeInteger(timeout) && timeout >= 0) this.#db.exec(`PRAGMA busy_timeout = ${timeout}`);
      this.#readonly = readonly;
      this.#name = filename;
    }

    get name(): string {
      return this.#name;
    }

    get open(): boolean {
      return this.#open;
    }

    get readonly(): boolean {
      return this.#readonly;
    }

    get inTransaction(): boolean {
      return this.#open && this.#db.inTransaction;
    }

    exec(sql: string): this {
      this.#db.exec(sql);
      return this;
    }

    prepare(sql: string): BetterSqlite3.Statement {
      const statement = this.#db.prepare(sql);
      if (this.#statements.size >= STATEMENT_SWEEP_AT)
        for (const held of this.#statements) if (held.deref() === undefined) this.#statements.delete(held);
      this.#statements.add(new WeakRef(statement));
      return wrapStatement(statement);
    }

    pragma(source: string, options?: BetterSqlite3.PragmaOptions): unknown {
      // Prepared and finalized here, not cached by `query`: a pragma statement left open would keep the connection too.
      const statement = this.#db.prepare(`PRAGMA ${source}`);
      let rows: unknown[];
      try {
        rows = statement.all();
      } finally {
        statement.finalize();
      }
      if (options?.simple === true) {
        const first = rows[0];
        if (first === undefined || first === null) return undefined;
        return Object.values(first as Record<string, unknown>)[0];
      }
      return rows;
    }

    transaction<F extends (...args: unknown[]) => unknown>(fn: F): BetterSqlite3.Transaction<F> {
      const tx = this.#db.transaction(fn);
      const runner = Object.assign((...args: Parameters<F>) => tx(...args), {
        default: (...args: Parameters<F>) => tx(...args),
        deferred: (...args: Parameters<F>) => tx.deferred(...args),
        immediate: (...args: Parameters<F>) => tx.immediate(...args),
        exclusive: (...args: Parameters<F>) => tx.exclusive(...args),
      });
      return runner as unknown as BetterSqlite3.Transaction<F>;
    }

    close(): this {
      if (this.#open) {
        this.#open = false;
        for (const held of this.#statements) {
          try {
            held.deref()?.finalize();
          } catch {
            // Already finalized: nothing of it holds the connection.
          }
        }
        this.#statements.clear();
        this.#db.close(false);
      }
      return this;
    }
  }

  function BunSqliteConstructor(filename: string, options?: BetterSqlite3.Options): BunSqliteCompat {
    return new BunSqliteCompat(filename, options);
  }
  BunSqliteConstructor.prototype = BunSqliteCompat.prototype;
  return BunSqliteConstructor as unknown as typeof BetterSqlite3;
}
