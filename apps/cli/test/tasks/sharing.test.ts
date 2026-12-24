import { EVERYONE_AT_HOME, type ChatPeopleAnswer } from "@tavi/contracts";
import { temporaryDirectories, waitFor } from "@tavi/test-support";
import { afterEach, describe, expect, it } from "vitest";

import { SAM } from "../support/household.js";
import { twoPeople } from "../support/two-people.js";

/** Sharing a chat with the others at home, taking it back, and leaving one. */

const directories = temporaryDirectories({ prefix: "tavi-sharing-" });
const running: (() => unknown)[] = [];
afterEach(async () => {
  for (const stop of running.splice(0).reverse()) await stop();
  directories.cleanup();
});

/** A home of two, and a chat of the main admin's in which nothing is under way. */
async function home() {
  const household = await twoPeople(directories.create(), running);
  const { admin, repositories, theirs } = household;
  const chat = theirs.approving;
  await admin.ask("approve", { taskId: chat, expectedSteps: 1, verdict: "approve" });
  await waitFor(async () => (await repositories.tasks.get(chat))?.status === "completed");
  return { ...household, chat };
}
type Asker = Awaited<ReturnType<typeof home>>["sam"];

const people = async (asker: Asker, payload: Record<string, unknown>): Promise<ChatPeopleAnswer> => {
  const answer = await asker.ask("tasks", payload);
  expect(answer).toMatchObject({ ok: true });
  return answer.result as ChatPeopleAnswer;
};
const reads = async (asker: Asker, taskId: string): Promise<boolean> => (await asker.ask("tasks", { action: "transcript", taskId })).ok;

