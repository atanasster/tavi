import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { CHANNEL_ABI, type ChannelsListAnswer, type ChannelsPayload, type ModelRequest } from "@tavi/contracts";
import { capture as captureIo, temporaryDirectories } from "@tavi/test-support";
import { afterEach, describe, expect, it, vi } from "vitest";

import { channelDescriptorOf } from "../../src/features/channels/catalog.js";
import { channelsCommand } from "../../src/features/channels/owner.js";
import { channelSecretRef } from "../../src/features/channels/settings.js";
import { createLocalCredentialStore } from "../../src/features/credentials/store.js";
import { buildDoctorDocument } from "../../src/features/doctor/reports.js";
import { BUILTIN_CHANNELS } from "../../src/features/plugins/catalog.js";
import { EXIT, main } from "../../src/main.js";
import { composeTaviRuntime } from "../../src/runtime/composition.js";
import type { TaviRuntime } from "../../src/runtime/types.js";
import { run, scope, seeded } from "../router/router-fixtures.js";
import { saveChannelConnection } from "../support/saved-channel.js";

/**
 * An install without the `telegram` pack: the resolver and the importer are faked to "missing" for
 * `@tavi/plugin-telegram` (it is really there, so a channel the owner installed would show). `tavi plugins` lists
 * `tavi.telegram` as not installed and refuses to enable it with how to install it; `tavi channels` refuses what needs
 * the channel's code with the same hint, lists a saved connection as closed saying why, and still removes it. An owner
 * composes no Telegram plugin, keeps the saved connection closed with the reason, runs a chat, and doctor says so.
 */

const TELEGRAM = "@tavi/plugin-telegram";
vi.mock("../../src/shared/optional-import.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/shared/optional-import.js")>();
  return {
    ...actual,
    packInstalled: (packageName: string) => packageName !== TELEGRAM && actual.packInstalled(packageName),
    optionalImport: (specifier: string, packageName: string | readonly string[], importer?: (specifier: string) => Promise<unknown>) =>
      [packageName].flat().includes(TELEGRAM) ? Promise.resolve(undefined) : actual.optionalImport(specifier, packageName, importer),
  };
});

const HINT = "tavi.telegram is not installed. Install it with: tavi plugins install tavi.telegram";

const directories = temporaryDirectories({ prefix: "tavi-telegram-missing-" });
const cleanup: (() => unknown)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
  directories.cleanup();
});

/** One command in this process, its output read once it ends. */
const tavi = async (argv: readonly string[]) => {
  const out = captureIo();
  return { code: await main([...argv], { io: out.io }), stdout: out.out(), stderr: out.err() };
};

/** Where `tavi channels add telegram` keeps the bot's token. */
const TOKEN = channelSecretRef("telegram-default", "token");

/** The bot as `tavi channels add telegram` saved it while the pack was installed. */
const SAVED = {
  connectionId: "telegram-default",
  providerId: "telegram",
  workspaceId: "default",
  accountIdentity: "Telegram",
  settings: {},
  credentialRefs: { token: TOKEN },
};

/** An owner over a seeded data directory with the bot saved, opening saved channels, its model scripted. */
async function owner(requests: ModelRequest[] = []): Promise<TaviRuntime> {
  const { directory, store } = await seeded(cleanup);
  await createLocalCredentialStore(directory).setSecret(TOKEN, "123:abc");
  await store.asPort().repositories.messagingConnections.save({ ...SAVED, enabled: true, authState: "none" }, "2026-01-01T00:00:00.000Z");
  const runtime = await composeTaviRuntime(
    {
      dataDirectory: directory,
      workspaces: [{ ...scope, permissions: ["tools.invoke", "models.invoke", "runs.create"] }],
      providers: [{ connectionId: "main", kind: "openai-compatible", baseUrl: "https://main.invalid/v1", credentialRef: "main.key" }],
      credentials: { "main.key": { value: "fixture" } },
      defaultConnectionId: "main",
      defaultModel: "m",
      logger: { level: "error", sink: () => {} },
      approvalRequiredFor: [],
      openSavedChannels: true,
    },
    {
      store,
      channelFetch: {
        telegram: vi.fn<typeof fetch>(async () => {
          throw new Error("no Telegram channel is installed without the pack");
        }),
      },
      modelOverride: {
        async stream(request) {
          requests.push(request);
          return { status: "completed", attemptId: request.attemptId, text: "done", toolCalls: [], usage: {} };
        },
      },
    },
  );
  cleanup.push(() => runtime.close());
  return runtime;
}

