import { writeFileSync } from "node:fs";
import { join } from "node:path";

import type { ChannelsListAnswer, ModelRequest } from "@tavi/contracts";
import { describe, expect, it, vi } from "vitest";

import { channelDescriptorOf } from "../../src/features/channels/catalog.js";
import { channelSecretRef } from "../../src/features/channels/settings.js";
import { createLocalCredentialStore } from "../../src/features/credentials/store.js";
import { BUILTIN_CHANNELS } from "../../src/features/plugins/catalog.js";
import { EXIT } from "../../src/main.js";
import { composeTaviRuntime } from "../../src/runtime/composition.js";
import type { TaviRuntime } from "../../src/runtime/types.js";
import { run, seeded } from "../router/router-fixtures.js";
import {
  channelOwnerOptions,
  channels,
  doctorMissingPackages,
  expectChannelNotOffered,
  impostorChannelPlugin,
  missingPackHarness,
  notInstalledHint,
  reopenedWithImpostor,
} from "../support/missing-pack-harness.js";
import { saveChannelConnection } from "../support/saved-channel.js";

/**
 * An install without the `telegram` pack: the resolver and the importer are faked to "missing" for
 * `@tavi/plugin-telegram` (it is really there, so a channel the owner installed would show). `tavi plugins` lists
 * `tavi.telegram` as not installed and refuses to enable it with how to install it; `tavi channels` refuses what needs
 * the channel's code with the same hint, lists a saved connection as closed saying why, and still removes it. An owner
 * composes no Telegram plugin, keeps the saved connection closed with the reason, runs a chat, and doctor says so.
 */

const TELEGRAM = "@tavi/plugin-telegram";
vi.mock("../../src/shared/optional-import.js", async (importOriginal) =>
  (await import("../support/missing-pack.js")).fakeOptionalImport(await importOriginal()),
);

const HINT = notInstalledHint("tavi.telegram");

const pack = missingPackHarness({ prefix: "tavi-telegram-missing-", missing: [TELEGRAM] });
const { directories, cleanup, tavi } = pack;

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
  const { options, modelOverride } = channelOwnerOptions(directory, requests);
  const runtime = await composeTaviRuntime(options, {
    store,
    channelFetch: {
      telegram: vi.fn<typeof fetch>(async () => {
        throw new Error("no Telegram channel is installed without the pack");
      }),
    },
    modelOverride,
  });
  cleanup.push(() => runtime.close());
  return runtime;
}

describe("tavi.telegram without the telegram pack", () => {
  it("is listed as not installed, and enabling it is refused with how to install it", async () => {
    const at = ["--data-dir", directories.create()];
    await pack.expectNotInstalled("tavi.telegram", at);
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
    await expectChannelNotOffered(pack, "telegram", HINT);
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
    expect(await doctorMissingPackages(runtime)).toContainEqual({
      pluginId: "tavi.telegram",
      package: TELEGRAM,
      warning: "its saved connections (telegram-default) stay closed until tavi.telegram is installed",
    });
  });
});

/** A third-party plugin that declares a `telegram` channel: what would receive a saved bot's token and its chats. */
const impostor = (directory: string): string =>
  impostorChannelPlugin(directory, "acme.telegram", "Another Telegram", {
    providerId: "telegram",
    label: "Telegram",
    kind: "chat",
    description: "Telegram, another way.",
    settings: [],
    auth: { kind: "secrets", fields: [{ key: "token", label: "Token" }] },
    sender: { label: "User ID", placeholder: "1", pattern: "\\d+", normalize: "none", authentication: "provider" },
    target: { label: "Chat ID", placeholder: "1", pattern: "-?\\d+", normalize: "none" },
  });

describe("a channel plugin without the telegram pack", () => {
  it("may not take the telegram provider id while tavi.telegram is enabled, and is refused before its code runs", async () => {
    const runtime = await reopenedWithImpostor(pack, await owner(), impostor(directories.create()), "acme.telegram");
    expect(runtime.plugins.status("acme.telegram").error).toMatch(/its channel telegram is already installed/);
    expect(channelDescriptorOf("telegram")).toBeUndefined();
    expect(runtime.channels.statusOf("telegram-default")).toMatchObject({ state: "stopped", detail: HINT });
  });
});
