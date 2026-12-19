import type { ArtifactUploadAnswer, ReplyResult, RunResult } from "@tavi/contracts";
import { createFixtureModel } from "@tavi/test-support/fakes";
import { createIpcClient, type IpcClient } from "@tavi/runtime";
import { temporaryDirectories, waitFor } from "@tavi/test-support";
import { afterEach, describe, expect, it } from "vitest";

import type { CliIo } from "../../src/cli/io.js";
import { namedAttachments, photoFirstCalls } from "../../src/features/run/attachment-intake.js";
import { findLiveOwner, serve, type ServeHandle } from "../../src/server/serve.js";
import { fixtureServeOptions } from "../support/serve-fixture.js";

/**
 * A web UI message's attachments: a PDF uploaded with
 * `artifacts upload`, named by `run` or `reply`, reaches the model as the
 * line a channel attachment leaves, quoted apart from the person's words.
 */

const directories = temporaryDirectories();
const handles: ServeHandle[] = [];
const clients: IpcClient[] = [];

afterEach(async () => {
  while (clients.length > 0) clients.pop()?.close();
  while (handles.length > 0) await handles.pop()?.shutdown("test cleanup");
  directories.cleanup();
});

const quietIo: CliIo = { stdout: () => {}, stderr: () => {}, isTty: false };
const PDF = Buffer.from("%PDF-1.4\n1 0 obj << >> endobj\ntrailer << >>\n%%EOF\n", "latin1");

async function start(
  model = createFixtureModel({ turns: [{ text: "I see the form." }, { text: "And the second one." }] }),
  defaultModel?: string,
): Promise<{
  readonly client: IpcClient;
  readonly model: ReturnType<typeof createFixtureModel>;
  readonly handle: ServeHandle;
}> {
  const directory = directories.create("tavi-attach-");
  const handle = await serve(
    fixtureServeOptions(directory, { defaultConnectionId: "fixture-conn", ...(defaultModel === undefined ? {} : { defaultModel }) }),
    { dataDirectory: directory, drainDeadlineMs: 5_000 },
    quietIo,
    { modelOverride: model },
  );
  handles.push(handle);
  const owner = await findLiveOwner(directory);
  if (owner === undefined) throw new Error("serve did not publish discovery");
  const client = await createIpcClient(owner);
  clients.push(client);
  return { client, model, handle };
}

async function upload(client: IpcClient, name: string, bytes: Buffer = PDF): Promise<string> {
  const answer = await client.request(
    "artifacts",
    {
      action: "upload",
      workspaceId: "default",
      uploadId: `upload-${name.replace(/\W/g, "")}`,
      name,
      size: bytes.length,
      offset: 0,
      data: bytes.toString("base64"),
    },
    `upload-${name}`,
  );
  expect(answer.ok, JSON.stringify(answer.error)).toBe(true);
  const attachment = (answer.result as ArtifactUploadAnswer).attachment;
  if (attachment === undefined) throw new Error("no attachment");
  return attachment.artifactId;
}

/** The text of each message the model was sent on its `index`th call. */
function messagesOf(model: ReturnType<typeof createFixtureModel>, index: number): string[] {
  return (model.calls[index]?.messages ?? []).map((message) => JSON.stringify(message));
}