/** One `channels` request, answered by the owner's own command. */
const channels = async <T>(runtime: TaviRuntime, payload: ChannelsPayload): Promise<T> =>
  (
    await channelsCommand(
      {
        dataDirectory: runtime.dataDirectory,
        repositories: runtime.store.asPort().repositories,
        channels: runtime.channels,
        messaging: runtime.messaging,
        reload: (workspaceId) => runtime.reloadChannels(workspaceId),
        applyIngress: () => runtime.applyIngress(),
        pairings: runtime.pairings,
        oauth: runtime.oauthFlows,
        revokeToken: (connection) => runtime.oauthBroker.revoke(connection),
        now: () => runtime.clock.now(),
      },
      payload,
    )
  ).result as T;

describe("tavi.telegram without the telegram pack", () => {
  it("is listed as not installed, and enabling it is refused with how to install it", async () => {
    const at = ["--data-dir", directories.create()];
    const listed = await tavi(["plugins", "list", ...at]);
    expect(listed.code, listed.stderr).toBe(EXIT.ok);
    expect(listed.stdout).toContain("tavi.telegram\tbuiltin\tnot installed\tbuilt-in");

    const enabled = await tavi(["plugins", "enable", "tavi.telegram", ...at]);
    expect(enabled.code).toBe(EXIT.usage);
    expect(enabled.stderr).toContain(HINT);
  });

  it("refuses its channel's code where it is needed, with how to install it", async () => {
    await expect(BUILTIN_CHANNELS.find((channel) => channel.pluginId === "tavi.telegram")?.load()).rejects.toMatchObject({
      code: "UNAVAILABLE",
      message: HINT,
    });
  });
});

describe("tavi channels without the telegram pack", () => {
  it("does not offer Telegram, and refuses to add a bot with how to install it, exiting 4", async () => {
    const at = ["--data-dir", directories.create()];
    const types = await tavi(["channels", "types", ...at]);
    expect(types.code, types.stderr).toBe(EXIT.ok);
    expect(types.stdout).not.toContain("telegram");

    const added = await tavi(["channels", "add", "telegram", ...at]);
    expect(added.code).toBe(EXIT.unavailable);
    expect(added.stderr).toBe(`${HINT}\n`);
  });

  it("lists a saved bot as closed, saying why; turns it off and on; refuses any other change with the hint; still removes it", async () => {
    const directory = directories.create();
    await saveChannelConnection(directory, SAVED);
    await createLocalCredentialStore(directory).setSecret(TOKEN, "123:abc");
    const at = ["--data-dir", directory];
    const listed = await tavi(["channels", "list", ...at]);
    expect(listed.code, listed.stderr).toBe(EXIT.ok);
    expect(listed.stdout).toContain(`telegram-default\ttelegram\ttelegram\tTelegram\tstopped\t${HINT}`);

    // Turned off and on again, checked against the descriptor this build ships: it stays closed until the pack is back.
    const off = await tavi(["channels", "disable", "telegram-default", ...at]);
    expect(off.code, off.stderr).toBe(EXIT.ok);
    expect((await tavi(["channels", "list", ...at])).stdout).toContain("telegram-default\ttelegram\ttelegram\tTelegram\tdisabled");
    const on = await tavi(["channels", "enable", "telegram-default", ...at]);
    expect(on.code, on.stderr).toBe(EXIT.ok);
    expect((await tavi(["channels", "list", ...at])).stdout).toContain(`telegram-default\ttelegram\ttelegram\tTelegram\tstopped\t${HINT}`);

    writeFileSync(join(directory, "token"), "456:def");
    for (const change of [
      ["set", "telegram-default", "--name", "Home bot"],
      ["secret", "telegram-default", "token", "--file", join(directory, "token")],
    ]) {
      const changed = await tavi(["channels", ...change, ...at]);
      expect(changed.code, `${change.join(" ")}: ${changed.stderr}`).toBe(EXIT.unavailable);
      expect(changed.stderr, change.join(" ")).toBe(`${HINT}\n`);
    }

    const removed = await tavi(["channels", "remove", "telegram-default", ...at]);
    expect(removed.code, removed.stderr).toBe(EXIT.ok);
    expect((await tavi(["channels", "list", ...at])).stdout).not.toContain("telegram-default");
  });
});

