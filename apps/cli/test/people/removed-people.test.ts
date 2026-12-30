import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { sha256Hex } from "@tavi/node-kit";
import { exportPerson, exportTables } from "@tavi/runtime";
import { temporaryDirectories } from "@tavi/test-support";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";

import { browserProfileDirectory } from "../../src/features/browser/profile.js";
import { purgeRemovedPeople } from "../../src/features/people/purge.js";
import { ownerOf, SAM, withSam } from "../support/household.js";
import { twoPeople, WORDS } from "../support/two-people.js";

const directories = temporaryDirectories({ prefix: "tavi-removed-people-" });
const running: (() => unknown)[] = [];
afterEach(async () => {
  for (const stop of running.splice(0).reverse()) await stop();
  directories.cleanup();
});

const DAY_MS = 24 * 60 * 60 * 1000;

/** Everything under `directory` that says `word`: a file's path, or a table with a row that does. */
function saying(directory: string, word: string): readonly string[] {
  const files = readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && !/\.sqlite(-\w+)?$/u.test(entry.name))
    .map((entry) => join(entry.parentPath, entry.name))
    .filter((path) => readFileSync(path, "latin1").includes(word));
  const path = join(directory, "tavi.sqlite");
  if (!existsSync(path)) return files;
  const db = new Database(path, { readonly: true });
  try {
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").pluck().all() as string[];
    return [
      ...files,
      ...tables.filter((table) =>
        (db.prepare(`SELECT * FROM "${table}"`).all() as Record<string, unknown>[]).some((row) =>
          Object.values(row).some((value) =>
            (value instanceof Uint8Array ? Buffer.from(value).toString("latin1") : String(value)).includes(word),
          ),
        ),
      ),
    ];
  } finally {
    db.close();
  }
}

/** Two people with chats, a memory and files of their own, one of them taken out. */
async function samLeft() {
  const directory = directories.create();
  const home = await twoPeople(directory, running);
  const { runtime, host } = home;
  const kept = async (principalId: keyof typeof WORDS, taskId: string) => {
    const word = WORDS[principalId];
    await runtime.memory.remember({
      actor: { principalId, workspaceId: "default", caller: "test", authority: "operator" },
      scope: { kind: "personal", principalId },
      kind: "fact",
      body: `Is fond of ${word}`,
    });
    const folder = runtime.chatFolders.managedPath("default", taskId);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "notes.txt"), `About ${word}`);
    // One the folders' prune took away, before the chat was used again.
    const trashed = join(directory, "chats", ".trash", `${taskId}-20260301T080000Z-2`);
    mkdirSync(trashed, { recursive: true });
    writeFileSync(join(trashed, "older.txt"), `Once about ${word}`);
    const profile = browserProfileDirectory(directory, "default", principalId === "operator" ? undefined : principalId);
    mkdirSync(profile, { recursive: true });
    writeFileSync(join(profile, "Cookies"), word);
  };
  await kept("operator", home.theirs.approving);
  await kept(SAM, home.mine.approving);
  expect(await host.ask("people", { action: "remove", personId: SAM })).toMatchObject({ ok: true });
  const purgeAfter = async (days: number) =>
    await purgeRemovedPeople({ ...runtime.personPurging, now: () => new Date(Date.now() + days * DAY_MS).toISOString() });
  return { ...home, directory, purgeAfter };
}

