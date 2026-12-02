import { createRequire } from "node:module";

import type BetterSqlite3 from "better-sqlite3";
import { createBunSqliteConstructor } from "./bun-sqlite-adapter.js";

type DatabaseConstructor = typeof BetterSqlite3;
type Database = BetterSqlite3.Database;

const require = createRequire(import.meta.url);

let cachedBunCtor: DatabaseConstructor | undefined;

/** True when running under Bun unless `TAVI_SQLITE_DRIVER=better-sqlite3` opts out. */
export function isBunSqliteActive(): boolean {
  const bunVersion = (process.versions as Record<string, string | undefined>)["bun"];
  if (bunVersion === undefined) return false;
  return process.env["TAVI_SQLITE_DRIVER"] !== "better-sqlite3";
}

/**
 * Load the SQLite constructor for the current runtime:
 * - On Bun: built-in `bun:sqlite` wrapped with `better-sqlite3` API compatibility.
 * - On Node.js: `better-sqlite3` through `createRequire` (native CommonJS binding).
 */
export function loadBetterSqlite3(): DatabaseConstructor {
  if (isBunSqliteActive()) {
    if (cachedBunCtor === undefined) {
      // Dynamic specifier keeps Node bundlers (tsdown/rolldown) from resolving `bun:sqlite`.
      const bunSqliteSpecifier = ["bun", "sqlite"].join(":");
      const bunSqlite = require(bunSqliteSpecifier) as { Database: Parameters<typeof createBunSqliteConstructor>[0] };
      cachedBunCtor = createBunSqliteConstructor(bunSqlite.Database);
    }
    return cachedBunCtor;
  }
  return require("better-sqlite3") as DatabaseConstructor;
}

export type { Database };
