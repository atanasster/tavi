import { TURN_SIZES, TaviError, type ModelConnection } from "@tavi/contracts";
import { MAX_DISCOVERY_BYTES, discoverModels, hashDraft, loadedContextOf, testConnection } from "@tavi/runtime";

import { describe, expect, it } from "vitest";

/**
 * Model discovery and connection testing.
 *
 * Discovery observes what a connection reports and must not invent a model list;
 * the test reports only what it observed, and both are bounded so a diagnostic
 * cannot become the most expensive call in a workspace.
 */

const connection: ModelConnection = {
  connectionId: "local",
  label: "Local",
  kind: "openai-compatible",
  baseUrl: "http://127.0.0.1:11434/v1",
  credentialRef: "local.token",
  localOnly: true,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

const readSecret = async (): Promise<string | null> => "sk-test";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("model discovery", () => {
  it("takes a llama-server model's context length from its /props, which its listing leaves out", async () => {
    const asked: string[] = [];
    const llama = { ...connection, baseUrl: "http://localhost:9931/v1" };
    const serve = (props: () => Response) => async (input: Parameters<typeof fetch>[0]) => {
      asked.push(String(input));
      return String(input).endsWith("/props") ? props() : jsonResponse({ data: [{ id: "qwen3-4b" }] });
    };
    const models = await discoverModels({
      connection: llama,
      readSecret,
      fetch: serve(() => jsonResponse({ default_generation_settings: { n_ctx: 16_384 } })),
    });
    expect(models.map((model) => [model.modelId, model.contextWindow])).toEqual([["qwen3-4b", 16_384]]);
    expect(asked).toEqual(["http://localhost:9931/v1/models", "http://localhost:9931/props"]);
    // A server that does not answer /props keeps the list as it is; another endpoint is never asked.
    const unanswered = await discoverModels({ connection: llama, readSecret, fetch: serve(() => new Response("no", { status: 404 })) });
    expect(unanswered[0]?.contextWindow).toBeUndefined();
    asked.length = 0;
    await discoverModels({ connection, readSecret, fetch: serve(() => jsonResponse({})) });
    expect(asked).toEqual(["http://127.0.0.1:11434/v1/models"]);
  });

  it("records that a llama-server model reads images when its /props says a projector is loaded, whatever its name", async () => {
    const llama = { ...connection, baseUrl: "http://localhost:9931/v1" };
    const serve = (props: unknown) => async (input: Parameters<typeof fetch>[0]) =>
      String(input).endsWith("/props")
        ? jsonResponse(props)
        : jsonResponse({ data: [{ id: "my-own-finetune.gguf", context_length: 8192 }] });
    // Asked even when the listing gave the context: only /props says whether a projector is loaded.
    const seeing = await discoverModels({ connection: llama, readSecret, fetch: serve({ modalities: { vision: true, audio: false } }) });
    expect(seeing[0]?.capabilities).toEqual(["image"]);
    expect(seeing[0]?.contextWindow).toBe(8192);
    const blind = await discoverModels({ connection: llama, readSecret, fetch: serve({ modalities: { vision: false } }) });
    expect(blind[0]?.capabilities).toEqual([]);
    // A listing that names its input modalities says so too.
    const listed = await discoverModels({
      connection,
      readSecret,
      fetch: async () => jsonResponse({ data: [{ id: "a-vl", architecture: { input_modalities: ["text", "image"] } }] }),
    });
    expect(listed[0]?.capabilities).toEqual(["image"]);
  });

  it("reads that a model calls tools from llama-swap's capabilities and OpenRouter's supported parameters", async () => {
    const listed = await discoverModels({
      connection,
      readSecret,
      fetch: async () =>
        jsonResponse({
          data: [
            { id: "gemma4-26b", capabilities: { function_calling: true }, context_length: 65536 },
            { id: "cloud-gpt", supported_parameters: ["tools", "tool_choice"] },
            { id: "plain", capabilities: { function_calling: false } },
          ],
        }),
    });
    expect(listed.map((entry) => [entry.modelId, entry.capabilities])).toEqual([
      ["gemma4-26b", ["tools"]],
      ["cloud-gpt", ["tools"]],
      ["plain", []],
    ]);
  });

  it("reads Sign in with ChatGPT's account catalogue: each listed model by its slug and name", async () => {
    const models = await discoverModels({
      connection: { ...connection, connectionId: "chatgpt", wireApi: "responses" },
      readSecret,
      fetch: async () =>
        jsonResponse({
          models: [
            { slug: "gpt-6.1-sol", display_name: "GPT-6.1 Sol", visibility: "list" },
            { slug: "internal-x", display_name: "Hidden", visibility: "hide" },
            { display_name: "No slug" },
          ],
        }),
      now: () => "2026-02-01T00:00:00.000Z",
    });
    expect(models.map((model) => [model.modelId, model.displayName])).toEqual([["gpt-6.1-sol", "GPT-6.1 Sol"]]);
  });

  it("lists a native Anthropic connection's models with its own key and version headers", async () => {
    const headers: Headers[] = [];
    const urls: string[] = [];
    const models = await discoverModels({
      connection: {
        ...connection,
        connectionId: "claude",
        kind: "anthropic-messages",
        baseUrl: "https://api.anthropic.com/v1",
        localOnly: false,
      },
      readSecret,
      fetch: async (url, init) => {
        urls.push(String(url));
        headers.push(new Headers(init?.headers));
        return jsonResponse({ data: [{ id: "claude-opus-5-5", display_name: "Claude Opus 5.5", type: "model" }] });
      },
      now: () => "2026-02-01T00:00:00.000Z",
    });
    expect(headers[0]?.get("x-api-key")).toBe("sk-test");
    expect(headers[0]?.get("anthropic-version")).toBe("2023-06-01");
    expect(urls[0]).toBe("https://api.anthropic.com/v1/models?limit=1000");
    expect(headers[0]?.get("authorization")).toBeNull();
    expect(models.map((model) => [model.modelId, model.displayName])).toEqual([["claude-opus-5-5", "Claude Opus 5.5"]]);
  });

  it("lists models with live provenance and an explicit endpoint", async () => {
    const seen: string[] = [];
    const models = await discoverModels({
      connection,
      readSecret,
      fetch: async (url) => {
        seen.push(String(url));
        return jsonResponse({ data: [{ id: "llama3", owned_by: "local" }, { id: "small" }] });
      },
      now: () => "2026-02-01T00:00:00.000Z",
    });
    expect(seen).toEqual(["http://127.0.0.1:11434/v1/models"]);
    expect(models.map((entry) => entry.modelId)).toEqual(["llama3", "small"]);
    expect(models[0]?.provenance).toBe("live");
    // Discovery observes availability; capability is only claimed by a test.
    expect(models[0]?.state).toBe("available");
    expect(models[0]?.discoveredAt).toBe("2026-02-01T00:00:00.000Z");
  });

  it("marks a model whose listing says it takes video or images in, and only those", async () => {
    const models = await discoverModels({
      connection,
      readSecret,
      fetch: async () =>
        jsonResponse({
          data: [
            { id: "qwen/qwen3-vl", architecture: { input_modalities: ["text", "image", "Video"] } },
            { id: "gpt-x", architecture: { input_modalities: ["text", "image"] } },
            { id: "odd", architecture: { input_modalities: "video" } },
            { id: "plain" },
          ],
        }),
    });
    expect(models.map((entry) => [entry.modelId, entry.capabilities])).toEqual([
      ["qwen/qwen3-vl", ["video", "image"]],
      ["gpt-x", ["image"]],
      ["odd", []],
      ["plain", []],
    ]);
  });

  it("requires a credential before discovery instead of reporting a misleading denial", async () => {
    await expect(discoverModels({ connection, readSecret: async () => null, fetch: async () => jsonResponse({}) })).rejects.toThrowError(
      /no credential bound/,
    );
  });

  it("reports an authorization failure as a typed refusal", async () => {
    const failure = await discoverModels({
      connection,
      readSecret,
      fetch: async () => jsonResponse({ error: "nope" }, 401),
    }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(TaviError);
    expect((failure as TaviError).code).toBe("NOT_AUTHORIZED");
  });

  it("refuses a response that is not a model list, and one that is too large", async () => {
    await expect(discoverModels({ connection, readSecret, fetch: async () => jsonResponse({ models: [] }) })).rejects.toThrowError(
      /did not return a model list/,
    );

    await expect(
      discoverModels({
        connection,
        readSecret,
        fetch: async () => new Response("x".repeat(MAX_DISCOVERY_BYTES + 1)),
      }),
    ).rejects.toThrowError(/exceeded/);
  });

  it("reads a gateway's name and capacities, and a `models` map, the way pi-ai's discovery does", async () => {
    // OpenRouter's shape: `name`, `context_length`, and the output cap under `top_provider`.
    const openrouter = await discoverModels({
      connection,
      readSecret,
      fetch: async () =>
        jsonResponse({
          data: [
            {
              id: "openai/gpt-4.1-mini",
              name: "OpenAI: GPT-4.1 Mini",
              owned_by: "openai",
              context_length: 1_047_576,
              top_provider: { max_completion_tokens: 32_768 },
            },
          ],
        }),
    });
    expect(openrouter[0]).toMatchObject({
      modelId: "openai/gpt-4.1-mini",
      displayName: "OpenAI: GPT-4.1 Mini",
      contextWindow: 1_047_576,
      maxTokens: 32_768,
    });
    // `owned_by` alone is who serves the model, not its name.
    const plain = await discoverModels({
      connection,
      readSecret,
      fetch: async () => jsonResponse({ data: [{ id: "llama3", owned_by: "local" }] }),
    });
    expect(plain[0]?.displayName).toBeUndefined();
    // A `models` map keyed by the id the endpoint accepts; a primitive property is metadata, not a model.
    const mapped = await discoverModels({
      connection,
      readSecret,
      fetch: async () =>
        jsonResponse({ models: { "gw/alias": { id: "vendor/canonical", limit: { context: 128_000, output: 4096 } }, version: "3" } }),
    });
    expect(mapped.map((entry) => [entry.modelId, entry.contextWindow, entry.maxTokens])).toEqual([["gw/alias", 128_000, 4096]]);
    // A capacity that is not a positive integer is not one.
    const odd = await discoverModels({
      connection,
      readSecret,
      fetch: async () => jsonResponse({ data: [{ id: "x", context_length: "big", max_tokens: 0 }] }),
    });
    expect(odd[0]?.contextWindow).toBeUndefined();
    expect(odd[0]?.maxTokens).toBeUndefined();
  });

  it("skips malformed entries rather than inventing a model id", async () => {
    const models = await discoverModels({
      connection,
      readSecret,
      fetch: async () => jsonResponse({ data: [{ id: "good" }, { id: "" }, { owned_by: "x" }, { id: 42 }] }),
    });
    expect(models.map((entry) => entry.modelId)).toEqual(["good"]);
  });

  it("skips a gateway's batch-only variants, which chat/completions refuses", async () => {
    const models = await discoverModels({
      connection,
      readSecret,
      fetch: async () =>
        jsonResponse({
          data: [{ id: "google/gemini-3.5-flash-lite" }, { id: "google/gemini-3.5-flash-lite:batch" }, { id: "meta/llama:free" }],
        }),
    });
    expect(models.map((entry) => entry.modelId)).toEqual(["google/gemini-3.5-flash-lite", "meta/llama:free"]);
  });
});

describe("the context a server runs a model with", () => {
  const readSecret = async () => "";
  /** What `loadedContextOf` reads off a server that answers `path` with `body` and nothing else. */
  const read = async (modelId: string, path: string, body: unknown) =>
    await loadedContextOf({
      connection: { ...connection, baseUrl: "http://localhost:11434/v1/" },
      modelId,
      readSecret,
      fetch: async (input) => (String(input) === `http://localhost:11434${path}` ? jsonResponse(body) : jsonResponse({}, 404)),
    });

  it("is what Ollama says of the loaded model, by its name with or without the implicit tag", async () => {
    const body = {
      models: [
        { name: "other:7b", model: "other:7b", context_length: 32_768 },
        { name: "tavi-2b:latest", model: "tavi-2b:latest", context_length: 4_096 },
      ],
    };
    expect(await read("tavi-2b", "/api/ps", body)).toBe(4_096);
    expect(await read("other:7b", "/api/ps", body)).toBe(32_768);
    expect(await read("missing", "/api/ps", body)).toBeUndefined();
    // An Ollama from before it said so.
    expect(await read("m", "/api/ps", { models: [{ name: "m:latest" }] })).toBeUndefined();
  });

  it("is what llama-server or LM Studio says, and nothing for a server that says neither", async () => {
    expect(await read("m", "/props", { default_generation_settings: { n_ctx: 16_384 } })).toBe(16_384);
    const studio = { data: [{ id: "m", state: "loaded", max_context_length: 131_072, loaded_context_length: 8_192 }] };
    expect(await read("m", "/api/v0/models", studio)).toBe(8_192);
    expect(await read("m", "/nothing", {})).toBeUndefined();
  });
});

describe("connection testing", () => {
  it("reports only the capabilities it observed", async () => {
    const result = await testConnection({
      connection,
      modelId: "llama3",
      generate: async () => ({ text: "ok", toolCallNames: [], streamed: true }),
      now: () => "2026-02-01T00:00:00.000Z",
    });
    expect(result.ok).toBe(true);
    expect(result.capabilities).toEqual(["chat", "streaming"]);
    expect(result.testedAt).toBe("2026-02-01T00:00:00.000Z");
    expect(result.message).toBeUndefined();
  });

  it("returns a typed failure result instead of throwing, and observes nothing", async () => {
    const result = await testConnection({
      connection,
      modelId: "llama3",
      generate: async () => {
        throw new TaviError("MODEL_FAILED", "provider rejected the request");
      },
    });
    expect(result.ok).toBe(false);
    expect(result.capabilities).toEqual([]);
    expect(result.message).toContain("MODEL_FAILED");
  });

  it("bounds the test in time and aborts the generation", async () => {
    let aborted = false;
    const result = await testConnection({
      connection,
      modelId: "llama3",
      timeoutMs: 20,
      generate: (input) =>
        new Promise((_resolve, reject) => {
          input.signal.addEventListener("abort", () => {
            aborted = true;
            reject(new TaviError("MODEL_FAILED", "aborted"));
          });
        }),
    });
    expect(result.ok).toBe(false);
    expect(aborted).toBe(true);
    expect(result.message).toContain("no answer within 20 ms");
  });

  it("scrubs and bounds a failure message a provider could have echoed", async () => {
    const result = await testConnection({
      connection,
      modelId: "llama3",
      generate: async () => {
        throw new TaviError("MODEL_FAILED", `upstream said: Authorization: Bearer sk-live-abcdef123456 ${"x".repeat(500)}`);
      },
    });
    expect(result.message).not.toContain("sk-live-abcdef123456");
    expect(result.message).toContain("[redacted]");
    expect((result.message ?? "").length).toBeLessThanOrEqual(300);
  });

  it("offers a probe tool so `tools` is observed rather than assumed", async () => {
    const seen: string[] = [];
    const result = await testConnection({
      connection,
      modelId: "llama3",
      generate: async (input) => {
        seen.push(...input.tools.map((tool) => tool.name));
        return { text: "", toolCallNames: ["probe_noop"], streamed: true };
      },
    });
    expect(seen).toEqual(["probe_noop"]);
    expect(result.capabilities).toEqual(["chat", "streaming", "tools"]);
  });

  describe("on a server whose context is its own setting", () => {
    /** Tests a model that answers whatever it is asked and reads a token every `charsPerToken`, as `server` says and does. */
    const testedOn = async (server: {
      /** What it says it runs the model with. */
      readonly says?: number;
      /** What it runs it with: a longer request is cut to half of it, as Ollama does. Absent, it reads any. */
      readonly holds?: number;
      /** It refuses a longer request instead. */
      readonly refuses?: boolean;
      readonly charsPerToken?: number;
      readonly counts?: boolean;
      readonly profile?: "full" | "compact" | "voice";
    }) => {
      const asked: number[] = [];
      const result = await testConnection({
        connection,
        modelId: "llama3",
        turn: { profile: server.profile ?? "full", contextLength: async () => server.says },
        generate: async ({ prompt, tools }) => {
          const chars = prompt.length + JSON.stringify(tools).length;
          asked.push(chars);
          const tokens = Math.round(70 + chars / (server.charsPerToken ?? 4));
          const held = server.holds === undefined || tokens <= server.holds;
          if (!held && server.refuses === true)
            throw new TaviError("MODEL_FAILED", "the request exceeds the context", { details: { code: "context_too_small" } });
          return {
            text: "ok",
            toolCallNames: ["probe_noop"],
            streamed: true,
            ...(server.counts === false ? {} : { promptTokens: held ? tokens : (server.holds ?? 0) / 2 }),
          };
        },
      });
      return { result, asked };
    };

    it("fails at once on one too small for a chat's first request, saying what it has and where it is raised", async () => {
      const { result, asked } = await testedOn({ says: 4_096 });
      expect(result).toMatchObject({ ok: false, capabilities: [], failureCode: "context_too_small" });
      // The server's setting, not a passing fault.
      expect(result.transient).toBeUndefined();
      expect(result.message).toContain("a context of 4,096 tokens, too few for a chat's first request");
      // Whole within the length a failure is kept to, at the longest.
      const { message } = (await testedOn({ says: 32_768, charsPerToken: 2.6 })).result;
      expect(message).toContain("Raise it to 65,536: on Ollama in its Settings");
      expect(message).toMatch(/\(Context Length\)\.$/u);
      expect(asked).toHaveLength(1);
      expect((await testedOn({ says: 4_096, profile: "compact" })).result.failureCode).toBe("context_too_small");
    });

    it("sends nothing more to one that has enough", async () => {
      for (const [says, profile] of [
        [65_536, "full"],
        [16_384, "compact"],
        [8_192, "voice"],
      ] as const) {
        const { result, asked } = await testedOn({ says, profile });
        expect(result).toMatchObject({ ok: true, capabilities: ["chat", "streaming", "tools"] });
        expect(asked).toHaveLength(1);
      }
    });

    it("measures on a small sample what a turn is to this model, for one in between, and never sends it whole", async () => {
      // At 8 characters a token, as gpt-oss reads it, 32K holds it all; at 2.6, as Qwen 3.5 does, half of it.
      for (const [charsPerToken, ok] of [
        [8, true],
        [2.6, false],
      ] as const) {
        const { result, asked } = await testedOn({ says: 32_768, holds: 32_768, charsPerToken });
        expect(result.ok, String(charsPerToken)).toBe(ok);
        if (!ok) expect(result.failureCode).toBe("context_too_small");
        expect(asked).toHaveLength(2);
        expect(asked[1]).toBeLessThan(8_000);
      }
      expect((await testedOn({ says: 8_192, profile: "compact", charsPerToken: 2.6 })).result.ok).toBe(false);
      expect((await testedOn({ says: 8_192, profile: "compact", charsPerToken: 5.5 })).result.ok).toBe(true);
    });

    it("sends the whole to one that does not say what it has, and sees it cut or refused", async () => {
      const whole = await testedOn({});
      expect(whole.result.ok).toBe(true);
      expect(whole.asked).toHaveLength(3);
      expect(whole.asked[2]).toBeGreaterThan(145_000);
      for (const holds of [16_384, 32_768]) {
        const cut = await testedOn({ holds });
        expect(cut.result, String(holds)).toMatchObject({ ok: false, failureCode: "context_too_small" });
        expect(cut.result.message).toContain("too small a context");
      }
      // A server that counts no tokens is believed when it answers, and when it refuses.
      expect((await testedOn({ counts: false })).result.ok).toBe(true);
      expect((await testedOn({ counts: false, says: 32_768 })).asked).toHaveLength(3);
      const refused = await testedOn({ counts: false, holds: 16_384, refuses: true });
      expect(refused.result.failureCode).toBe("context_too_small");
    });

    it("says how long a new chat's first answer takes to begin, from a sample it timed", async () => {
      /** A computer that reads 1,000 characters a second, whose first request also loads the model. */
      const timed = async (says: number | undefined, profile: "full" | "compact" = "compact") => {
        let calls = 0;
        return await testConnection({
          connection,
          modelId: "llama3",
          turn: { profile, contextLength: async () => says },
          generate: async ({ prompt, tools }) => {
            calls += 1;
            const chars = prompt.length + JSON.stringify(tools).length;
            return {
              text: "ok",
              toolCallNames: [],
              streamed: true,
              promptTokens: Math.round(chars / 4),
              firstOutputMs: calls === 1 ? 30_000 : chars,
            };
          },
        });
      };
      const { toolChars, textChars } = TURN_SIZES.compact;
      const expected = toolChars + textChars;
      const enough = (await timed(16_384)).wait;
      expect(enough?.firstMs).toBeGreaterThan(expected * 0.85);
      expect(enough?.firstMs).toBeLessThan(expected * 1.15);
      // Every tool only where the context would hold them.
      expect(enough?.everyToolMs).toBeUndefined();
      const roomy = (await timed(65_536)).wait;
      expect(roomy?.everyToolMs).toBeGreaterThan(100_000);
      expect((await timed(65_536, "full")).wait?.everyToolMs).toBeUndefined();
      expect((await timed(undefined)).wait?.firstMs).toBeGreaterThan(expected * 0.85);
      // Nothing is said of a wait nobody timed.
      expect((await testedOn({ says: 16_384, profile: "compact" })).result.wait).toBeUndefined();
    });

    it("says it was the longer request that ran out of time, when the model had answered a short one", async () => {
      let calls = 0;
      const result = await testConnection({
        connection,
        modelId: "llama3",
        timeoutMs: 50,
        turn: { profile: "full", contextLength: async () => undefined },
        generate: async ({ signal }) => {
          calls += 1;
          if (calls > 1) await new Promise((_, reject) => signal.addEventListener("abort", () => reject(new Error("aborted"))));
          return { text: "ok", toolCallNames: [], streamed: true };
        },
      });
      expect(result).toMatchObject({ ok: false, transient: true });
      expect(result.message).toContain("The model answered a short request, but to a longer one it gave no answer within 50 ms");
    });
  });

  it("invalidates a stored result when the draft changes", () => {
    const before = hashDraft(connection, "llama3");
    expect(hashDraft({ ...connection, baseUrl: "https://api.example.test/v1" }, "llama3")).not.toBe(before);
    expect(hashDraft(connection, "small")).not.toBe(before);
    expect(hashDraft({ ...connection, credentialRef: "other.token" }, "llama3")).not.toBe(before);
    expect(hashDraft({ ...connection, headers: { "x-tenant": "a" } }, "llama3")).not.toBe(before);
    // The same draft hashes the same, so a stored result stays valid.
    expect(hashDraft({ ...connection }, "llama3")).toBe(before);
  });
});