describe("somebody taken out", () => {
  it("is erased whole once 30 days have passed, not before, and nobody else is", async () => {
    const { directory, purgeAfter, repositories } = await samLeft();
    const others = saying(directory, WORDS.operator);
    const before = saying(directory, WORDS[SAM]);
    expect(before).toEqual(expect.arrayContaining(["tavi_transcript_entries", "tavi_memory_revisions", "checkpoints"]));

    expect(await purgeAfter(29)).toBe(0);
    expect(saying(directory, WORDS[SAM])).toEqual(before);
    expect(await purgeAfter(31)).toBe(1);
    expect(saying(directory, WORDS[SAM])).toEqual([]);
    expect(saying(directory, WORDS.operator)).toEqual(others);
    expect(await repositories.people.get("default", SAM)).toBeUndefined();
    expect(await purgeAfter(31)).toBe(0);
  });

  it("is erased by the next sweep when something of theirs could not be", async () => {
    const { directory, runtime, purgeAfter } = await samLeft();
    const now = () => new Date(Date.now() + 31 * DAY_MS).toISOString();
    const deleteFiles = async (): Promise<void> => {
      throw new Error("the disk is away");
    };
    expect(await purgeRemovedPeople({ ...runtime.personPurging, now, deleteFiles })).toBe(0);
    expect((await runtime.personPurging.people.list("default", { removed: true })).length).toBe(2);
    expect(await purgeAfter(31)).toBe(1);
    expect(saying(directory, WORDS[SAM])).toEqual([]);
  });

  it("can be given a copy of their chats, memory and files, and of nobody else's", async () => {
    const { directory, mine, runtime } = await samLeft();
    const out = join(directories.create(), "for-sam");
    const person = { workspaceId: "default", principalId: SAM };
    const made = await exportPerson({ dataDirectory: directory, outDirectory: out, force: false, person });
    expect(made).toMatchObject({ directory: out, artifacts: { copied: expect.any(Number), gone: 0 } });
    const { taskIds } = await runtime.personPurging.store.personBelongings(person);
    const folders = readdirSync(join(out, "chats"));
    expect(folders).toHaveLength(made.chats);
    const trashed = `${mine.approving}-20260301T080000Z-2`;
    expect(folders).toEqual(expect.arrayContaining([mine.approving, trashed]));
    expect(taskIds).toEqual(expect.arrayContaining(folders.filter((name) => name !== trashed)));
    // Written first: by it a copy that was cut short is known for one, and can be replaced.
    expect(made.files[0]?.table).toBe("tavi_people");
    expect(readFileSync(join(out, "tavi_transcript_entries.ndjson"), "utf8")).toContain(WORDS[SAM]);
    expect(readFileSync(join(out, "tavi_memory_revisions.ndjson"), "utf8")).toContain(`Is fond of ${WORDS[SAM]}`);
    expect(readFileSync(join(out, "chats", mine.approving, "notes.txt"), "utf8")).toBe(`About ${WORDS[SAM]}`);
    expect(existsSync(join(out, "artifacts"))).toBe(true);
    expect(readFileSync(join(out, "tavi_people.ndjson"), "utf8")).not.toContain("argon2");
    expect(saying(out, WORDS.operator)).toEqual([]);
    await expect(exportPerson({ dataDirectory: directory, outDirectory: out, force: false, person })).rejects.toMatchObject({
      code: "INVALID_INPUT",
    });
    // Another's copy in the same folder leaves nothing of the first.
    const operator = { workspaceId: "default", principalId: "operator" };
    await exportPerson({ dataDirectory: directory, outDirectory: out, force: true, person: operator });
    expect(saying(out, WORDS[SAM])).toEqual([]);
    expect(saying(out, WORDS.operator)).not.toEqual([]);
  });

  it("is never copied over a folder that holds anything else", async () => {
    const { directory } = await samLeft();
    const person = { workspaceId: "default", principalId: SAM };
    const mine = directories.create();
    mkdirSync(join(mine, "chats"));
    writeFileSync(join(mine, "chats", "letters.txt"), "from before");
    // A copy of the whole household's tables is not one of a person's.
    const everything = join(directories.create(), "all");
    await exportTables({ dataDirectory: directory, outDirectory: everything, force: false });
    for (const outDirectory of [mine, everything])
      await expect(exportPerson({ dataDirectory: directory, outDirectory, force: true, person })).rejects.toMatchObject({
        code: "INVALID_INPUT",
      });
    expect(readFileSync(join(mine, "chats", "letters.txt"), "utf8")).toBe("from before");
  });

  it("leaves no file of an earlier release's pins behind for somebody who was taken out before", async () => {
    const directory = directories.create();
    const hashed = (id: string): string => sha256Hex(id).slice(0, 32);
    const files = join(directory, "ui", hashed("default"));
    mkdirSync(files, { recursive: true });
    writeFileSync(join(files, `${hashed(SAM)}.json`), JSON.stringify({ pins: ["task-1"], archived: [], seen: {} }));
    await ownerOf(directory, running, {
      prepare: async (people) => {
        await withSam(people);
        await people.update({ workspaceId: "default", principalId: SAM }, { state: "removed", removedAt: "2026-03-01T08:00:00.000Z" });
      },
    });
    expect(readdirSync(files)).toEqual([]);
  });
});
