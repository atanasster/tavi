import { mkdirSync } from "node:fs";
import { join } from "node:path";

import type { IpcCaller } from "@tavi/contracts";
import { temporaryDirectories } from "@tavi/test-support";
import { afterEach, describe, expect, it } from "vitest";

import { householdOf, SAM, withSam, type Asker, type OwnerOptions } from "../support/household.js";
import { fixturePromptPolicy } from "../support/prompt-policy.js";

const directories = temporaryDirectories({ prefix: "tavi-caller-state-" });
const running: (() => unknown)[] = [];
afterEach(async () => {
  for (const stop of running.splice(0).reverse()) await stop();
  directories.cleanup();
});

/** The main admin and Sam, each signed in on a page of the one bridge, and the bridge asking in nobody's name. */
async function home(options: OwnerOptions = {}) {
  const { owner, bridge, terminal, signIn, join } = await householdOf(directories.create(), running, { prepare: withSam, ...options });
  const [admin, sam] = [await signIn("Laptop"), await join("Sam")];
  const asking = (from: Asker, caller?: IpcCaller) => async (command: string, payload: Record<string, unknown>) =>
    await from.ask(command, payload, caller);
  return {
    repositories: owner.handle.runtime.store.asPort().repositories,
    admin: asking(bridge, admin.caller),
    sam: asking(bridge, sam.caller),
    bridge: asking(bridge),
    terminal: asking(terminal),
  };
}

type Asking = Awaited<ReturnType<typeof home>>["sam"];

const pdf = (word: string): Buffer => Buffer.from(`%PDF-1.4\n1 0 obj << /${word} >> endobj\ntrailer << >>\n%%EOF\n`, "latin1");
const HALF = 12;

/** One piece of an upload every page here gives the same id. */
const piece = (body: Buffer, from: number, to: number) => ({
  action: "upload",
  workspaceId: "default",
  uploadId: "upload-1",
  name: "letter.pdf",
  size: body.length,
  offset: from,
  data: body.subarray(from, to).toString("base64"),
});

const idOf = (answer: Awaited<ReturnType<Asking>>): string =>
  (answer.result as { attachment?: { artifactId: string } } | undefined)?.attachment?.artifactId ?? "";

type Repositories = Awaited<ReturnType<typeof home>>["repositories"];

/** A chat of Sam's, by its id. */
const chatOfSams = async (repositories: Repositories): Promise<string> => await chatOf(repositories, SAM, "sam");

/** A chat of `principalId`'s: `task-<name>`. */
async function chatOf(repositories: Repositories, principalId: string, name: string): Promise<string> {
  const { task } = await repositories.tasks.admit({
    prompt: fixturePromptPolicy,
    workspaceId: "default",
    principalId,
    operationKey: `chat-${name}`,
    kind: "start",
    intent: { prompt: "hi" },
    checkpointNamespace: "",
    origin: "ipc",
    now: "2026-03-01T00:00:00.000Z",
    newTaskId: `task-${name}`,
    newThreadId: `thread-${name}`,
    newAdmissionId: `admission-${name}`,
  });
  return task.taskId;
}

