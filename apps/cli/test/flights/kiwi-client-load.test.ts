import type * as McpPack from "../../src/features/mcp/pack.js";
import { describe, expect, it, vi } from "vitest";

import { kiwiSearch } from "../../src/features/flights/host.js";
import { loadMcpClient } from "../../src/features/mcp/pack.js";

vi.mock("../../src/features/mcp/pack.js", async (original) => {
  const pack = await original<typeof McpPack>();
  return { ...pack, loadMcpClient: vi.fn(pack.loadMcpClient) };
});

/** Kiwi's server as the client speaks to it: a handshake, then the same answer to every call. */
const kiwi = (async (_url: unknown, init?: RequestInit) => {
  if (init?.method !== "POST") return new Response(null, { status: 405 });
  const { id, method } = JSON.parse(String(init.body)) as { id?: number; method: string };
  if (id === undefined) return new Response(null, { status: 202 });
  const result =
    method === "initialize"
      ? { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "kiwi", version: "1" } }
      : { content: [{ type: "text", text: '{"itineraries":[]}' }], isError: false };
  return Response.json({ jsonrpc: "2.0", id, result });
}) as typeof fetch;

describe("the MCP client a flight search loads", () => {
  it("is loaded once for searches made together, and again after a load that failed", async () => {
    const load = vi.mocked(loadMcpClient);
    const search = kiwiSearch({ url: "https://mcp.example", fetch: kiwi });
    const signal = new AbortController().signal;
    expect(load).not.toHaveBeenCalled();
    load.mockRejectedValueOnce(new Error("not there yet"));
    await expect(search({}, signal)).rejects.toThrow("not there yet");
    const found = await Promise.all([search({}, signal), search({}, signal)]);
    expect(found.map(({ content }) => content)).toEqual([{ itineraries: [] }, { itineraries: [] }]);
    expect(load).toHaveBeenCalledTimes(2);
  });
});
