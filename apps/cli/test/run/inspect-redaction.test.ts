import { Socket } from "node:net";

import {
  INSPECT_EVENT_KINDS,
  INSPECT_EVENT_MAX_BYTES,
  InspectSnapshotSchema,
  IpcInspectSchema,
  PRIVATE_STATE_KEYS,
  type ModelPort,
  type ModelRequest,
} from "@tavi/contracts";
import { createIpcClient, type IpcClientInspectFrame } from "@tavi/runtime";
import { temporaryDirectories, waitFor } from "@tavi/test-support";
import { afterEach, describe, expect, it } from "vitest";

import { findLiveOwner, serve, type ServeHandle } from "../../src/server/serve.js";
import { fixtureRuntimeOptions } from "../support/serve-fixture.js";

/**
 * The inspector feed's promise, end to end: a turn against a stub model, with a canary planted in every text field a
 * turn has (mailbox text included, and the recognition hints a device would be sent: the device endpoint's own test
 * watches the feed while they are), and a watch on every kind. No frame carries a canary or a private-state key; each
 * parses strictly and fits its bound; a record the operator's view hides is never named; what the feed named resolves
 * to "not found" once forgotten; and the owner opens no connection of its own.
 */

const CANARY = "canary-redaction-5d1e";
/** A credential-shaped token: in the model's id and in a tool's error. */
const TOKEN = "sk-ant-api03-Zq7Xv3RbN9kLmP2sTt8YwA4cD6eF1gH5jK0uVxWzQ";

const directories = temporaryDirectories({ prefix: "tavi-redact-" });
const running: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const undo of running.splice(0).reverse()) await undo();
  directories.cleanup();
});

/** Each step: search memory for the canary and read a record that is not there (its error names the token), then reply. */
/** What the person asks, once per turn. */
const QUESTIONS = ["What is the office fern called?", "And the fern again?"];
/** Every message text the model was handed. */
const handed: string[] = [];
const stub: ModelPort = {
  async stream(request: ModelRequest) {
    handed.push(...request.messages.map((message) => message.text));
    const done = {
      attemptId: request.attemptId,
      status: "completed" as const,
      toolCalls: [],
      usage: { inputTokens: 40, outputTokens: 4 },
      providerMetadata: { note: CANARY },
      reasoning: [{ text: `thinking about ${CANARY}`, providerMetadata: { signature: CANARY } }],
    };
    if (request.purpose !== undefined && request.purpose !== "generation") return { ...done, text: `A chat ${CANARY}` };
    // A turn's first step, the person's question last asked with no answer since: call the tools; any later step: reply.
    const asked = request.messages.findLastIndex(
      (message) => message.role === "user" && QUESTIONS.some((question) => message.text.includes(question)),
    );
    if (asked >= 0 && request.messages.slice(asked + 1).every((message) => message.role !== "assistant"))
      return {
        ...done,
        text: "",
        finishReason: "tool-calls" as const,
        toolCalls: [
          { id: "t1", name: "memory.search", input: { query: `fern ${CANARY}` } },
          { id: "t2", name: "memory.get", input: { recordId: `mem-${TOKEN}` } },
          // A proposal of the model's own, its words planted too: on the feed as ids only.
          { id: "t3", name: "memory.propose", input: { kind: "fact", title: `Pot ${CANARY}`, body: `The fern's pot is blue. ${CANARY}` } },
        ],
      };
    return { ...done, text: `The fern is Gerald. ${CANARY}` };
  },
};

/** Every key of `value`, at any depth. */
function keysOf(value: unknown): string[] {
  if (value === null || typeof value !== "object") return [];
  return Object.entries(value).flatMap(([key, inner]) => [key, ...keysOf(inner)]);
}

async function startOwner(directory: string): Promise<ServeHandle> {
  const handle = await serve(
    fixtureRuntimeOptions(directory, { defaultModel: `fixture-${TOKEN}`, scheduleSweepEnabled: false }),
    { dataDirectory: directory, drainDeadlineMs: 2_000 },
    { stdout: () => {}, stderr: () => {}, isTty: false },
    { modelOverride: stub },
  );
  running.push(() => handle.shutdown("test cleanup"));
  return handle;
}

