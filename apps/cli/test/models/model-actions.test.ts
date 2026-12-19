import { CONNECTION_TEST_MAX_MS } from "@tavi/contracts";
import { createServer as createHttpServer, type Server as HttpServer } from "node:http";
import { createServer as createTcpServer, type Server as TcpServer, type Socket } from "node:net";

import { ModelConfigService } from "@tavi/runtime";
import { SqliteStore } from "../support/database-fixture.js";
import { afterEach, describe, expect, it } from "vitest";

import { connectionTestDeadlineMs, testAndRecord } from "../../src/features/models/actions.js";

/**
 * `models test`'s generation: it honours the test's own
 * deadline — a provider that accepts and then stalls cannot hold the command, or
 * an owner's request, open — and it offers the probe tool, so a model that can
 * call tools is recorded as able to.
 */

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  while (closers.length > 0) await closers.pop()?.();
});

async function serviceWith(baseUrl: string): Promise<ModelConfigService> {
  const store = await SqliteStore.open({ databasePath: ":memory:", inMemory: true });
  closers.push(async () => store.close());
  const service = new ModelConfigService(store.asPort());
  await service.putConnection({ connectionId: "probe", label: "probe", baseUrl, credentialRef: "probe.key", defaultModel: "m" });
  return service;
}

describe("testAndRecord", () => {
  it("gives up at the test's deadline on an endpoint that accepts and never answers — a failure it does not record against the model", async () => {
    const sockets: Socket[] = [];
    const stalled: TcpServer = createTcpServer((socket) => sockets.push(socket));
    await new Promise<void>((resolve) => stalled.listen(0, "127.0.0.1", () => resolve()));
    closers.push(
      () =>
        new Promise<void>((resolve) => {
          for (const socket of sockets) socket.destroy();
          stalled.close(() => resolve());
        }),
    );
    const address = stalled.address();
    if (address === null || typeof address === "string") throw new Error("did not bind");
    const service = await serviceWith(`http://127.0.0.1:${address.port}/v1`);

    const started = Date.now();
    const result = await testAndRecord(service, "probe", undefined, async () => "sk-probe", 300);
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(result).toMatchObject({ ok: false, transient: true, message: expect.stringContaining("no answer within 300 ms") });
    // A stall says nothing lasting of the model: recorded unavailable, every run would skip it.
    expect(await service.listCatalog("probe")).toEqual([]);
  });

  it("waits on a local server as long as its calls wait for a first output, up to 5 minutes, and on a remote one 20 s", async () => {
    const local = await serviceWith("http://127.0.0.1:8080/v1");
    const connection = await local.getConnection("probe");
    expect(connectionTestDeadlineMs(connection, "m")).toBe(CONNECTION_TEST_MAX_MS);
    expect(connectionTestDeadlineMs({ ...connection, streamFirstByteSeconds: 90 }, "m")).toBe(90_000);
    const remote = { ...connection, baseUrl: "https://api.example.com/v1" };
    // A stalled remote model still fails fast, unless its connection sets a first-byte wait of its own.
    expect(connectionTestDeadlineMs(remote, "m")).toBe(20_000);
    expect(connectionTestDeadlineMs({ ...remote, streamFirstByteSeconds: 120 }, "m")).toBe(120_000);
    // A shorter first-byte wait the connection names is the test's wait too: its call stops there, and the advice
    // quotes the test's (SER8 re-test AI-1: "within 20 seconds" for a 15 s connection).
    expect(connectionTestDeadlineMs({ ...connection, streamFirstByteSeconds: 15 }, "m")).toBe(15_000);
    expect(connectionTestDeadlineMs({ ...remote, streamFirstByteSeconds: 5 }, "m")).toBe(5_000);
  });

  it("records a model unavailable on a lasting refusal — its key — but not on a rate limit", async () => {
    let status = 429;
    const endpoint: HttpServer = createHttpServer((request, response) => {
      request.resume();
      request.on("end", () => {
        response.writeHead(status, { "content-type": "application/json" });
        response.end(
          JSON.stringify({
            error: { message: status === 429 ? "slow down" : "bad key", type: status === 429 ? "rate_limit" : "invalid_api_key" },
          }),
        );
      });
    });
    await new Promise<void>((resolve) => endpoint.listen(0, "127.0.0.1", () => resolve()));
    closers.push(() => new Promise<void>((resolve) => endpoint.close(() => resolve())));
    const address = endpoint.address();
    if (address === null || typeof address === "string") throw new Error("did not bind");
    const service = await serviceWith(`http://127.0.0.1:${address.port}/v1`);

    const limited = await testAndRecord(service, "probe", undefined, async () => "sk-probe");
    expect(limited).toMatchObject({ ok: false, transient: true });
    expect(await service.listCatalog("probe")).toEqual([]);

    status = 401;
    const refused = await testAndRecord(service, "probe", undefined, async () => "sk-probe");
    expect(refused.ok).toBe(false);
    expect(refused.transient).toBeUndefined();
    expect(await service.listCatalog("probe")).toEqual([expect.objectContaining({ modelId: "m", state: "unavailable" })]);
  });

  it("tests an embedding model with an embedding, not a chat, and records it able to embed", async () => {
    const paths: string[] = [];
    const endpoint: HttpServer = createHttpServer((request, response) => {
      paths.push(request.url ?? "");
      request.resume();
      request.on("end", () => {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(
          JSON.stringify({
            object: "list",
            data: [{ object: "embedding", index: 0, embedding: [0.1, 0.2, 0.3] }],
            model: "qwen3-embed",
            usage: { prompt_tokens: 2, total_tokens: 2 },
          }),
        );
      });
    });
    await new Promise<void>((resolve) => endpoint.listen(0, "127.0.0.1", () => resolve()));
    closers.push(() => new Promise<void>((resolve) => endpoint.close(() => resolve())));
    const address = endpoint.address();
    if (address === null || typeof address === "string") throw new Error("did not bind");
    const service = await serviceWith(`http://127.0.0.1:${address.port}/v1`);

    const result = await testAndRecord(service, "probe", "qwen3-embed", async () => "sk-probe");
    expect(result).toMatchObject({ ok: true, capabilities: ["embedding"] });
    expect(paths).toEqual(["/v1/embeddings"]);
    expect(await service.listCatalog("probe")).toEqual([
      expect.objectContaining({ modelId: "qwen3-embed", state: "capable", capabilities: ["embedding"] }),
    ]);
  });

  it("offers the probe tool, so a tool-calling model can be recorded as one", async () => {
    const bodies: string[] = [];
    const endpoint: HttpServer = createHttpServer((request, response) => {
      let body = "";
      request.on("data", (chunk: Buffer) => (body += chunk.toString("utf8")));
      request.on("end", () => {
        bodies.push(body);
        response.writeHead(200, { "content-type": "text/event-stream" });
        response.write(
          `data: ${JSON.stringify({ id: "c", choices: [{ index: 0, delta: { content: "ok" }, finish_reason: "stop" }] })}\n\n`,
        );
        response.end("data: [DONE]\n\n");
      });
    });
    await new Promise<void>((resolve) => endpoint.listen(0, "127.0.0.1", () => resolve()));
    closers.push(() => new Promise<void>((resolve) => endpoint.close(() => resolve())));
    const address = endpoint.address();
    if (address === null || typeof address === "string") throw new Error("did not bind");

    const result = await testAndRecord(
      await serviceWith(`http://127.0.0.1:${address.port}/v1`),
      "probe",
      undefined,
      async () => "sk-probe",
    );
    expect(result.ok).toBe(true);
    expect(bodies.some((body) => body.includes("probe_noop"))).toBe(true);
  });
});
