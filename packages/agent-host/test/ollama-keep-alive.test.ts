import { delay } from "@tavi/test-support";
import { describe, expect, it, vi } from "vitest";

import { isOllamaBaseUrl } from "@tavi/contracts";

import { OLLAMA_KEEP_ALIVE_PATTERN, withOllamaKeepAlive } from "../src/models/ollama-keep-alive.js";

function stream(text: string): Response {
  return new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(text));
        controller.close();
      },
    }),
    { status: 200, headers: { "content-type": "text/event-stream" } },
  );
}

function fakeFetch() {
  const calls: { url: string; body: unknown }[] = [];
  const fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    calls.push({ url, body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined });
    return url.endsWith("/api/generate") ? new Response("{}", { status: 200 }) : stream("data: [DONE]\n\n");
  });
  return { fetch: fetch as unknown as typeof globalThis.fetch, calls };
}

const flush = () => delay(0);

describe("withOllamaKeepAlive", () => {
  it("asks Ollama to keep the model once the completion stream has ended, not before", async () => {
    const { fetch, calls } = fakeFetch();
    const wrapped = withOllamaKeepAlive(fetch, { baseUrl: "http://localhost:11434/v1", keepAlive: "-1" });
    const response = await wrapped("http://localhost:11434/v1/chat/completions", {
      method: "POST",
      body: JSON.stringify({ model: "qwen3:1.7b", messages: [] }),
    });
    await flush();
    expect(calls.map((call) => call.url)).toEqual(["http://localhost:11434/v1/chat/completions"]);

    expect(await response.text()).toBe("data: [DONE]\n\n");
    await flush();
    expect(calls[1]).toEqual({ url: "http://localhost:11434/api/generate", body: { model: "qwen3:1.7b", keep_alive: -1 } });
  });

  it("sends a duration as Ollama takes it, and leaves other requests alone", async () => {
    const { fetch, calls } = fakeFetch();
    const wrapped = withOllamaKeepAlive(fetch, { baseUrl: "http://127.0.0.1:11434/v1", keepAlive: "30m" });
    await (await wrapped("http://127.0.0.1:11434/v1/models")).text();
    await (await wrapped("http://127.0.0.1:11434/v1/chat/completions", { method: "POST", body: JSON.stringify({ model: "m" }) })).text();
    await flush();
    expect(calls.map((call) => call.url)).toEqual([
      "http://127.0.0.1:11434/v1/models",
      "http://127.0.0.1:11434/v1/chat/completions",
      "http://127.0.0.1:11434/api/generate",
    ]);
    expect(calls[2]?.body).toEqual({ model: "m", keep_alive: "30m" });
  });

  it("does not pin after a failed completion", async () => {
    const calls: string[] = [];
    const fetch = (async (input: string | URL | Request) => {
      const url = String(input);
      calls.push(url);
      if (url.endsWith("/api/generate")) throw new Error("ollama went away");
      return new Response("busy", { status: 503 });
    }) as typeof globalThis.fetch;
    const wrapped = withOllamaKeepAlive(fetch, { baseUrl: "http://localhost:11434/v1", keepAlive: "-1" });
    const failed = await wrapped("http://localhost:11434/v1/chat/completions", { method: "POST", body: JSON.stringify({ model: "m" }) });
    expect(failed.status).toBe(503);
    await flush();
    expect(calls).toEqual(["http://localhost:11434/v1/chat/completions"]);
  });

  it("ignores a pin that fails, after a completion that succeeded", async () => {
    const calls: string[] = [];
    const fetch = (async (input: string | URL | Request) => {
      const url = String(input);
      calls.push(url);
      if (url.endsWith("/api/generate")) throw new Error("ollama went away");
      return stream("data: [DONE]\n\n");
    }) as typeof globalThis.fetch;
    const wrapped = withOllamaKeepAlive(fetch, { baseUrl: "http://localhost:11434/v1", keepAlive: "-1" });
    const response = await wrapped("http://localhost:11434/v1/chat/completions", { method: "POST", body: JSON.stringify({ model: "m" }) });
    expect(await response.text()).toBe("data: [DONE]\n\n");
    await flush();
    expect(calls).toEqual(["http://localhost:11434/v1/chat/completions", "http://localhost:11434/api/generate"]);
  });

  it("keeps one pin in flight per model, and sends one more when a completion ended meanwhile", async () => {
    const pins: (() => void)[] = [];
    const calls: string[] = [];
    const fetch = (async (input: string | URL | Request) => {
      const url = String(input);
      calls.push(url);
      if (url.endsWith("/api/generate")) return new Promise<Response>((resolve) => pins.push(() => resolve(new Response("{}"))));
      return stream("data: [DONE]\n\n");
    }) as typeof globalThis.fetch;
    const wrapped = withOllamaKeepAlive(fetch, { baseUrl: "http://localhost:11434/v1", keepAlive: "-1" });
    const complete = async () =>
      (await wrapped("http://localhost:11434/v1/chat/completions", { method: "POST", body: JSON.stringify({ model: "m" }) })).text();
    await complete();
    await flush();
    await complete();
    await complete();
    await flush();
    expect(calls.filter((url) => url.endsWith("/api/generate"))).toHaveLength(1);
    pins.shift()?.();
    await flush();
    await flush();
    expect(calls.filter((url) => url.endsWith("/api/generate"))).toHaveLength(2);
    pins.shift()?.();
    await flush();
    expect(calls.filter((url) => url.endsWith("/api/generate"))).toHaveLength(2);
  });

  it("recognises Ollama by its port, and takes only values Ollama does", () => {
    expect(isOllamaBaseUrl("http://localhost:11434/v1")).toBe(true);
    expect(isOllamaBaseUrl("http://192.168.1.5:11434/v1")).toBe(true);
    expect(isOllamaBaseUrl("http://localhost:1234/v1")).toBe(false);
    expect(isOllamaBaseUrl("not a url")).toBe(false);
    for (const value of ["-1", "0", "300", "30m", "24h", "45s"]) expect(OLLAMA_KEEP_ALIVE_PATTERN.test(value)).toBe(true);
    for (const value of ["", "-2", "1d", "30 m", "1h30m", "01m"]) expect(OLLAMA_KEEP_ALIVE_PATTERN.test(value)).toBe(false);
  });
});
