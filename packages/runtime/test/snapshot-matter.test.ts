import * as fs from "node:fs";
import { dirname, join } from "node:path";
import { temporaryDirectories } from "@tavi/test-support";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createSnapshot, restoreSnapshot } from "../src/persistence/administration.js";
import { resetDataDirectory } from "../src/persistence/reset.js";
import { SqliteStore } from "../src/persistence/store.js";

/** The keys of the home's lights and plugs in a backup, while the server beside Tavi may write to them. */

/** What the server writes the moment one of its files is copied, by that file's name; it goes on for as long as this gives something. */
let written: ((path: string) => void) | undefined;
vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return {
    ...actual,
    cpSync: vi.fn((source: string, destination: string, options?: fs.CopySyncOptions) => {
      actual.cpSync(source, destination, options);
      written?.(source);
    }),
  };
});

const directories = temporaryDirectories({ prefix: "tavi-snapshot-matter-" });
afterEach(() => {
  written = undefined;
  directories.cleanup();
});

const AT = "2026-10-10T00:00:00.000Z";
const LOG = join("matter", "server", "certificates", "wal", "1.log");
const SNAPSHOT = join("matter", "server", "certificates", "snapshot.json.gz");

function dataDirectory(files: Readonly<Record<string, string>>): string {
  const directory = directories.create();
  new SqliteStore({ databasePath: join(directory, "tavi.sqlite") }).close();
  for (const [path, text] of Object.entries(files)) {
    fs.mkdirSync(dirname(join(directory, path)), { recursive: true });
    fs.writeFileSync(join(directory, path), text);
  }
  return directory;
}
const backedUp = (directory: string) => {
  const out = join(directories.create(), "snap");
  const options = { includeArtifacts: false, includeCredentials: false, force: false };
  return { out, manifest: createSnapshot({ dataDirectory: directory, outDirectory: out, buildId: "test", now: AT, ...options }) };
};
const read = (...path: string[]): string => fs.readFileSync(join(...path), "utf8");

describe("the keys of the home's lights and plugs", () => {
  it("are in a backup, privately, without the socket beside them", () => {
    const { out, manifest } = backedUp(dataDirectory({ [LOG]: "one", [SNAPSHOT]: "zero", [join("matter", "matter.sock")]: "" }));
    expect(manifest.includes.matter).toBe(true);
    expect(read(out, LOG)).toBe("one");
    expect(fs.readdirSync(join(out, "matter"))).toEqual(["server"]);
    expect(fs.statSync(join(out, LOG)).mode & 0o077).toBe(0);
  });

  it("are not spoken of where the home has none", () => {
    const { out, manifest } = backedUp(dataDirectory({}));
    expect(manifest.includes.matter).toBe(false);
    expect(fs.existsSync(join(out, "matter"))).toBe(false);
  });

  it("are copied again where the server wrote meanwhile, so that no two moments are mixed", () => {
    const directory = dataDirectory({ [LOG]: "first", [SNAPSHOT]: "first" });
    let writes = 0;
    written = (path) => {
      if (!path.startsWith(directory) || !path.includes("matter") || writes++ > 0) return;
      // It folds its log into a new snapshot: the log is gone, and the snapshot is another file.
      fs.rmSync(join(directory, LOG));
      fs.writeFileSync(join(directory, SNAPSHOT), "first and second");
    };
    const { out } = backedUp(directory);
    expect(read(out, SNAPSHOT)).toBe("first and second");
    expect(fs.existsSync(join(out, LOG))).toBe(false);
  });

  it("are given up on where it never stops writing, and the backup says what to do", () => {
    const directory = dataDirectory({ [LOG]: "first" });
    let writes = 0;
    written = (path) => {
      if (path.startsWith(directory)) fs.writeFileSync(join(directory, LOG), "x".repeat(++writes));
    };
    expect(() => backedUp(directory)).toThrow(/tavi stop/u);
  }, 30_000);

  it("come back in place of those that are there, which are moved aside", () => {
    const { out } = backedUp(dataDirectory({ [LOG]: "the home's" }));
    const other = dataDirectory({ [LOG]: "another home's", [SNAPSHOT]: "another home's" });
    const { directoriesMovedAside, restoredFiles } = restoreSnapshot({ snapshotDirectory: out, dataDirectory: other, now: AT });
    expect(restoredFiles).toContain("matter/");
    expect(read(other, LOG)).toBe("the home's");
    expect(fs.existsSync(join(other, SNAPSHOT))).toBe(false);
    expect(read(String(directoriesMovedAside.matter), "server", "certificates", "snapshot.json.gz")).toBe("another home's");
  });

  it("are left as they are by a backup that has none", () => {
    const { out } = backedUp(dataDirectory({}));
    const other = dataDirectory({ [LOG]: "the home's" });
    expect(restoreSnapshot({ snapshotDirectory: out, dataDirectory: other, now: AT }).directoriesMovedAside.matter).toBeUndefined();
    expect(read(other, LOG)).toBe("the home's");
  });

  it("go with a reset", () => {
    const directory = dataDirectory({ [LOG]: "the home's" });
    resetDataDirectory(directory);
    expect(fs.existsSync(join(directory, "matter"))).toBe(false);
  });
});
