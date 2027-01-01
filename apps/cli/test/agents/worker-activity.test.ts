import type { TranscriptItem } from "@tavi/contracts";
import { describe, expect, it } from "vitest";

import { workerActivity } from "../../src/features/agents/tree.js";

/** What a worker that is not heard from now was last doing, by its newest saved turn. */

const quiet = { latestActivity: () => undefined };
const saved = (items: readonly TranscriptItem[]) =>
  ({ transcripts: { page: async () => ({ entries: [{ turn: { items } }] }) } }) as unknown as Parameters<typeof workerActivity>[1];
const shown: TranscriptItem = { kind: "controls", shows: [{ ref: { entry: "fake:home/1", sort: "set", name: "onOff" } }] };

describe("a worker's last activity", () => {
  it("is the text or the call before what its turn showed of the home, which is no activity of its own", async () => {
    const tool: TranscriptItem = { kind: "tool", callId: "c1", toolName: "home.things", status: "completed" };
    expect(await workerActivity(quiet, saved([tool, { kind: "text", text: "The lamp  is on." }, shown]), "t1", "running")).toEqual({
      kind: "text",
      text: "The lamp is on.",
    });
    expect(await workerActivity(quiet, saved([tool, shown]), "t1", "running")).toEqual({ kind: "tool", text: "home.things" });
    expect(await workerActivity(quiet, saved([shown]), "t1", "running")).toBeUndefined();
  });
});