describe("sharing a chat", () => {
  it("opens it to whom its person adds, by name or everyone at home, until it is taken back", async () => {
    const { admin, sam, chat, repositories } = await home();
    // Whoever only writes on a channel, or was taken out, is the admins' to know of.
    const contact = { workspaceId: "default", principalId: "p-uncle", name: "Uncle", role: "member", now: "2026-03-01T00:00:00.000Z" };
    await repositories.people.add({ ...contact, role: "member", state: "no-sign-in" });
    await repositories.people.add({ ...contact, principalId: "p-gone", name: "Gone", role: "member", state: "active" });
    await repositories.people.update({ workspaceId: "default", principalId: "p-gone" }, { state: "removed", removedAt: contact.now });
    const names = await people(sam, { action: "members" });
    expect(names).toEqual({
      people: [expect.objectContaining({ principalId: "operator", name: "Admin" }), { principalId: SAM, name: "Sam" }],
    });
    expect(await reads(sam, chat)).toBe(false);
    expect((await people(admin, { action: "share", taskId: chat, with: [SAM] })).chat).toEqual({
      taskId: chat,
      principalId: "operator",
      members: [SAM],
    });
    expect(await reads(sam, chat)).toBe(true);
    expect((await people(sam, { action: "members", taskId: chat })).chat?.principalId).toBe("operator");
    expect((await people(admin, { action: "share", taskId: chat, with: [EVERYONE_AT_HOME, SAM] })).chat?.members).toEqual([
      SAM,
      EVERYONE_AT_HOME,
    ]);
    expect((await people(admin, { action: "unshare", taskId: chat, from: [SAM] })).chat?.members).toEqual([EVERYONE_AT_HOME]);
    expect(await reads(sam, chat)).toBe(true);
    // Everyone at home is whom its person says, so nobody of them takes themselves out.
    expect(await sam.ask("tasks", { action: "leave", taskId: chat })).toMatchObject({
      ok: false,
      error: { i18n: { key: "error.share.withEveryone" } },
    });
    expect((await people(admin, { action: "unshare", taskId: chat })).chat?.members).toEqual([]);
    expect(await reads(sam, chat)).toBe(false);
  });

  it("shows whoever is taken out, or leaves, no more of it", async () => {
    const { admin, sam, chat } = await home();
    const follow = async () => {
      const { result } = await sam.ask("subscribe", { taskId: chat });
      return (result as { readonly subscriptionId: string }).subscriptionId;
    };
    const follows = async (subscriptionId: string) => (await sam.ask("unsubscribe", { subscriptionId })).result;
    await people(admin, { action: "share", taskId: chat, with: [SAM] });
    const followed = await follow();
    await people(admin, { action: "unshare", taskId: chat });
    expect(await follows(followed)).toEqual({ unsubscribed: false });
    await people(admin, { action: "share", taskId: chat, with: [SAM] });
    const again = await follow();
    // Whoever leaves is told no more of the chat than anybody else.
    expect((await people(sam, { action: "leave", taskId: chat })).chat).toBeUndefined();
    expect(await follows(again)).toEqual({ unsubscribed: false });
    expect(await reads(sam, chat)).toBe(false);
    expect((await people(admin, { action: "members", taskId: chat })).chat?.members).toEqual([]);
  });

  it("is refused for Home, a chat of somebody else's, one Tavi is at work in, and with nobody", async () => {
    const { admin, sam, host, theirs, mine, chat, repositories, runtime } = await home();
    const share = async (asker: Asker, taskId: string, whom: string) =>
      (await asker.ask("tasks", { action: "share", taskId, with: [whom] })).error?.i18n?.key;
    await runtime.workflow?.admit({
      context: { workspaceId: "default", principalId: "operator", runId: "pending-admission", caller: "test" },
      operationKey: "home",
      kind: "start",
      prompt: "browse home",
      chatKind: "home",
      origin: "web",
    });
    const homeId = (await repositories.tasks.homeOf("default", "operator")) ?? "";
    expect(await share(admin, homeId, SAM)).toBe("error.share.home");
    expect(await share(admin, theirs.reviewing, SAM)).toBe("error.share.busy");
    expect(await share(admin, chat, "p-nobody")).toBe("error.share.nobody");
    expect(await share(admin, chat, "operator")).toBe("error.share.nobody");
    expect(await share(sam, chat, SAM)).toBe("error.task.notFound");
    // The terminal reaches every chat, and still shares none for its person.
    expect(await share(host, mine.approving, "operator")).toBe("error.task.onlyItsPerson");
    expect((await admin.ask("tasks", { action: "leave", taskId: chat })).error?.i18n?.key).toBe("error.share.ownChat");
    await people(admin, { action: "share", taskId: chat, with: [SAM] });
    expect(await share(sam, chat, EVERYONE_AT_HOME)).toBe("error.task.onlyItsPerson");
    expect((await sam.ask("tasks", { action: "unshare", taskId: chat })).error?.i18n?.key).toBe("error.task.onlyItsPerson");
    expect((await repositories.tasks.get(chat))?.members).toEqual([SAM]);
  });

  it("is over with the hub: there is nobody to share with, and what is shared can still be taken back", async () => {
    const { admin, host, chat, repositories } = await home();
    await people(admin, { action: "share", taskId: chat, with: [SAM] });
    expect(await host.ask("hub", { action: "off" })).toMatchObject({ ok: true });
    expect((await host.ask("tasks", { action: "share", taskId: chat, with: [EVERYONE_AT_HOME] })).error?.i18n?.key).toBe(
      "error.share.nobody",
    );
    await people(host, { action: "unshare", taskId: chat });
    expect((await repositories.tasks.get(chat))?.members).toBeUndefined();
  });

  it("leaves a chat to the people in it when its person is taken out, and still says who that was", async () => {
    const { admin, sam, host, mine, repositories } = await home();
    await sam.ask("approve", { taskId: mine.approving, expectedSteps: 1, verdict: "approve" });
    await waitFor(async () => (await repositories.tasks.get(mine.approving))?.status === "completed");
    await people(sam, { action: "share", taskId: mine.approving, with: [EVERYONE_AT_HOME] });
    expect(await host.ask("people", { action: "remove", personId: SAM })).toMatchObject({ ok: true });
    const answer = await people(admin, { action: "members", taskId: mine.approving });
    expect(answer.chat).toMatchObject({ principalId: "operator", members: [EVERYONE_AT_HOME] });
    expect(answer.people).toContainEqual({ principalId: SAM, name: "Sam", away: true });
    const { entries } = (await admin.ask("tasks", { action: "transcript", taskId: mine.approving })).result as {
      readonly entries: readonly { readonly askedBy?: string }[];
    };
    expect(entries[0]?.askedBy).toBe(SAM);
    expect(await reads(admin, mine.reviewing)).toBe(false);
  });
});
