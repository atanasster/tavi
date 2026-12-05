import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import type { ModelRequest } from "@tavi/contracts";
import { capture as captureIo, temporaryDirectories } from "@tavi/test-support";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { buildDoctorDocument } from "../../src/features/doctor/reports.js";
import type { McpServerList } from "../../src/features/mcp/actions.js";
import { REVOKE_NEEDS_MCP_PACK } from "../../src/features/mcp/oauth-provider.js";
import { loadMcpClient, loadMcpSchemas, loadMcpSdk, loadUndici } from "../../src/features/mcp/pack.js";
import { createLocalCredentialStore } from "../../src/features/credentials/store.js";
import { EXIT, main } from "../../src/main.js";
import type { TaviRuntime } from "../../src/runtime/types.js";
import { mcpCommand } from "../../src/server/config-commands.js";
import { compose, run, seeded } from "../router/router-fixtures.js";

/**
 * An install without the `mcp` pack (the MCP SDK, AJV, undici): the resolver and the importer are faked to "missing"
 * for them (they are really there, so a server the owner started or a tool it registered would show). `tavi mcp`
 * refuses what reaches a server (add, login, a probe) with how to add the pack, exiting as a missing resource does,
 * and answers the rest from what is saved; signing out or removing a server removes its sign-in here, saying why the
 * server was not asked to revoke it. An owner starts without MCP and runs a chat, its saved server kept and listed as
 * unavailable with why, by the owner and by doctor; each load site refuses the same.
 */

const MCP_PACKAGES = ["@modelcontextprotocol/client", "ajv", "undici"];
const state = vi.hoisted(() => ({ missing: new Set<string>() }));
vi.mock("../../src/shared/optional-import.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/shared/optional-import.js")>();
  return {
    ...actual,
    packInstalled: (packageName: string) => !state.missing.has(packageName) && actual.packInstalled(packageName),
    optionalImport: (specifier: string, packageName: string | readonly string[], importer?: (specifier: string) => Promise<unknown>) =>
      [packageName].flat().some((name) => state.missing.has(name))
        ? Promise.resolve(undefined)
        : actual.optionalImport(specifier, packageName, importer),
  };
});

const HINT = "MCP servers are not installed. Install it with: tavi plugins install mcp";
const RAW = join(resolve(dirname(fileURLToPath(import.meta.url)), "..", "fixtures", "mcp"), "raw-server.mjs");

const directories = temporaryDirectories({ prefix: "tavi-mcp-missing-" });
const cleanup: (() => unknown)[] = [];
beforeEach(() => {
  state.missing = new Set(MCP_PACKAGES);
});
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
  directories.cleanup();
});

/** One command in this process, its output read once it ends. */
const tavi = async (argv: readonly string[]) => {
  const out = captureIo();
  return { code: await main([...argv], { io: out.io }), stdout: out.out(), stderr: out.err() };
};

/** The raw fixture server added with the pack installed, probed, approved and enabled; the pack then removed. */
async function savedThenRemoved(): Promise<Awaited<ReturnType<typeof seeded>>> {
  const fixture = await seeded(cleanup);
  const at = ["--data-dir", fixture.directory];
  const server = directories.create();
  writeFileSync(join(server, "raw.mjs"), readFileSync(RAW));
  state.missing = new Set();
  const steps = [
    ["mcp", "add", "raw", "--dir", server, "--no-probe", ...at, "--", "node", "raw.mjs"],
    ["mcp", "probe", "mcp.raw", "--unsandboxed", ...at],
    ["mcp", "approve", "mcp.raw", "1.0.0", "--unsandboxed", "--effect", "echo=read-only", ...at],
    ["plugins", "enable", "mcp.raw", ...at],
  ];
  for (const step of steps) {
    const ran = await tavi(step);
    expect(ran.code, `${step.join(" ")}: ${ran.stderr}`).toBe(EXIT.ok);
  }
  state.missing = new Set(MCP_PACKAGES);
  return fixture;
}

async function owner(fixture: Awaited<ReturnType<typeof seeded>>, requests: ModelRequest[] = []): Promise<TaviRuntime> {
  const runtime = await compose(fixture.directory, fixture.store, vi.fn<typeof fetch>(), requests);
  cleanup.push(() => runtime.close());
  return runtime;
}

/** A sign-in stored for `pluginId`, at an authorization server that offers revocation. */
async function signedIn(directory: string, pluginId: string): Promise<void> {
  const issuer = "https://auth.example.com";
  const grant = {
    issuer,
    authorizationServerUrl: issuer,
    metadata: {
      issuer,
      authorization_endpoint: `${issuer}/authorize`,
      token_endpoint: `${issuer}/token`,
      revocation_endpoint: `${issuer}/revoke`,
      response_types_supported: ["code"],
    },
    resource: "https://mcp.example.com/mcp",
    client: { client_id: "tavi" },
    tokens: { access_token: "access", token_type: "Bearer", refresh_token: "refresh" },
    signedInAt: "2026-12-01T00:00:00.000Z",
  };
  await createLocalCredentialStore(directory).setSecret(
    `plugins.${pluginId}.oauth`,
    JSON.stringify({ grants: { [issuer]: grant }, latest: issuer }),
  );
}

