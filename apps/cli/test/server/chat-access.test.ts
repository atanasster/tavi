import { temporaryDirectories } from "@tavi/test-support";
import { afterEach, describe, expect, it } from "vitest";

import { twoPeople, type Chats } from "../support/two-people.js";

const directories = temporaryDirectories({ prefix: "tavi-chat-access-" });
const running: (() => unknown)[] = [];
afterEach(async () => {
  for (const stop of running.splice(0).reverse()) await stop();
  directories.cleanup();
});

const home = async () => await twoPeople(directories.create(), running);

describe("a chat, and what is in it", () => {
  it("is there for its own person, on the host's page and to a terminal", async () => {
    const { theirs, mine, sam, link, host } = await home();
    for (const [asker, { approving, reviewing, sessionId, artifactId }] of [
      [sam, mine],
      [link, theirs],
    ] as const)
      for (const [command, payload] of [
        ["tasks", { taskId: approving }],
        ["tasks", { action: "transcript", taskId: approving }],
        ["approvals", { action: "show", taskId: approving }],
        ["artifacts", { taskId: reviewing, artifactIds: [artifactId] }],
        ["chat-context", { action: "get", taskId: approving }],
        ["folder", { action: "show", taskId: approving }],
        ["browser", { action: "visits", sessionId }],
        ["subscribe", { taskId: approving }],
      ] as const)
        expect(await asker.ask(command, payload), command).toMatchObject({ ok: true });
    expect(await host.ask("tasks", { taskId: mine.approving })).toMatchObject({ ok: true });
    // Every workspace's newest chats at once are for the host alone.
    expect(await sam.ask("tasks", {})).toMatchObject({ ok: false, error: { code: "NOT_AUTHORIZED" } });
    expect(await host.ask("tasks", {})).toMatchObject({ ok: true });
  });

  it("is listed for its own person alone, and for the host's terminal beside everybody's", async () => {
    const { theirs, mine, admin, sam, link, host } = await home();
    const listing: readonly (readonly [string, Record<string, unknown>])[] = [
      ["tasks", { action: "list" }],
      ["tasks", { action: "list", principalId: "operator" }],
      ["tasks", { action: "list", needs: ["approval", "review"] }],
      ["approvals", { action: "list" }],
      ["approvals", { action: "needs" }],
      ["approvals", { action: "history" }],
      ["artifacts", { includeDecided: true }],
      ["browser", { action: "list" }],
      ["permissions", { action: "grants" }],
      ["permissions", { action: "rules" }],
    ];
    const ids = (chats: Chats) => Object.values(chats);
    const holds = (answer: unknown, chats: Chats) => ids(chats).some((id) => JSON.stringify(answer).includes(id));
    for (const [command, payload] of listing) {
      const said = `${command} ${JSON.stringify(payload)}`;
      const [ofSam, ofAdmin, ofLink, ofHost] = [
        await sam.ask(command, payload),
        await admin.ask(command, payload),
        await link.ask(command, payload),
        await host.ask(command, payload),
      ];
      for (const answer of [ofSam, ofAdmin, ofLink, ofHost]) expect(answer, said).toMatchObject({ ok: true });
      expect(holds(ofSam, theirs), said).toBe(false);
      expect(holds(ofAdmin, mine), said).toBe(false);
      expect(holds(ofLink, mine), said).toBe(false);
      // Nothing is decided yet, so the history is empty for everyone.
      if (payload["action"] === "history") continue;
      expect(holds(ofSam, mine), said).toBe(true);
      expect(holds(ofAdmin, theirs), said).toBe(true);
      expect(holds(ofHost, theirs), said).toBe(true);
      if (!("principalId" in payload)) expect(holds(ofHost, mine), said).toBe(true);
    }
  });

  it("says of a notice what it says of one that is not there, in a chat of one's own", async () => {
    const { theirs, mine, sam } = await home();
    const from = (fromNoticeId: string) =>
      sam.ask("run", {
        approval: "client",
        prompt: "hi",
        principal: "operator",
        operationKey: "n",
        parentChatId: mine.approving,
        fromNoticeId,
      });
    expect(await from(theirs.noticeId)).toMatchObject({
      ok: false,
      error: { code: "NOT_FOUND", message: expect.stringContaining("Notice") },
    });
    expect(await from("none")).toMatchObject({ ok: false, error: { code: "NOT_FOUND", message: expect.stringContaining("Notice") } });
  });

  it("gives the ideas made from the main admin's chats to nobody else", async () => {
    const { admin, sam, host } = await home();
    expect(await sam.ask("ideas", { action: "list" })).toMatchObject({ ok: false, error: { code: "NOT_AUTHORIZED" } });
    expect(await admin.ask("ideas", { action: "list" })).toMatchObject({ ok: true });
    expect(await host.ask("ideas", { action: "list" })).toMatchObject({ ok: true });
  });

  it("closes only its own person's idle browser sessions", async () => {
    const { repositories, theirs, mine, sam } = await home();
    for (const { sessionId } of [theirs, mine])
      await repositories.browserHistory.setInactive({ sessionId, since: "2026-05-01T11:00:00.000Z" });
    expect(await sam.ask("browser", { action: "close", inactive: true })).toMatchObject({ ok: true, result: { closed: [mine.sessionId] } });
  });
});
