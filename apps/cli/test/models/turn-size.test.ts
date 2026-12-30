import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  ATTENDED_TASK_POLICY,
  TOOL_PROFILES,
  TURN_REPLY_TOKENS,
  TURN_SIZES,
  UNATTENDED_TASK_POLICY,
  type CompactToolForm,
  type TaskExecutionPolicy,
  type TaskOrigin,
  type ToolProfile,
} from "@tavi/contracts";
import { promptTextChars } from "@tavi/agent-host/openai-stream-compat";
import { turnSizedProbe } from "@tavi/runtime";
import { temporaryDirectories } from "@tavi/test-support";
import { startOpenAiStub } from "@tavi/test-support/openai-stub";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { composeTaviRuntime } from "../../src/runtime/composition.js";
import { fixtureRuntimeOptions } from "../support/serve-fixture.js";

/**
 * How much of a model's context a chat's first request takes, measured on the request itself: `TURN_SIZES`, which a
 * model test holds a local server to, and every figure the docs and the app give a person setting one up.
 */

const root = resolve(fileURLToPath(new URL("../../../..", import.meta.url)));
const directories = temporaryDirectories({ prefix: "tavi-turn-size-" });
const measured = {} as Record<ToolProfile, { readonly tools: number; readonly text: number }>;
/** Every built-in tool that has a shorter form for the compact tool set, by id. */
const compactForms = new Map<string, { readonly form: CompactToolForm; readonly schema: string }>();

/**
 * The characters of the tools and of the text a chat's first request sends under `toolProfile`, over the wire; absent,
 * what a chat on a model on this computer has by itself.
 */
async function firstRequest(
  toolProfile: ToolProfile | undefined,
  started: { readonly origin: TaskOrigin; readonly executionPolicy: TaskExecutionPolicy } = {
    origin: "ipc",
    executionPolicy: ATTENDED_TASK_POLICY,
  },
): Promise<{ readonly tools: number; readonly text: number }> {
  const stub = await startOpenAiStub();
  try {
    const runtime = await composeTaviRuntime(
      fixtureRuntimeOptions(directories.create(), {
        scheduleSweepEnabled: false,
        ...(toolProfile === undefined ? {} : { toolProfile }),
        providers: [{ connectionId: "local", kind: "openai-compatible", baseUrl: stub.baseUrl, credentialRef: "local.key" }],
        credentials: { "local.key": { value: "none" } },
        defaultConnectionId: "local",
        defaultModel: "m1",
      }),
    );
    try {
      for (const { id, compact } of runtime.tools.list()) {
        if (compact !== undefined) compactForms.set(id, { form: compact, schema: JSON.stringify(runtime.tools.get(id)?.inputJsonSchema) });
      }
      await runtime.workflow?.admit({
        context: { workspaceId: "default", principalId: "operator", runId: "pending", caller: "test" },
        kind: "start",
        operationKey: "hello",
        prompt: "Hello! What can you do?",
        ...started,
      });
      const sent = stub.requests.find((request) => request.url.endsWith("/chat/completions"));
      const chars = promptTextChars(sent?.raw);
      if (chars === undefined) throw new Error("the turn sent no request");
      // `weighted` counts the tools at half their length, `raw` at all of it.
      const tools = (chars.raw - chars.weighted) * 2;
      return { tools, text: chars.raw - tools };
    } finally {
      await runtime.close();
    }
  } finally {
    await stub.close();
  }
}

beforeAll(async () => {
  for (const profile of TOOL_PROFILES) measured[profile] = await firstRequest(profile);
}, 120_000);
afterAll(() => directories.cleanup());

/**
 * Characters a token, as two models read these requests. gpt-oss 20B's template writes tools out briefly: its
 * `llama-server` counts 18,789 tokens in the full one, 2,824 in the compact and 1,309 in the voice one, each a little
 * more than this says.
 * Qwen 3.5 2B is sent them as JSON: 11,916 tokens for 31,000 characters of them.
 */
const READ_BRIEFLY = { tools: 8.5, text: 4.5 };
const READ_AS_JSON = 2.6;