describe("what the owner keeps for a page", () => {
  it("keeps two people's uploads apart, under one id and at one time", async () => {
    const { repositories, admin, sam } = await home();
    const [theirs, mine] = [pdf("Admin"), pdf("Sam")];
    expect(await admin("artifacts", piece(theirs, 0, HALF))).toMatchObject({ ok: true, result: { received: HALF } });
    expect(await sam("artifacts", piece(mine, 0, HALF))).toMatchObject({ ok: true, result: { received: HALF } });
    const uploaded = [
      idOf(await admin("artifacts", piece(theirs, HALF, theirs.length))),
      idOf(await sam("artifacts", piece(mine, HALF, mine.length))),
    ];
    for (const [at, body] of [theirs, mine].entries())
      expect(Buffer.from((await repositories.artifacts.readArtifactBody(uploaded[at] ?? "")) ?? "")).toEqual(body);
  });

  it("knows whose an upload in no chat yet is", async () => {
    const { admin, sam, terminal } = await home();
    const [theirs, mine] = [pdf("Admin"), pdf("Sam")];
    const adminsId = idOf(await admin("artifacts", piece(theirs, 0, theirs.length)));
    const samsId = idOf(await sam("artifacts", piece(mine, 0, mine.length)));
    const looking = (artifactId: string) => ({ workspaceId: "default", artifactIds: [artifactId] });
    for (const [own, other, asker] of [
      [samsId, adminsId, sam],
      [adminsId, samsId, admin],
    ] as const) {
      expect(await asker("artifacts", looking(own))).toMatchObject({ ok: true, result: { rows: [{ artifactId: own }] } });
      expect(await asker("artifacts", looking(other))).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
      const attaching = { approval: "client", prompt: "Read it", principal: "operator", operationKey: "attach", workspaceId: "default" };
      expect(await asker("run", { ...attaching, attachments: [other] })).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
      const listed = await asker("artifacts", { workspaceId: "default", includeDecided: true });
      expect(JSON.stringify(listed)).toContain(own);
      expect(JSON.stringify(listed)).not.toContain(other);
    }
    expect(await terminal("artifacts", looking(samsId))).toMatchObject({ ok: true, result: { rows: [{ artifactId: samsId }] } });
  });

  it.each([
    ["subscription", "subscribe", {}],
    ["live view", "browser-live", { action: "watch", workspaceId: "default" }],
  ])("lets nobody end somebody else's %s, but the bridge any", async (_what, command, opening) => {
    const { repositories, admin, sam, bridge } = await home();
    const taskId = await chatOfSams(repositories);
    const following = async () => {
      const { subscriptionId } = (await sam(command, { ...opening, taskId })).result as { subscriptionId: string };
      return { subscriptionId };
    };
    const [one, two] = [await following(), await following()];
    expect(await admin("unsubscribe", one)).toMatchObject({ ok: true, result: { unsubscribed: false } });
    expect(await sam("unsubscribe", one)).toMatchObject({ ok: true, result: { unsubscribed: true } });
    expect(await bridge("unsubscribe", two)).toMatchObject({ ok: true, result: { unsubscribed: true } });
    expect(await sam("unsubscribe", two)).toMatchObject({ ok: true, result: { unsubscribed: false } });
  });

  it("takes a live view's credit from its own person, and from the bridge for a tab too slow for a frame", async () => {
    const { repositories, admin, sam, bridge } = await home();
    const taskId = await chatOfSams(repositories);
    const watching = await sam("browser-live", { action: "watch", workspaceId: "default", taskId });
    const { subscriptionId } = watching.result as { subscriptionId: string };
    const ack = { action: "ack", subscriptionId, seq: 0 };
    for (const action of [ack, { action: "unwatch", subscriptionId }])
      expect(await admin("browser-live", action), action.action).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
    for (const asker of [sam, bridge]) expect(await asker("browser-live", ack)).toMatchObject({ ok: true });
  });

  it("opens a folder only for whoever it was offered to", async () => {
    const root = directories.create();
    mkdirSync(join(root, "photos"));
    const { admin, sam } = await home({ prepare: (people) => withSam(people, "admin"), runtime: { fsRoots: [root] } });
    const offered = async (asker: Asking) =>
      ((await asker("browse", {})).result as { entries: { token: string }[] }).entries.map(({ token }) => ({ under: token }))[0] ?? {};
    const [admins, sams] = [await offered(admin), await offered(sam)];
    expect(await admin("browse", admins)).toMatchObject({ ok: true, result: { entries: [{ name: "photos" }] } });
    expect(await sam("browse", sams)).toMatchObject({ ok: true, result: { entries: [{ name: "photos" }] } });
    expect(await sam("browse", admins)).toMatchObject({ ok: false });
    expect(await admin("browse", sams)).toMatchObject({ ok: false });
  });

  it("remembers each person's pins, and the main admin's wherever they ask", async () => {
    const { admin, sam, terminal, repositories } = await home();
    await chatOfSams(repositories);
    await chatOf(repositories, "operator", "admin");
    const pinning = (id: string) => ({
      action: "mark",
      workspaceId: "default",
      places: [{ kind: "chat", id }],
      change: { pinned: true },
    });
    const pins = async (asker: Asking) =>
      ((await asker("tasks", { action: "list", workspaceId: "default", pinned: true })).result as { rows: { taskId: string }[] }).rows.map(
        ({ taskId }) => taskId,
      );
    await terminal("ui-preferences", pinning("task-admin"));
    expect(await pins(sam)).toEqual([]);
    await sam("ui-preferences", pinning("task-sam"));
    expect([await pins(sam), await pins(admin), await pins(terminal)]).toEqual([["task-sam"], ["task-admin"], ["task-admin"]]);
  });
});