const ok = <T>(answer: { ok: boolean; result?: unknown; error?: unknown }): T => {
  if (!answer.ok) throw new Error(JSON.stringify(answer.error));
  return answer.result as T;
};

describe("the inspector feed carries no text", () => {
  it("shows a turn planted with canaries as ids and numbers only", async () => {
    // Every connection the process opens from here: the owner's own may only be its local sockets. `net.connect`
    // hands `connect` its arguments already normalised, as one array `[options, callback]`.
    const opened: unknown[] = [];
    const connect = Socket.prototype.connect;
    Socket.prototype.connect = function (this: Socket, ...args: unknown[]) {
      opened.push(Array.isArray(args[0]) ? args[0][0] : args[0]);
      return (connect as (...inner: unknown[]) => Socket).apply(this, args);
    } as typeof connect;
    // Every byte any socket writes, as written: the feed's frames are read off the wire, before a client's parser
    // could refuse or trim them.
    const written = new Map<Socket, string>();
    const write = Socket.prototype.write;
    Socket.prototype.write = function (this: Socket, chunk: unknown, ...rest: unknown[]) {
      const text = typeof chunk === "string" ? chunk : Buffer.from(chunk as Uint8Array).toString("utf8");
      written.set(this, (written.get(this) ?? "") + text);
      return (write as (...inner: unknown[]) => boolean).apply(this, [chunk, ...rest]);
    } as typeof write;
    running.push(async () => {
      Socket.prototype.connect = connect;
      Socket.prototype.write = write;
    });
    /** Each inspect frame written so far, as its line on the wire. */
    const wire = (): string[] =>
      [...written.values()].flatMap((text) => text.split("\n").filter((line) => line.startsWith('{"type":"inspect"')));

    const directory = directories.create();
    const handle = await startOwner(directory);
    const owner = await findLiveOwner(directory);
    if (owner === undefined) throw new Error("no owner");
    const client = await createIpcClient({ ...owner, maxAttempts: 1 });
    running.push(async () => client.close());
    const frames: IpcClientInspectFrame[] = [];
    client.onInspect((frame) => {
      frames.push(frame);
    });
    expect(ok<{ v: number }>(await client.request("inspect", { action: "watch", kinds: [...INSPECT_EVENT_KINDS] }, "watch")).v).toBe(1);

    // A record the operator sees, and a preference, each with the canary in every field.
    const fern = ok<{ recordId: string }>(
      await client.request(
        "memory",
        {
          action: "remember",
          kind: "fact",
          scope: "personal",
          title: `Fern ${CANARY}`,
          body: `The office fern is called Gerald. ${CANARY}`,
        },
        "remember-fern",
      ),
    );
    ok(
      await client.request(
        "memory",
        {
          action: "remember",
          kind: "preference",
          scope: "personal",
          title: `Tone ${CANARY}`,
          body: `Answer about the fern dryly. ${CANARY}`,
          preferenceKey: "reply.tone",
          preferenceValue: `dry ${CANARY}`,
        },
        "remember-tone",
      ),
    );

    // Recognition hints for a device: the workspace's own, and one the person taught as a memory, which turns may read.
    const settings = handle.runtime.store.asPort().repositories.workspaceSettings;
    await settings.set({
      workspaceId: "default",
      settings: { voiceHints: [{ phrase: `Zlatina ${CANARY}`, soundsLike: [`Slatina ${CANARY}`] }] },
      expectedRevision: (await settings.get("default")).revision,
      actor: "operator",
      now: new Date().toISOString(),
    });
    ok(
      await client.request(
        "memory",
        {
          action: "remember",
          kind: "preference",
          scope: "personal",
          title: `How Pirin is said ${CANARY}`,
          body: `Pirin is the dog. ${CANARY}`,
          preferenceKey: "voice.hint.pirin",
          preferenceValue: `Pirin ${CANARY}`,
        },
        "remember-hint",
      ),
    );

    // The first turn opens the chat; its own instructions and a preference of its own then carry the canary too.
    const first = ok<{ taskId: string }>(
      await client.request(
        "run",
        {
          prompt: `${QUESTIONS[0]} ${CANARY}`,
          workspaceId: "default",
          principal: "operator",
          operationKey: "redact-1",
          approval: "approve",
        },
        "run-1",
      ),
    );
    const taskId = first.taskId;
    const tasks = handle.runtime.store.asPort().repositories.tasks;
    /** The turn has ended: the task is no longer admitted or running, and its label has been sent. */
    const settled = async (): Promise<boolean> => {
      const status = (await tasks.get(taskId))?.status;
      return status !== undefined && status !== "admitted" && status !== "running";
    };
    await waitFor(settled, 20_000);
    await waitFor(() => frames.some((frame) => frame.event.kind === "label.changed" && frame.event.taskId === taskId), 20_000);
    ok(
      await client.request(
        "chat-context",
        { action: "set", taskId, text: `Mention the fern. ${CANARY}`, expectedRevision: 0 },
        "instructions",
      ),
    );
    const scratch = await handle.runtime.memory.remember({
      actor: { principalId: "operator", workspaceId: "default", runId: taskId, caller: "test", authority: "operator" },
      scope: { kind: "run_local", principalId: "operator", workspaceId: "default", runId: taskId },
      kind: "preference",
      title: `Scratch length ${CANARY}`,
      body: `Keep fern answers short in this chat. ${CANARY}`,
      preferenceKey: "reply.length",
      preference: { valueType: "string", value: `short ${CANARY}` },
      durable: true,
    });
    // A worker's result waiting in the chat's mailbox, read into the next turn.
    await handle.runtime.store.asPort().repositories.agentMailbox.insertEnvelope({
      messageId: "redact-result",
      protocolVersion: 1,
      workspaceId: "default",
      senderAgentId: "agent-w",
      senderTaskId: "task-w",
      recipientAgentId: taskId,
      recipientTaskId: taskId,
      kind: "result",
      createdAt: new Date().toISOString(),
      deliveryState: "pending",
      retentionState: "active",
      correlationId: "worker-result:task-w",
      content: `Worker done: the fern is Gerald. ${CANARY}`,
    });
    const before = frames.length;
    ok(
      await client.request(
        "reply",
        { workspaceId: "default", taskId, text: `${QUESTIONS[1]} ${CANARY}`, clientMessageId: "redact-2" },
        "reply-2",
      ),
    );
    // The second turn: what the feed sent from the reply on (a chat's runs share its task's id), its reply's own run
    // opened, its two calls, and its end.
    const ofSecond = (frame: IpcClientInspectFrame) => frames.indexOf(frame) >= before;
    await waitFor(
      () => frames.some((frame) => ofSecond(frame) && frame.event.kind === "task.seen" && frame.event.admissionKind === "reply"),
      20_000,
    );
    await waitFor(
      () => frames.filter((frame) => ofSecond(frame) && frame.event.kind === "model.call" && frame.event.state === "completed").length >= 2,
      20_000,
    );
    await waitFor(settled, 20_000);
    await waitFor(() => frames.some((frame) => ofSecond(frame) && frame.event.kind === "turn.context"));

    // What the feed sent: strict, bounded, with no canary, no token and no private state at any depth.
    const raw = wire();
    expect(raw.length).toBeGreaterThan(0);
    expect(raw.length).toBe(frames.length);
    for (const text of raw) {
      expect(IpcInspectSchema.safeParse(JSON.parse(text)).success, text).toBe(true);
      expect(Buffer.byteLength(JSON.stringify((JSON.parse(text) as { event: unknown }).event))).toBeLessThanOrEqual(
        INSPECT_EVENT_MAX_BYTES,
      );
      expect(text).not.toContain(CANARY);
      expect(text).not.toContain(TOKEN);
      expect(text).not.toContain("Gerald");
      for (const key of keysOf(JSON.parse(text))) expect(PRIVATE_STATE_KEYS as readonly string[], text).not.toContain(key);
    }
    // The second turn handed the model the mailbox's result (as a quoted message), and the feed never quoted it.
    expect(handed.some((text) => text.includes("Worker done: the fern is Gerald."))).toBe(true);
    const kinds = new Set(frames.map((frame) => frame.event.kind));
    for (const kind of ["task.seen", "turn.context", "model.call", "memory.used", "memory.proposed", "label.changed"] as const)
      expect(kinds, kind).toContain(kind);
    // The model's proposal was told, by the model, and its words were not.
    expect(frames.find((frame) => frame.event.kind === "memory.proposed")?.event).toMatchObject({ author: "model", origin: "tool" });
    // The model's credential-shaped id reached the feed, masked: the call is there, its token is not.
    const models = frames.flatMap((frame) => (frame.event.kind === "model.call" ? [frame.event.model] : []));
    expect(models.length).toBeGreaterThan(0);
    for (const model of models) {
      expect(model.startsWith("fixture-")).toBe(true);
      expect(model).not.toContain(TOKEN);
    }
    // The fern was named by id; the chat's own preference, which the operator's view hides, never was…
    expect(raw.join("\n")).toContain(fern.recordId);
    expect(raw.join("\n")).not.toContain(scratch.recordId);
    if (scratch.currentRevisionId !== undefined) expect(raw.join("\n")).not.toContain(scratch.currentRevisionId);
    // …though the turn used it: counted as hidden.
    const contexts = frames.filter(ofSecond).flatMap((frame) => (frame.event.kind === "turn.context" ? [frame.event] : []));
    // Turn 1 ran before the chat had a preference of its own, and hid nothing; turn 2 hid what it added.
    const firstHidden = frames
      .filter((frame) => !ofSecond(frame))
      .flatMap((frame) => (frame.event.kind === "turn.context" ? [frame.event.hidden] : []));
    expect(Math.max(...firstHidden)).toBe(0);
    expect(Math.max(...contexts.map((context) => context.hidden))).toBeGreaterThan(0);
    for (const context of contexts) expect(context.preferences.map((preference) => preference.key)).not.toContain("reply.length");

    // The snapshot keeps what the watched turns were given, and holds to the same: no canary, no token, strict.
    const taken = await client.request("inspect", { action: "snapshot", taskId }, "snapshot");
    const snapshot = InspectSnapshotSchema.parse(ok(taken));
    expect(snapshot.contexts.length).toBeGreaterThan(0);
    const shown = JSON.stringify(snapshot);
    for (const secret of [CANARY, TOKEN, "Gerald", scratch.recordId]) expect(shown).not.toContain(secret);

    // Forgotten, what the feed named resolves to nothing.
    ok(await client.request("memory", { action: "forget", recordId: fern.recordId }, "forget"));
    const gone = await client.request("memory", { action: "get", recordId: fern.recordId }, "get");
    expect(gone.ok).toBe(false);
    expect(gone.error).toMatchObject({ code: "NOT_FOUND" });
    // Nor does asking why the turn used what it did bring its words back.
    const why = await client.request("memory", { action: "why", taskId }, "why");
    expect(why.ok, JSON.stringify(why.error)).toBe(true);
    expect(JSON.stringify(why)).not.toContain("Gerald");

    // The only connections opened were to local sockets by path (this test's own client among them): no host, no port.
    expect(opened.length).toBeGreaterThan(0);
    for (const target of opened) {
      const options = (typeof target === "object" && target !== null ? target : {}) as { port?: unknown; path?: unknown };
      expect(typeof options.path, JSON.stringify(target)).toBe("string");
      expect(options.port, JSON.stringify(target)).toBeUndefined();
    }
  }, 60_000);
});
