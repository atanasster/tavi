import { describe, expect, it, vi } from "vitest";

import { answerNeed } from "../../../src/features/approvals/needs-answer.js";

/** Who answers what a chat of the household's asks: a server it called, say. A device's own chat has no tool to ask by itself. */

const answered = async (principalId: string, admin: boolean, askedBy = "household") => {
  const answerQuestion = vi.fn(async () => true);
  const outcome = await answerNeed(
    {
      repositories: {
        tasks: { get: async () => ({ taskId: "chat", workspaceId: "default", principalId: askedBy }) },
        agentWaits: { getActiveByTask: async () => ({ waitId: "w1", taskId: "chat", state: "active" }) },
      } as never,
      channelApprovals: { answerQuestion },
      operatorOf: () => "operator",
      admin,
    },
    { actor: { workspaceId: "default", principalId, caller: "web", authority: "operator" }, taskId: "chat", answer: "Six", via: "web" },
  );
  return { ok: outcome.ok, asked: answerQuestion.mock.calls.length };
};

describe("a question that the household's chat asks", () => {
  it("is answered by any admin", async () => {
    expect(await answered("operator", true)).toEqual({ ok: true, asked: 1 });
    expect(await answered("p-ana", true)).toEqual({ ok: true, asked: 1 });
  });

  it("is not there for a member, nor is another person's for an admin beside the main one", async () => {
    expect(await answered("p-sam", false)).toEqual({ ok: false, asked: 0 });
    expect(await answered("p-ana", true, "p-sam")).toEqual({ ok: false, asked: 0 });
  });
});
