import { readdirSync } from "node:fs";
import { join } from "node:path";

import { delay, temporaryDirectories } from "@tavi/test-support";
import { afterEach, describe, expect, it } from "vitest";

import { forgetSessionPreferences, readSessionPreferences, uiPreferencesCommand } from "../../src/features/ui/preferences.js";

const directories = temporaryDirectories();
afterEach(() => directories.cleanup());

describe("ui-preferences", () => {
  const exists = async (): Promise<boolean> => true;

  it("answers empty preferences for a workspace never written, and keeps what a page sets", async () => {
    const directory = directories.create("tavi-ui-preferences-");
    expect(await uiPreferencesCommand(directory, { action: "get", workspaceId: "default" }, exists)).toEqual({
      ok: true,
      result: { preferences: { pins: [], archived: [], seen: {} } },
    });
    const preferences = { pins: ["task-1"], archived: ["task-2"], seen: { "task-1": "2026-09-21T00:00:00Z" } };
    expect(await uiPreferencesCommand(directory, { action: "set", workspaceId: "default", preferences }, exists)).toEqual({
      ok: true,
      result: { preferences },
    });
    expect(readSessionPreferences(directory, "default")).toEqual(preferences);
    // Somebody else's panel is their own, and leaves the main admin's as it was.
    const sams = { pins: ["task-3"], archived: [], seen: {} };
    expect(readSessionPreferences(directory, "default", "p-sam")).toEqual({ pins: [], archived: [], seen: {} });
    await uiPreferencesCommand(directory, { action: "set", workspaceId: "default", preferences: sams }, exists, "p-sam");
    expect(readSessionPreferences(directory, "default", "p-sam")).toEqual(sams);
    expect(readSessionPreferences(directory, "default")).toEqual(preferences);
    // Another workspace's panel is its own; the write left no temporary file behind.
    expect(readSessionPreferences(directory, "other")).toEqual({ pins: [], archived: [], seen: {} });
    expect(readdirSync(join(directory, "ui")).filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });

  it("saves no mark of a chat that is gone, and asks only about those it had none of", async () => {
    const directory = directories.create("tavi-ui-preferences-");
    const asked: string[] = [];
    const save = async (pins: string[], archived: string[] = [], seen: Record<string, string> = {}) =>
      await uiPreferencesCommand(
        directory,
        { action: "set", workspaceId: "default", preferences: { pins, archived, seen } },
        async (taskId) => {
          asked.push(taskId);
          return taskId !== "gone";
        },
      );
    await save(["task-1"]);
    const at = "2026-09-21T00:00:00Z";
    const left = { pins: ["task-1"], archived: ["task-2"], seen: { "task-1": at } };
    expect(await save(["task-1", "gone"], ["gone", "task-2"], { gone: at, "task-1": at })).toEqual({
      ok: true,
      result: { preferences: left },
    });
    expect(readSessionPreferences(directory, "default")).toEqual(left);
    expect(asked).toEqual(["task-1", "gone", "task-2"]);
  });

  it("saves in the order it was asked to, and leaves no mark of a chat that went while it asked", async () => {
    const directory = directories.create("tavi-ui-preferences-");
    const save = async (pins: string[], exists: (taskId: string) => Promise<boolean>) =>
      await uiPreferencesCommand(
        directory,
        { action: "set", workspaceId: "default", preferences: { pins, archived: [], seen: {} } },
        exists,
      );
    let answer = (): void => undefined;
    const slow = async (): Promise<boolean> =>
      await new Promise((resolve) => {
        answer = () => resolve(true);
      });
    const pinned = save(["task-1"], slow);
    const unpinned = save([], exists);
    await delay(0);
    answer();
    await Promise.all([pinned, unpinned]);
    expect(readSessionPreferences(directory, "default").pins).toEqual([]);

    await save(["gone"], exists);
    const late = save(["gone", "new"], slow);
    const forgotten = forgetSessionPreferences(directory, "default", ["gone"]);
    await delay(0);
    answer();
    await Promise.all([late, forgotten]);
    expect(readSessionPreferences(directory, "default").pins).toEqual(["new"]);
  });
});
