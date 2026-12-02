import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_SQLITE_CACHE_KB,
  DEFAULT_SQLITE_MMAP_BYTES,
  LOW_MEMORY_SQLITE_CACHE_KB,
  LOW_MEMORY_SQLITE_MMAP_BYTES,
  SqliteStore,
} from "../src/persistence/store.js";

describe("SqliteStore memory pragmas", () => {
  it("applies default cache_size and mmap_size pragmas when omitted", () => {
    const dir = mkdtempSync(join(tmpdir(), "tavi-pragma-default-"));
    try {
      const store = new SqliteStore({ databasePath: join(dir, "tavi.sqlite") });
      try {
        expect(store.handle.pragma("cache_size", { simple: true })).toBe(-DEFAULT_SQLITE_CACHE_KB);
        expect(store.handle.pragma("mmap_size", { simple: true })).toBe(DEFAULT_SQLITE_MMAP_BYTES);
      } finally {
        store.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("applies low-memory cache_size and mmap_size pragmas when configured", () => {
    const dir = mkdtempSync(join(tmpdir(), "tavi-pragma-lowmem-"));
    try {
      const store = new SqliteStore({
        databasePath: join(dir, "tavi.sqlite"),
        sqliteCacheKb: LOW_MEMORY_SQLITE_CACHE_KB,
        sqliteMmapBytes: LOW_MEMORY_SQLITE_MMAP_BYTES,
      });
      try {
        expect(store.handle.pragma("cache_size", { simple: true })).toBe(-LOW_MEMORY_SQLITE_CACHE_KB);
        expect(store.handle.pragma("mmap_size", { simple: true })).toBe(LOW_MEMORY_SQLITE_MMAP_BYTES);
      } finally {
        store.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