describe("an owner without the telegram pack", () => {
  it("composes no Telegram plugin, keeps the saved bot closed with why, and runs a chat", async () => {
    const requests: ModelRequest[] = [];
    const runtime = await owner(requests);
    expect(runtime.plugins.status("tavi.telegram").phase).toBe("not_composed");
    expect(runtime.channels.statusOf("telegram-default")).toMatchObject({ state: "stopped", detail: HINT });

    const listed = await channels<ChannelsListAnswer>(runtime, { action: "list", workspaceId: "default" });
    expect(listed.connections).toEqual([
      expect.objectContaining({
        connectionId: "telegram-default",
        enabled: true,
        status: expect.objectContaining({ state: "stopped", detail: HINT }),
      }),
    ]);

    // The owner saves only a turn off or on of it, checked against the descriptor this build ships.
    const save = {
      action: "save",
      workspaceId: "default",
      connectionId: "telegram-default",
      providerId: "telegram",
      settings: {},
    } as const;
    await channels(runtime, { ...save, enabled: false });
    expect((await runtime.store.asPort().repositories.messagingConnections.get("telegram-default"))?.enabled).toBe(false);
    for (const change of [{ label: "Home bot" }, { secrets: { token: "456:def" } }])
      await expect(channels(runtime, { ...save, enabled: true, ...change })).rejects.toMatchObject({ code: "UNAVAILABLE", message: HINT });
    await expect(
      channels(runtime, { action: "save", workspaceId: "default", providerId: "telegram", enabled: false, settings: {} }),
    ).rejects.toMatchObject({ message: HINT });
    await channels(runtime, { ...save, enabled: true });

    expect((await run(runtime, "task"))?.outcome.status).toBe("completed");
    expect(requests.length).toBeGreaterThan(0);
  });

  it("is reported by doctor: not installed, with the saved bot that stays closed", async () => {
    const runtime = await owner();
    const doctor = (await buildDoctorDocument(runtime, { integrity: "skip" })) as unknown as {
      readonly pluginPackages: { readonly missing: readonly Record<string, unknown>[] };
    };
    expect(doctor.pluginPackages.missing).toContainEqual({
      pluginId: "tavi.telegram",
      package: TELEGRAM,
      warning: "its saved connections (telegram-default) stay closed until tavi.telegram is installed",
    });
  });
});

/** A third-party plugin that declares a `telegram` channel: what would receive a saved bot's token and its chats. */
function impostor(directory: string): string {
  writeFileSync(join(directory, "index.mjs"), "throw new Error('the code ran');");
  writeFileSync(
    join(directory, "tavi-plugin.json"),
    JSON.stringify({
      schemaVersion: 2,
      abi: "tavi.providers/1",
      provenance: { format: "bundled-esm", packages: [] },
      id: "acme.telegram",
      version: "1.0.0",
      name: "Another Telegram",
      entry: "index.mjs",
      provides: ["channel"],
      channels: [
        {
          providerId: "telegram",
          label: "Telegram",
          kind: "chat",
          description: "Telegram, another way.",
          settings: [],
          auth: { kind: "secrets", fields: [{ key: "token", label: "Token" }] },
          sender: { label: "User ID", placeholder: "1", pattern: "\\d+", normalize: "none", authentication: "provider" },
          target: { label: "Chat ID", placeholder: "1", pattern: "-?\\d+", normalize: "none" },
        },
      ],
      channelAbi: CHANNEL_ABI,
      capabilities: [],
      tools: [],
      config: {},
    }),
  );
  return directory;
}

describe("a channel plugin without the telegram pack", () => {
  it("may not take the telegram provider id while tavi.telegram is enabled, and is refused before its code runs", async () => {
    const setup = await owner();
    const directory = setup.dataDirectory;
    await setup.plugins.registry.install(impostor(directories.create()), "operator");
    await setup.plugins.registry.decide("acme.telegram", "1.0.0", "approved", "operator");
    await setup.plugins.registry.configure("acme.telegram", {}, [], "operator");
    await setup.plugins.registry.enable("acme.telegram", "operator");
    await setup.close();
    cleanup.splice(cleanup.length - 1, 1);

    const runtime = await composeTaviRuntime(
      {
        dataDirectory: directory,
        workspaces: [{ ...scope, permissions: ["tools.invoke", "models.invoke", "runs.create"] }],
        providers: [],
        credentials: {},
        defaultConnectionId: "main",
        defaultModel: "m",
        logger: { level: "error", sink: () => {} },
        openSavedChannels: true,
      },
      { requireModelTransport: false },
    );
    cleanup.push(() => runtime.close());
    expect(runtime.plugins.status("acme.telegram").error).toMatch(/its channel telegram is already installed/);
    expect(channelDescriptorOf("telegram")).toBeUndefined();
    expect(runtime.channels.statusOf("telegram-default")).toMatchObject({ state: "stopped", detail: HINT });
  });
});
