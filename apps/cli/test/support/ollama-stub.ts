import { createServer, type ServerResponse } from "node:http";

import { closeServer, listenLocally } from "@tavi/test-support";
import { sse, textChunk, toolCallChunk } from "@tavi/test-support/openai-stub";

/**
 * An Ollama on 127.0.0.1 that speaks as much of its own protocol as Tavi asks: it keeps the parts of a download that
 * was cut, copies a model with another context, and says how much context a model is loaded with.
 */
export interface OllamaStub {
  readonly origin: string;
  /** Every model it has, with the context it runs it with. */
  readonly models: Map<string, number>;
  /** Bytes of each model that came so far. */
  readonly parts: Map<string, number>;
  /** Each request, as `METHOD path`. */
  readonly requests: string[];
  /** Cut the connection of each pull once this many more bytes came; undefined, never. */
  cutAfter: number | undefined;
  /** What each pull is refused with, and its HTTP status; undefined, none is. */
  refuses: { readonly status: number; readonly error: string } | undefined;
  /** Awaited before a copy is made. */
  beforeCreate: (() => Promise<void>) | undefined;
  /** The most context every model can hold, as its file says; undefined, it does not say. */
  mostContext: number | undefined;
  /** `globalThis.fetch`, with Ollama's usual address answered by this one while `up`. */
  readonly fetch: typeof globalThis.fetch;
  up: boolean;
  close(): Promise<void>;
}

/** What an Ollama as it installs gives a model on most computers. */
export const STOCK_CONTEXT = 4_096;

export async function startOllamaStub(options: { readonly models?: readonly string[]; readonly size?: number } = {}): Promise<OllamaStub> {
  const size = options.size ?? 1_000;
  const models = new Map((options.models ?? []).map((model) => [model, STOCK_CONTEXT]));
  const parts = new Map<string, number>();
  const requests: string[] = [];
  const json = (response: ServerResponse, status: number, body: unknown): void => {
    response.writeHead(status, { "content-type": "application/json" });
    response.end(JSON.stringify(body));
  };
  const stub = {
    cutAfter: undefined as number | undefined,
    refuses: undefined as OllamaStub["refuses"],
    beforeCreate: undefined as OllamaStub["beforeCreate"],
    mostContext: undefined as number | undefined,
    up: true,
  };
  const server = createServer((request, response) => {
    requests.push(`${request.method ?? ""} ${request.url ?? ""}`);
    let raw = "";
    request.on("data", (chunk: Buffer) => (raw += chunk.toString("utf8")));
    request.on("end", () => {
      const body = (raw === "" ? {} : JSON.parse(raw)) as {
        readonly model?: string;
        readonly from?: string;
        readonly parameters?: { readonly num_ctx?: number };
      };
      const model = body.model ?? "";
      switch (request.url) {
        case "/api/version":
          return json(response, 200, { version: "0.40.26" });
        case "/v1/models":
          return json(response, 200, { data: [...models.keys()].map((id) => ({ id })) });
        case "/v1/chat/completions": {
          // It answers whatever of the prompt it kept, as Ollama does, and says how much that was.
          const read = Math.min(Math.ceil(raw.length / 4), Math.ceil((models.get(model) ?? STOCK_CONTEXT) / 2));
          const usage = { prompt_tokens: read, completion_tokens: 1, total_tokens: read + 1 };
          response.writeHead(200, { "content-type": "text/event-stream" });
          return response.end(sse([toolCallChunk({ id: "call_1", name: "probe_noop" }), textChunk("", "tool_calls", usage)]));
        }
        case "/api/show":
          return models.has(model)
            ? json(response, 200, {
                capabilities: ["tools"],
                ...(stub.mostContext === undefined ? {} : { model_info: { "qwen35.context_length": stub.mostContext } }),
              })
            : json(response, 404, { error: "not found" });
        case "/api/ps":
          return json(response, 200, { models: [...models].map(([name, context]) => ({ name, context_length: context })) });
        case "/api/create": {
          if (!models.has(body.from ?? "")) return json(response, 404, { error: `model '${body.from ?? ""}' not found` });
          return void (stub.beforeCreate?.() ?? Promise.resolve()).then(() => {
            models.set(model, body.parameters?.num_ctx ?? STOCK_CONTEXT);
            json(response, 200, { status: "success" });
          });
        }
        case "/api/pull": {
          if (stub.refuses !== undefined) return json(response, stub.refuses.status, { error: stub.refuses.error });
          response.writeHead(200, { "content-type": "application/x-ndjson" });
          const say = (line: unknown): void => void response.write(`${JSON.stringify(line)}\n`);
          say({ status: "pulling manifest" });
          let came = parts.get(model) ?? 0;
          // What a pull before this one brought is said first.
          if (came > 0) say({ status: "pulling", digest: "sha256:aa", total: size, completed: came });
          let left = stub.cutAfter ?? Number.POSITIVE_INFINITY;
          while (came < size) {
            const step = Math.min(100, size - came);
            if (left < step) return void setTimeout(() => response.destroy(), 5);
            came += step;
            left -= step;
            parts.set(model, came);
            say({ status: "pulling", digest: "sha256:aa", total: size, completed: came });
          }
          models.set(model, STOCK_CONTEXT);
          say({ status: "success" });
          return response.end();
        }
        default:
          return json(response, 404, { error: "no" });
      }
    });
  });
  const port = await listenLocally(server);
  const origin = `http://127.0.0.1:${String(port)}`;
  return Object.assign(stub, {
    origin,
    models,
    parts,
    requests,
    fetch: (async (input, init) => {
      const url = String(input instanceof Request ? input.url : input);
      const at = /^http:\/\/(?:127\.0\.0\.1|localhost):11434/u;
      if (at.test(url)) {
        if (!stub.up) throw new TypeError("fetch failed");
        return await globalThis.fetch(url.replace(at, origin), init);
      }
      // Nothing else is asked for real: the list on GitHub, another server's port.
      throw new TypeError(`no network in a test: ${url}`);
    }) as typeof globalThis.fetch,
    close: () => closeServer(server),
  });
}