describe("attachments named by a message", () => {
  it("quotes a run's and a reply's uploaded PDF apart from the person's words", async () => {
    const { client, model } = await start();
    const first = await upload(client, "form.pdf");
    const started = await client.request(
      "run",
      {
        prompt: "fill this in for me",
        workspaceId: "default",
        principal: "operator",
        operationKey: "op-attach",
        approval: "approve",
        attachments: [first],
      },
      "run-attach",
      { timeoutMs: 15_000 },
    );
    expect(started.ok, JSON.stringify(started.error)).toBe(true);
    await waitFor(() => model.calls.length >= 1);
    const line = messagesOf(model, 0).find((message) => message.includes(`artifact ${first}`));
    expect(line).toContain("[Attachment form.pdf (application/pdf, ");
    expect(line).not.toContain("fill this in for me");

    const second = await upload(client, "second.pdf");
    const run = started.result as RunResult;
    const replied = await client.request(
      "reply",
      { workspaceId: "default", taskId: run.taskId, text: "and this one", clientMessageId: "m-attach", attachments: [second] },
      "reply-attach",
      { timeoutMs: 15_000 },
    );
    expect(replied.ok, JSON.stringify(replied.error)).toBe(true);
    expect((replied.result as ReplyResult).duplicate).toBe(false);
    await waitFor(() => model.calls.length >= 2);
    const quoted = messagesOf(model, 1).find((message) => message.includes(`artifact ${second}`));
    expect(quoted).toContain("[Attachment second.pdf");
    expect(quoted).not.toContain("and this one");
    // Each message's files are kept by name beside its prompt and with its saved turn, so a chat read back shows them (UI-36).
    const record = await client.request("tasks", { taskId: run.taskId }, "record-attach");
    const intents = ((record.result as { admissions?: { intent?: { prompt?: string; files?: string[] } }[] }).admissions ?? []).map(
      (admission) => admission.intent,
    );
    expect(intents).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ prompt: "fill this in for me", files: ["form.pdf"] }),
        expect.objectContaining({ prompt: "and this one", files: ["second.pdf"] }),
      ]),
    );
    let reads = 0;
    const savedTurns = async (): Promise<readonly { readonly prompt?: string; readonly files?: readonly string[] }[]> => {
      reads += 1;
      const page = await client.request(
        "tasks",
        { action: "transcript", taskId: run.taskId, workspaceId: "default" },
        `transcript-${reads}`,
      );
      return ((page.result as { entries?: { turn: { prompt?: string; files?: string[] } }[] } | undefined)?.entries ?? []).map(
        (entry) => entry.turn,
      );
    };
    await waitFor(async () => (await savedTurns()).length === 2);
    const saved = await savedTurns();
    expect(saved.map((turn) => [turn.prompt, turn.files])).toEqual([
      ["fill this in for me", ["form.pdf"]],
      ["and this one", ["second.pdf"]],
    ]);
  }, 30_000);

  it("refuses an id that is not an upload of the workspace, and a steer with files", async () => {
    const { client } = await start();
    const refused = await client.request(
      "run",
      {
        prompt: "read it",
        workspaceId: "default",
        principal: "operator",
        operationKey: "op-bad",
        approval: "approve",
        attachments: ["art-not-there"],
      },
      "run-bad",
    );
    expect(refused).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
    const id = await upload(client, "form.pdf");
    const steered = await client.request(
      "reply",
      { workspaceId: "default", conversationId: "op-none", text: "look", clientMessageId: "m-steer", intent: "steer", attachments: [id] },
      "reply-steer",
    );
    expect(steered).toMatchObject({ ok: false, error: { code: "INVALID_INPUT" } });
  }, 30_000);

  it("erases a chat's uploaded PDF with the turn that named it", async () => {
    const { client, model, handle } = await start();
    const id = await upload(client, "form.pdf");
    const started = await client.request(
      "run",
      {
        prompt: "read this",
        workspaceId: "default",
        principal: "operator",
        operationKey: "op-erase",
        approval: "approve",
        attachments: [id],
      },
      "run-erase",
      { timeoutMs: 15_000 },
    );
    expect(started.ok, JSON.stringify(started.error)).toBe(true);
    await waitFor(() => model.calls.length >= 1);
    const taskId = (started.result as RunResult).taskId;
    const artifacts = handle.runtime.store.asPort().repositories.artifacts;
    expect((await artifacts.getArtifact(id))?.runId).toBe(taskId);
    await waitFor(
      async () =>
        (
          await client.request(
            "chat-context",
            { action: "forget", workspaceId: "default", taskId, before: new Date(Date.now() + 60_000).toISOString() },
            `forget-${Date.now()}`,
          )
        ).ok,
    );
    expect(await artifacts.getArtifact(id)).toBeUndefined();
  }, 30_000);

  it("names only an approved, untrusted PDF, video, GIF or audio upload of the workspace, each once", async () => {
    const kept = {
      artifactId: "art-up-1",
      workspaceId: "default",
      contentType: "application/pdf",
      reviewState: "approved",
      untrusted: true,
      byteSize: 2048,
      fileName: "form.pdf",
      label: { integrity: "untrusted", sources: ["attachment"], principals: [], confidentiality: "public", refs: [] },
    };
    const records: Record<string, unknown> = {
      "art-up-1": kept,
      "art-other": { ...kept, artifactId: "art-other", workspaceId: "elsewhere" },
      "art-text": { ...kept, artifactId: "art-text", contentType: "text/plain" },
      "art-pending": { ...kept, artifactId: "art-pending", reviewState: "pending" },
      "art-preview": { ...kept, artifactId: "art-preview", purpose: "thumbnail" },
      "art-trusted": { ...kept, artifactId: "art-trusted", untrusted: undefined },
      "art-web": { ...kept, artifactId: "art-web", label: { ...kept.label, sources: ["web"] } },
      "art-clip": { ...kept, artifactId: "art-clip", contentType: "video/mp4", fileName: "clip.mp4", byteSize: 4096 },
      "art-mkv": { ...kept, artifactId: "art-mkv", contentType: "video/x-matroska" },
      "art-voice": { ...kept, artifactId: "art-voice", contentType: "audio/ogg", fileName: "voice.ogg", byteSize: 4096 },
    };
    const store = { getArtifact: async (id: string) => records[id] } as unknown as Parameters<typeof namedAttachments>[0];
    expect((await namedAttachments(store, "default", ["art-up-1"]))[0]?.line).toBe(
      "[Attachment form.pdf (application/pdf, 2 KB): artifact art-up-1, untrusted content from the sender]",
    );
    // A video upload is named as a PDF is; a type the upload never takes is not.
    expect((await namedAttachments(store, "default", ["art-clip"]))[0]?.line).toBe(
      "[Attachment clip.mp4 (video/mp4, 4 KB): artifact art-clip, untrusted content from the sender]",
    );
    // An audio upload says which tool reads what is said in it.
    expect((await namedAttachments(store, "default", ["art-voice"]))[0]?.line).toContain("audio.transcribe");
    for (const id of ["art-mkv", "art-other", "art-text", "art-pending", "art-preview", "art-trusted", "art-web", "art-missing"])
      await expect(namedAttachments(store, "default", [id])).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(namedAttachments(store, "default", ["art-up-1", "art-up-1"])).rejects.toMatchObject({ code: "INVALID_INPUT" });
  });
});

