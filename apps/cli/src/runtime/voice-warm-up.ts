import { existsSync } from "node:fs";
import { readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { z } from "zod";

import {
  ModelToolDescriptorSchema,
  systemText,
  type InvocationContext,
  type ModelPort,
  type ModelRequest,
  type ModelToolDescriptor,
  type ModelTarget,
} from "@tavi/contracts";
import { errorMessage } from "@tavi/contracts/util";
import { makePrivateDirectory } from "@tavi/node-kit";

/**
 * What a spoken turn's first model call opened with, kept in the data directory so the next start's warm-up sends
 * the same system text and tools. A model server renders tools into the prompt (before the system text in some
 * chat templates, after it in others), so a warm-up with no tools, or with the bare system prompt and none of the
 * turn's runtime facts, would cache almost nothing the turn reuses.
 */
export const VOICE_PREFIX_FILE = "voice-prefix.json";

export interface VoicePrefix {
  readonly workspaceId: string;
  readonly connectionId: string;
  readonly model: string;
  /** The request's system text (`systemText`): the voice prompt and its runtime facts. */
  readonly system: string;
  readonly tools: readonly ModelToolDescriptor[];
}

const VoicePrefixSchema = z.object({
  workspaceId: z.string(),
  connectionId: z.string(),
  model: z.string(),
  system: z.string(),
  tools: z.array(ModelToolDescriptorSchema),
});

/** The call a spoken turn's reply was written by (one that asked for no tool), and the reply: what the next turn's first call repeats. */
interface SpokenReplyCall {
  readonly request: ModelRequest;
  readonly context: InvocationContext;
  readonly text: string;
}

/** Where the recorder keeps the last spoken reply's call, in memory: a restart forgets it, and the first turn after has none. */
export interface SpokenReplyHolder {
  last: SpokenReplyCall | undefined;
}

/** Where a prefix is kept, and whether what it is of is still there. */
interface PrefixFolder {
  readonly folder: string;
  readonly stillThere: () => boolean;
}

/**
 * `models`, recording each spoken turn's first call (`chat-step1`) as the next warm-up's prefix: written to
 * `directory` when it changed, one write at a time, a failure only reported. A first call is a spoken turn's when
 * `isSpoken` says so of its context (Home's, on a device owner): a schedule's run or a channel's turn opens with
 * other tools, which no spoken turn shares. It is decided beside the call, which never waits for it. With
 * `replies`, the call that wrote a spoken turn's reply is kept there too (`speculativePrefill`). `deviceFolder` names
 * where the prefix of a device's own chat is kept, for one whose turns open with a list of its own, and tells whether
 * that device is still there: one taken out meanwhile gets no folder again.
 */
export function recordingVoicePrefix<Port extends Pick<ModelPort, "stream">>(
  models: Port,
  directory: string,
  isSpoken: (context: InvocationContext) => Promise<boolean>,
  onDiagnostic?: (message: string, fields?: Record<string, unknown>) => void,
  replies?: SpokenReplyHolder,
  deviceFolder?: (context: InvocationContext) => Promise<PrefixFolder | undefined>,
): Port {
  const last = new Map<string, string>();
  let writing: Promise<void> = Promise.resolve();
  const record = ({ folder, stillThere }: PrefixFolder, prefix: VoicePrefix): void => {
    const text = JSON.stringify(prefix);
    const path = join(folder, VOICE_PREFIX_FILE);
    // Another device under the id of one taken out begins with nothing kept.
    if (text === last.get(folder) && existsSync(path)) return;
    last.set(folder, text);
    writing = writing
      .then(async () => {
        if (!stillThere()) return;
        if (folder !== directory) makePrivateDirectory(folder);
        await writeFile(`${path}.tmp`, text, { mode: 0o600 });
        await rename(`${path}.tmp`, path);
      })
      .catch((error: unknown) => onDiagnostic?.("the voice warm-up prefix could not be saved", { error: errorMessage(error) }));
  };
  return {
    ...models,
    stream: async (request, options) => {
      const context = options.context;
      if (options.site === "chat-step1" && context !== undefined)
        void isSpoken(context)
          .then(async (spoken) => (spoken ? { folder: directory, stillThere: () => true } : await deviceFolder?.(context)))
          .then(
            (folder) => {
              if (folder !== undefined)
                record(folder, {
                  workspaceId: context.workspaceId,
                  connectionId: request.connectionId,
                  model: request.model,
                  system: systemText(request.messages),
                  tools: request.tools,
                });
            },
            (error: unknown) => onDiagnostic?.("the voice warm-up prefix could not be saved", { error: errorMessage(error) }),
          );
      const outcome = await models.stream(request, options);
      // The reply: a turn's own step that completed asking for no tool. A fold's summary, a warm-up or a prefill,
      // made under Home's context too, is not one.
      if (
        replies !== undefined &&
        context !== undefined &&
        (options.site === "chat-step1" || options.site === "chat-stepN" || options.site === "final-step") &&
        outcome.status === "completed" &&
        outcome.toolCalls.length === 0
      )
        void isSpoken(context).then(
          (spoken) => {
            if (spoken) replies.last = { request, context, text: outcome.text };
          },
          () => {},
        );
      return outcome;
    },
  };
}

/**
 * Prompt evaluation started on a partial transcript (`device partial`), so the turn the final transcript starts
 * finds most of its prompt in the model server's cache: the last spoken reply's call, the reply, and the words
 * heard so far as the next question. One at a time, never held by the model scheduler (`prefill`): the person is
 * speaking now, and a turn sent behind it on a one-slot server reuses what it read. Its one-token answer is
 * dropped. Answers whether one was started: not when no spoken reply is known yet in `workspaceId`, or one is
 * still running. `heard` gives the reply as the person heard it when they talked over it, as the next turn reads it.
 */
export function speculativePrefill(deps: {
  readonly models: Pick<ModelPort, "stream">;
  readonly replies: SpokenReplyHolder;
  readonly now: () => string;
  readonly newId: () => string;
  /** Ends a prefill still running: the owner is shutting down. */
  readonly signal: AbortSignal;
  readonly onDiagnostic?: (message: string, fields?: Record<string, unknown>) => void;
}): (workspaceId: string, text: string, heard?: (taskId: string, messageId: string) => string | undefined) => boolean {
  let running = false;
  return (workspaceId, text, heard) => {
    const last = deps.replies.last;
    if (running || deps.signal.aborted || last === undefined || last.context.workspaceId !== workspaceId) return false;
    running = true;
    const attemptId = `prefill-${deps.newId()}`;
    const at = deps.now();
    const { request } = last;
    void deps.models
      .stream(
        {
          ...request,
          runId: attemptId,
          attemptId,
          attemptNumber: 1,
          maxOutputTokens: 1,
          messages: [
            // A step's own facts are sent once, with its call: the next turn's history no longer carries them.
            // A reply talked over is read as heard, each of its messages, as the next turn rewrites them by id.
            ...request.messages.map(({ trailer: _trailer, ...message }) =>
              message.role === "assistant" ? { ...message, text: heard?.(last.context.runId, message.id) ?? message.text } : message,
            ),
            {
              id: `${attemptId}-assistant`,
              role: "assistant",
              text: heard?.(last.context.runId, `assistant-${request.attemptId}`) ?? last.text,
              createdAt: at,
            },
            { id: `${attemptId}-user`, role: "user", text, createdAt: at },
          ],
        },
        {
          signal: deps.signal,
          onEvent: () => {},
          context: { workspaceId, principalId: last.context.principalId, runId: attemptId, caller: "voice-prefill" },
          site: "prefill",
        },
      )
      .catch((error: unknown) => deps.onDiagnostic?.("the speculative prefill call failed", { error: errorMessage(error) }))
      .finally(() => {
        running = false;
      });
    return true;
  };
}

/** The prefix the last spoken turn opened with, from `directory`; undefined when none was kept or it cannot be read. */
export async function readVoicePrefix(directory: string): Promise<VoicePrefix | undefined> {
  try {
    const parsed = VoicePrefixSchema.safeParse(JSON.parse(await readFile(join(directory, VOICE_PREFIX_FILE), "utf8")));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

/**
 * A device owner's one call at start (`serve --profile device`): the model server loads its model, and its prompt
 * cache holds the system prompt a spoken turn begins with, so the first thing said after a boot does not wait for
 * either. It runs at background priority (`warm-up`), so a turn that starts first takes the model from it, and its
 * one-token answer is dropped.
 */
export interface VoiceWarmUpDependencies {
  readonly models: Pick<ModelPort, "stream">;
  /** The model a Home chat runs on now; undefined while none is set up. */
  readonly target: () => Promise<ModelTarget | undefined>;
  /** The system prompt a Home chat runs under: the workspace's own, else the voice preset. */
  readonly systemPrompt: () => Promise<string>;
  /**
   * What the last spoken turn opened with (`readVoicePrefix`): its system text and tools are sent instead, when it
   * was this workspace's, on the same model, so the cache holds what the next turn starts with.
   */
  readonly lastPrefix?: () => Promise<VoicePrefix | undefined>;
  readonly workspaceId: string;
  readonly principalId: string;
  readonly now: () => string;
  readonly newId: () => string;
  readonly onDiagnostic?: (message: string, fields?: Record<string, unknown>) => void;
}

/** The warm-up call of each device whose prefix is kept in one of `folders`: none for a device with nothing kept of this model. */
export async function warmDevicePrompts(
  deps: Omit<VoiceWarmUpDependencies, "lastPrefix" | "systemPrompt">,
  folders: readonly string[],
  signal: AbortSignal,
): Promise<number> {
  let warmed = 0;
  for (const folder of folders) {
    const kept = await readVoicePrefix(folder);
    const target = await deps.target().catch(() => undefined);
    if (signal.aborted) break;
    if (kept === undefined || !isFor(kept, deps.workspaceId, target)) continue;
    const result = await warmVoicePrompt({ ...deps, systemPrompt: async () => kept.system, lastPrefix: async () => kept }, signal);
    if (result === "warmed") warmed += 1;
  }
  return warmed;
}

const isFor = (kept: VoicePrefix, workspaceId: string, target: ModelTarget | undefined): boolean =>
  kept.workspaceId === workspaceId && kept.connectionId === target?.connectionId && kept.model === target.model;

/** Makes the warm-up call; what it says is never used, and a failure is only reported. */
export async function warmVoicePrompt(deps: VoiceWarmUpDependencies, signal: AbortSignal): Promise<"warmed" | "skipped" | "failed"> {
  try {
    const target = await deps.target();
    if (target === undefined || signal.aborted) return "skipped";
    const kept = await deps.lastPrefix?.();
    const prefix = kept !== undefined && isFor(kept, deps.workspaceId, target) ? kept : undefined;
    const system = prefix?.system ?? (await deps.systemPrompt());
    const attemptId = `warm-up-${deps.newId()}`;
    const at = deps.now();
    const context: InvocationContext = {
      workspaceId: deps.workspaceId,
      principalId: deps.principalId,
      runId: attemptId,
      caller: "voice-warm-up",
    };
    const outcome = await deps.models.stream(
      {
        connectionId: target.connectionId,
        model: target.model,
        runId: attemptId,
        attemptId,
        attemptNumber: 1,
        maxOutputTokens: 1,
        messages: [
          { id: `${attemptId}-system`, role: "system", text: system, createdAt: at },
          { id: `${attemptId}-user`, role: "user", text: "Hello.", createdAt: at },
        ],
        tools: [...(prefix?.tools ?? [])],
      },
      {
        // No deadline of its own: the connection's first-byte and idle timeouts bound it once it is sent.
        signal,
        onEvent: () => {},
        context,
        site: "warm-up",
      },
    );
    if (outcome.status === "completed") return "warmed";
    if (signal.aborted) return "skipped";
    deps.onDiagnostic?.("the voice warm-up call did not complete", { status: outcome.status });
    return "failed";
  } catch (error) {
    if (signal.aborted) return "skipped";
    deps.onDiagnostic?.("the voice warm-up call failed", { error: errorMessage(error) });
    return "failed";
  }
}