describe("a chat's first request", () => {
  it.each(TOOL_PROFILES)(
    "under the %s profile is the size a model test sends, and fits the context a person is told to give",
    (profile) => {
      const { tools, text } = measured[profile];
      const { toolChars, textChars, tooSmall, enough } = TURN_SIZES[profile];
      const said = `${String(tools)} characters of tools and ${String(text)} of text`;
      // At least as large as a real one, and not so much larger that it fails a server a chat would run on.
      expect(toolChars, said).toBeGreaterThanOrEqual(tools);
      expect(toolChars, said).toBeLessThanOrEqual(tools * 1.25 + 1_000);
      expect(textChars, said).toBeGreaterThanOrEqual(text);
      expect(textChars, said).toBeLessThanOrEqual(text * 1.25 + 1_000);
      expect(tools / READ_BRIEFLY.tools + text / READ_BRIEFLY.text, said).toBeGreaterThan(tooSmall);
      expect((tools + text) / READ_AS_JSON + TURN_REPLY_TOKENS, said).toBeLessThanOrEqual(enough);
    },
  );

  it.each([
    ["ipc", ATTENDED_TASK_POLICY],
    ["messaging", ATTENDED_TASK_POLICY],
    ["reminder", UNATTENDED_TASK_POLICY],
    ["agent", UNATTENDED_TASK_POLICY],
  ] as const)("on a model on this computer is the compact one, in a chat that %s starts too", async (origin, executionPolicy) => {
    const { tools, text } = await firstRequest(undefined, { origin, executionPolicy });
    const said = `${String(tools)} characters of tools and ${String(text)} of text`;
    expect(tools, said).toBeLessThanOrEqual(TURN_SIZES.compact.toolChars);
    expect(text, said).toBeLessThanOrEqual(TURN_SIZES.compact.textChars);
  });

  it("says in its shorter forms only fields its tools have", () => {
    expect([...compactForms.keys()]).toEqual(
      expect.arrayContaining(["memory.propose", "operator.ask_user", "reminders.create", "todos.add"]),
    );
    for (const [id, { form, schema }] of compactForms)
      for (const field of [...Object.keys(form.fields ?? {}), ...(form.omit ?? [])])
        expect(schema, `${id}: ${field}`).toContain(`"${field}":`);
  });

  it.each(TOOL_PROFILES)("is stood in for under the %s profile by a probe of the same size", (profile) => {
    const { prompt, tools } = turnSizedProbe(profile);
    const chars = promptTextChars(
      JSON.stringify({
        messages: [{ role: "user", content: prompt }],
        tools: tools.map((tool) => ({
          type: "function",
          function: { name: tool.name, description: tool.description, parameters: tool.inputJsonSchema },
        })),
      }),
    );
    const { toolChars, textChars } = TURN_SIZES[profile];
    expect(chars?.raw).toBeGreaterThanOrEqual(toolChars + textChars);
    expect(chars?.raw).toBeLessThanOrEqual((toolChars + textChars) * 1.1 + 2_000);
  });

  it("is said in the docs and the app as measured: the context for all the tools, and for the compact ones", () => {
    const [full, compact] = [TURN_SIZES.full, TURN_SIZES.compact].map(({ enough }) => `${String(enough / 1024)}K`);
    for (const file of [
      "README.md",
      "docs/CLI.md",
      "docs/CONFIGURATION.md",
      "docs/LOW-MEMORY.md",
      "docs/use-cases/run-and-maintain/local-models.md",
      "docs/use-cases/run-and-maintain/low-memory-devices.md",
      "packages/contracts/src/locales/en/connect.ts",
      "packages/contracts/src/locales/bg/connect.ts",
      "packages/contracts/src/locales/en/onboarding.ts",
      "packages/contracts/src/locales/bg/onboarding.ts",
    ]) {
      const text = readFileSync(join(root, file), "utf8");
      expect(text, file).toContain(full);
      expect(text, file).toContain(compact);
      // What they said before anybody measured it.
      expect(text, file).not.toMatch(/32,768-token context|\b(?:36K|48K)\b|\b8K(?: is enough|–16K| or more| или повече)/u);
    }
  });
});