describe("a message's photos, looked at before its first model step", () => {
  const record = (artifactId: string, contentType: string, workspaceId = "default") => ({ artifactId, contentType, workspaceId });
  const records: Record<string, unknown> = {
    "art-photo-1": record("art-photo-1", "image/jpeg"),
    "art-photo-2": record("art-photo-2", "image/png"),
    "art-photo-3": record("art-photo-3", "image/webp"),
    "art-pdf": record("art-pdf", "application/pdf"),
    "art-elsewhere": record("art-elsewhere", "image/jpeg", "elsewhere"),
  };
  const store = { getArtifact: async (id: string) => records[id] } as unknown as Parameters<typeof photoFirstCalls>[0];

  it("names the first two photos of the workspace, in order, whatever the chat's model reads", async () => {
    const calls = await photoFirstCalls(store, "default", ["art-pdf", "art-elsewhere", "art-photo-1", "art-photo-2", "art-photo-3"]);
    expect(calls).toEqual([
      { tool: "artifacts.view_image", input: { artifactId: "art-photo-1" } },
      { tool: "artifacts.view_image", input: { artifactId: "art-photo-2" } },
    ]);
  });

  it("names none without a photo", async () => {
    expect(await photoFirstCalls(store, "default", ["art-pdf"])).toEqual([]);
    expect(await photoFirstCalls(store, "default", undefined)).toEqual([]);
  });
});

describe("a web UI message's photo", () => {
  /** A 1×1 PNG. */
  const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");

  it("is looked at before the first model step when the chat's model reads images: one request already holds it", async () => {
    const { client, model } = await start(createFixtureModel({ turns: [{ text: "A red dot." }] }), "qwen3.5-2b");
    const photo = await upload(client, "dot.png", PNG);
    const started = await client.request(
      "run",
      {
        prompt: "what is this?",
        workspaceId: "default",
        principal: "operator",
        operationKey: "op-photo",
        approval: "approve",
        attachments: [photo],
      },
      "run-photo",
      { timeoutMs: 15_000 },
    );
    expect(started.ok, JSON.stringify(started.error)).toBe(true);
    await waitFor(() => model.calls.length >= 1);
    const looked = model.calls[0]?.messages.find(
      (message) => message.role === "tool" && JSON.stringify(message).includes("artifacts.view_image"),
    );
    expect(JSON.stringify(looked)).toContain(photo);
  }, 30_000);

  it("is looked at for a model that reads no images too, which is told why it is not shown when nothing can describe it", async () => {
    const { client, model } = await start(createFixtureModel({ turns: [{ text: "Let me see." }] }));
    const photo = await upload(client, "dot.png", PNG);
    await client.request(
      "run",
      {
        prompt: "what is this?",
        workspaceId: "default",
        principal: "operator",
        operationKey: "op-text",
        approval: "approve",
        attachments: [photo],
      },
      "run-text",
      { timeoutMs: 15_000 },
    );
    await waitFor(() => model.calls.length >= 1);
    const result = model.calls[0]?.messages.find((message) => message.role === "tool")?.toolResults?.[0]?.output as
      | Record<string, unknown>
      | undefined;
    expect(String(result?.["image"])).toMatch(/^not shown: this chat's model does not read images, and no bound model reads images/u);
    expect(result).not.toHaveProperty("taviMedia");
  }, 30_000);
});