describe("tavi mcp without the mcp pack", () => {
  it.each([
    ["add", ["raw", "--url", "https://mcp.example.com/mcp"]],
    ["login", ["mcp.raw"]],
  ])("refuses `tavi mcp %s`, which reaches a server, with how to install the pack, exiting 4", async (action, rest) => {
    const ran = await tavi(["mcp", action, "--data-dir", directories.create(), ...rest]);
    expect(ran.code).toBe(EXIT.unavailable);
    expect(EXIT.unavailable).toBe(4);
    expect(ran.stderr).toBe(`${HINT}\n`);
    expect(ran.stdout).toBe("");
  });

  it("refuses a probe the same way, and answers list, logs, on and off from what is saved", async () => {
    const { directory } = await savedThenRemoved();
    const at = ["--data-dir", directory];
    const probed = await tavi(["mcp", "probe", "mcp.raw", "--unsandboxed", ...at]);
    expect(probed.code).toBe(EXIT.unavailable);
    expect(probed.stderr).toContain(HINT);

    const listed = await tavi(["mcp", "list", ...at]);
    expect(listed.code, listed.stderr).toBe(EXIT.ok);
    expect(listed.stdout).toContain(`mcp.raw@1.0.0 (raw): unavailable`);
    expect(listed.stdout).toContain(`— ${HINT}`);
    expect((await tavi(["mcp", "logs", "mcp.raw", ...at])).code).toBe(EXIT.ok);
    expect((await tavi(["mcp", "off", ...at])).code).toBe(EXIT.ok);
    expect((await tavi(["mcp", "on", ...at])).code).toBe(EXIT.ok);
  });

  it("signs out without asking the server, and says why it was not revoked there", async () => {
    const { directory } = await savedThenRemoved();
    await signedIn(directory, "mcp.raw");
    const out = await tavi(["mcp", "logout", "mcp.raw", "--data-dir", directory]);
    expect(out.code, out.stderr).toBe(EXIT.ok);
    expect(out.stdout).toBe(`mcp.raw signed out: ${REVOKE_NEEDS_MCP_PACK}\n`);
    expect(await createLocalCredentialStore(directory).getSecret("plugins.mcp.raw.oauth")).toBeNull();
  });

  it("removes a signed-in server with tavi plugins remove, saying why its sign-in was not revoked at the server", async () => {
    const { directory } = await savedThenRemoved();
    const at = ["--data-dir", directory];
    await signedIn(directory, "mcp.raw");
    expect((await tavi(["plugins", "disable", "mcp.raw", ...at])).code).toBe(EXIT.ok);
    const removed = await tavi(["plugins", "remove", "mcp.raw", ...at]);
    expect(removed.code, removed.stderr).toBe(EXIT.ok);
    expect(removed.stdout).toContain("removed mcp.raw");
    expect(removed.stderr).toContain(`warning: ${REVOKE_NEEDS_MCP_PACK}`);
    expect(removed.stderr).not.toContain("did not confirm");
    expect(await createLocalCredentialStore(directory).getSecret("plugins.mcp.raw.oauth")).toBeNull();
    expect((await tavi(["mcp", "list", ...at])).stdout).toContain("no MCP servers");
  });
});

describe("an owner without the mcp pack", () => {
  it("starts no server and registers no MCP tool, runs a chat, and keeps the saved server, listed as unavailable", async () => {
    const fixture = await savedThenRemoved();
    const requests: ModelRequest[] = [];
    const runtime = await owner(fixture, requests);
    expect(runtime.tools.list().filter((tool) => tool.id.startsWith("mcp."))).toEqual([]);
    expect((await run(runtime, "task"))?.outcome.status).toBe("completed");
    expect(requests.length).toBeGreaterThan(0);

    const listed = await mcpCommand(runtime, { action: "list", workspaceId: "default" }, "operator");
    if (!listed.ok) throw new Error(JSON.stringify(listed));
    const servers = (listed.result as { readonly servers: McpServerList }).servers.servers;
    expect(servers).toEqual([expect.objectContaining({ pluginId: "mcp.raw", enabled: true, state: "unavailable", reason: HINT })]);

    // Anything that would reach the server through the client is refused with the same hint.
    const probed = await mcpCommand(runtime, { action: "probe", pluginId: "mcp.raw" }, "operator");
    expect(probed).toMatchObject({ ok: false, error: { code: "UNAVAILABLE", message: HINT } });
    await expect(runtime.mcp.supervisor.call("mcp.raw", "echo", { text: "x" }, { timeoutMs: 5_000 })).rejects.toThrow(HINT);
    expect(await runtime.mcp.analyzerTool("mcp.raw", "echo")).toEqual({ missing: HINT });
  });

  it("is reported by doctor: MCP not installed, the saved server unavailable with why", async () => {
    const fixture = await savedThenRemoved();
    const runtime = await owner(fixture);
    const doctor = (await buildDoctorDocument(runtime, { integrity: "skip" })) as unknown as {
      readonly mcp: { readonly installed: boolean; readonly note?: string; readonly servers: readonly Record<string, unknown>[] };
    };
    expect(doctor.mcp).toMatchObject({ installed: false, note: HINT });
    expect(doctor.mcp.servers).toEqual([expect.objectContaining({ state: "unavailable", reason: HINT, enabled: true })]);
    await runtime.close();

    const text = await tavi(["doctor", "--format", "text", "--data-dir", fixture.directory]);
    expect(text.stdout).toContain(`– ${HINT}`);
  });
});

describe("the mcp pack's load sites without it", () => {
  it.each([
    ["the MCP client", loadMcpClient],
    ["the SDK's OAuth helpers", loadMcpSdk],
    ["the schemas' AJV", loadMcpSchemas],
    ["undici", loadUndici],
  ])("refuses %s with how to install the pack", async (_name, load) => {
    await expect(load()).rejects.toMatchObject({ code: "UNAVAILABLE", message: HINT });
  });
});
