import { TaviError, type WorkspaceSettings } from "@tavi/contracts";
import { describe, expect, it } from "vitest";

import { changeHome } from "../../../src/features/sensor/change-home.js";

/** Settings that somebody else changes just before the first `others` times that they are kept. */
function settingsWith(others: number) {
  const kept: { settings: WorkspaceSettings; revision: number } = { settings: {}, revision: 0 };
  let tries = 0;
  const settings = {
    get: async () => ({ workspaceId: "default", ...kept, updatedAt: "2026-12-30T10:00:00.000Z", actor: "operator" }),
    set: async (input: { settings: WorkspaceSettings; expectedRevision: number }) => {
      tries += 1;
      if (tries <= others) {
        kept.settings = { ...kept.settings, home: { rooms: [{ id: "r1", name: `Room ${String(tries)}` }], things: [] } };
        kept.revision += 1;
      }
      if (input.expectedRevision !== kept.revision) throw new TaviError("CONFLICT", "changed meanwhile");
      kept.settings = input.settings;
      kept.revision += 1;
      return await settings.get();
    },
  };
  return { settings: settings as never, kept, tries: () => tries };
}
const adds = async (settings: never) =>
  await changeHome({ settings, workspaceId: "default", actor: "operator", now: () => "2026-12-30T10:00:00.000Z" }, (home) => ({
    rooms: [...(home?.rooms ?? []), { id: "r9", name: "Attic" }],
    things: [],
  }));

describe("a change of the home", () => {
  it("is made of the home as it is by then, where somebody else changed it meanwhile", async () => {
    const { settings, kept } = settingsWith(1);
    await adds(settings);
    expect(kept.settings.home?.rooms.map(({ name }) => name)).toEqual(["Room 1", "Attic"]);
  });

  it("is given up with the reason where that goes on", async () => {
    const { settings, kept, tries } = settingsWith(100);
    await expect(adds(settings)).rejects.toMatchObject({ code: "CONFLICT" });
    expect(tries()).toBe(5);
    expect(kept.settings.home?.rooms.map(({ name }) => name)).toEqual(["Room 5"]);
  });
});
