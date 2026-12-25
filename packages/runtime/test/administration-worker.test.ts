import { readFileSync } from "node:fs";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";
import { nowTimestamp } from "@tavi/contracts/util";
import { temporaryDirectories } from "@tavi/test-support";
import { SqliteStore } from "../src/persistence/store.js";
import { SqliteDeviceRegistry } from "../src/persistence/store/device-registry.js";
import { SqlitePeopleRepository } from "../src/persistence/store/people-repository.js";
import { createSnapshot, exportTables, readRecordedOwner, restoreSnapshot } from "../src/persistence/administration-client.js";

const directories = temporaryDirectories();
afterEach(() => {
  directories.cleanup();
});
function fixture() {
  const directory = directories.create("tavi-admin-worker-");
  const store = new SqliteStore({ databasePath: join(directory, "tavi.sqlite") });
  store.setMeta("fixture", "retained", "2026-09-28T00:00:00.000Z");
  store.close();
  return directory;
}

it("reports row counts from the completed SQLite snapshot and omits owner state", async () => {
  const directory = fixture();
  // Snapshot output must be outside the source directory.
  const external = directories.create("tavi-admin-snapshot-");
  const manifest = await createSnapshot({
    dataDirectory: directory,
    outDirectory: external,
    buildId: "test",
    now: nowTimestamp(),
    includeArtifacts: false,
    includeCredentials: false,
    force: false,
  });
  const db = new Database(join(external, "tavi.sqlite"), { readonly: true });
  try {
    for (const table of manifest.applicationTables)
      expect(db.prepare(`SELECT COUNT(*) AS n FROM "${table}"`).get()).toEqual({ n: manifest.rowCounts[table] });
  } finally {
    db.close();
  }
  expect(manifest.excluded).toContain("owner.process.json");
});

it("exports tables through a worker without opening or migrating the source on the caller", async () => {
  const directory = fixture();
  const external = directories.create("tavi-admin-export-");
  const exported = await exportTables({ dataDirectory: directory, outDirectory: external, force: false });
  const meta = exported.files.find((file) => file.table === "tavi_meta");
  expect(meta).toBeDefined();
  const body = readFileSync(join(external, "tavi_meta.ndjson"), "utf8");
  expect(body).toContain('"retained"');
  expect(Buffer.byteLength(body)).toBe(meta?.bytes);
});

it("reads the recorded owner through the administration worker", async () => {
  const directory = fixture();
  expect(await readRecordedOwner(directory)).toBeNull();
  const db = new Database(join(directory, "owner.lock"));
  db.exec("CREATE TABLE tavi_owner(session_id TEXT,pid INTEGER,acquired_at TEXT)");
  db.prepare("INSERT INTO tavi_owner VALUES(?,?,?)").run("owner", 123, "2026-09-28T00:00:00.000Z");
  db.close();
  expect(await readRecordedOwner(directory)).toEqual({ session_id: "owner", pid: 123, acquired_at: "2026-09-28T00:00:00.000Z" });
});

it("returns an unavailable owner observation without waiting for the live owner's lock", async () => {
  const directory = fixture();
  const holder = new Database(join(directory, "owner.lock"));
  holder.exec("CREATE TABLE tavi_owner(session_id TEXT,pid INTEGER,acquired_at TEXT); BEGIN EXCLUSIVE");
  try {
    expect(await readRecordedOwner(directory)).toBeNull();
  } finally {
    holder.exec("ROLLBACK");
    holder.close();
  }
}, 2_000);

describe("the people of a household", () => {
  const AT = "2026-03-01T00:00:00.000Z";
  const LATER = "2026-04-01T00:00:00.000Z";
  const secrets = ["the-password-hash", "a".repeat(64), "b".repeat(64), "c".repeat(64)] as const;

  function household(): string {
    const directory = directories.create("tavi-admin-people-");
    const store = new SqliteStore({ databasePath: join(directory, "tavi.sqlite") });
    const people = new SqlitePeopleRepository(() => store.handle);
    const ref = { workspaceId: "default", principalId: "operator" };
    people.changePassword(ref, { hash: secrets[0], now: AT });
    const signIn = { id: "s1", principalId: "operator", label: "Phone", via: "lan", keep: true } as const;
    people.addSignIn({
      workspaceId: "default",
      tokenSha256: secrets[1],
      signIn: { ...signIn, createdAt: AT, lastSeenAt: AT, expiresAt: LATER },
    });
    people.addInvite({
      workspaceId: "default",
      tokenSha256: secrets[2],
      invite: {
        id: "i1",
        kind: "invite",
        principalId: null,
        name: "Sam",
        role: "member",
        createdBy: "operator",
        createdAt: AT,
        expiresAt: LATER,
      },
    });
    const devices = new SqliteDeviceRegistry(
      () => store.handle,
      (work) => work(),
    );
    devices.putUnit({
      client: "coach",
      board: "esp32-s3",
      unit: { id: "a".repeat(32), kind: "bench", store: "open" },
      tokenSha256: secrets[3],
      now: AT,
    });
    devices.removeUnit("a".repeat(32), AT);
    store.close();
    return directory;
  }

  it("are exported without a password's hash or a token's digest", async () => {
    const out = directories.create("tavi-admin-people-export-");
    await exportTables({ dataDirectory: household(), outDirectory: out, force: false });
    const read = (table: string): string => readFileSync(join(out, `${table}.ndjson`), "utf8");
    const written = ["tavi_people", "tavi_sign_ins", "tavi_invites", "tavi_device_released"].map(read).join("");
    for (const kept of ["Admin", "Phone", "Sam", "released_at"]) expect(written).toContain(kept);
    for (const secret of [...secrets, "password", "token_sha256"]) expect(written).not.toContain(secret);
  });

  it("sign in again after a restore, and an old link is no way in", async () => {
    const snapshotDirectory = directories.create("tavi-admin-people-snapshot-");
    const dataDirectory = household();
    await createSnapshot({
      dataDirectory,
      outDirectory: snapshotDirectory,
      buildId: "test",
      now: AT,
      includeArtifacts: false,
      includeCredentials: false,
      force: false,
    });
    await restoreSnapshot({ snapshotDirectory, dataDirectory, now: AT });
    const store = new SqliteStore({ databasePath: join(dataDirectory, "tavi.sqlite") });
    try {
      const people = new SqlitePeopleRepository(() => store.handle);
      expect(people.liveSignIns(AT)).toEqual([]);
      expect(people.signInByToken(secrets[1], AT)).toBeUndefined();
      expect(people.openInvites("default", AT)).toEqual([]);
      expect(people.consumeInvite(secrets[2], AT)).toBeUndefined();
      expect(people.passwordOf({ workspaceId: "default", principalId: "operator" })).toBe(secrets[0]);
    } finally {
      store.close();
    }
  });
});
