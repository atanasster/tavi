import { createHash, createHmac } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

import type { ChannelsListAnswer, ChannelsPayload, ModelRequest } from "@tavi/contracts";
import { freePort } from "@tavi/test-support";
import { describe, expect, it, vi } from "vitest";

import { channelDescriptorOf } from "../../src/features/channels/catalog.js";
import { channelSecretRef } from "../../src/features/channels/settings.js";
import { createLocalCredentialStore } from "../../src/features/credentials/store.js";
import { BUILTIN_CHANNELS } from "../../src/features/plugins/catalog.js";
import { writeSchedule } from "../../src/features/schedules/actions.js";
import { EXIT } from "../../src/main.js";
import { composeTaviRuntime } from "../../src/runtime/composition.js";
import type { TaviRuntime } from "../../src/runtime/types.js";
import { run, seeded } from "../router/router-fixtures.js";
import { resolvedCount } from "../support/missing-pack.js";
import {
  channelOwnerOptions,
  channels,
  expectChannelNotOffered,
  expectEmailTriggerIdle,
  impostorChannelPlugin,
  missingPackHarness,
  notInstalledHint,
  reopenedWithImpostor,
} from "../support/missing-pack-harness.js";
import { saveChannelConnection } from "../support/saved-channel.js";

/**
 * An install without the `mailgun` pack: the resolver and the importer are faked to "missing" for
 * `@tavi/plugin-mailgun` (it is really there, so a channel the owner installed would show). Mailgun receives mail
 * through a webhook on the owner's ingress, so beyond what Telegram's pack checks: a saved connection keeps its API key
 * and signing key, a delivery to its webhook is refused without being read (nothing listens for it unless something
 * else needs the listener), the owner's log says why, and an email trigger on it says it does not fire.
 */

const MAILGUN = "@tavi/plugin-mailgun";
vi.mock("../../src/shared/optional-import.js", async (importOriginal) =>
  (await import("../support/missing-pack.js")).fakeOptionalImport(await importOriginal()),
);

const HINT = notInstalledHint("tavi.mailgun");

const pack = missingPackHarness({ prefix: "tavi-mailgun-missing-", missing: [MAILGUN] });
const { directories, cleanup, tavi } = pack;

const CONNECTION = "mailgun-default";
/** Where `tavi channels add mailgun` keeps the two keys. */
const API_KEY = channelSecretRef(CONNECTION, "apiKey");
const SIGNING_KEY = channelSecretRef(CONNECTION, "webhookSigningKey");

/** The connection as `tavi channels add mailgun` saved it while the pack was installed. */
const SAVED = {
  connectionId: CONNECTION,
  providerId: "mailgun",
  workspaceId: "default",
  accountIdentity: "tavi@mail.example.com",
  settings: { domain: "mail.example.com" },
  credentialRefs: { apiKey: API_KEY, webhookSigningKey: SIGNING_KEY },
};

/** Its keys in the data directory's credential store. */
async function keysSaved(directory: string): Promise<void> {
  const store = createLocalCredentialStore(directory);
  await store.setSecret(API_KEY, "key-abc");
  await store.setSecret(SIGNING_KEY, "signing-abc");
}

/** Both keys, as the data directory keeps them. */
async function keys(directory: string): Promise<readonly (string | null)[]> {
  const store = createLocalCredentialStore(directory);
  return [await store.getSecret(API_KEY), await store.getSecret(SIGNING_KEY)];
}

interface OwnerOptions {
  readonly requests?: ModelRequest[];
  /** The ingress's port (never 8025, which may be taken on this machine). */
  readonly port?: number;
  /** A schedule's webhook on: the ingress then listens though no channel receives. */
  readonly scheduleWebhook?: boolean;
  /** The owner's log lines, warnings included. */
  readonly logs?: string[];
}

/** An owner over a seeded data directory with the connection saved, opening saved channels, its model scripted. */
async function owner(options: OwnerOptions = {}): Promise<TaviRuntime> {
  const { directory, store } = await seeded(cleanup);
  await keysSaved(directory);
  const repositories = store.asPort().repositories;
  const at = "2026-01-01T00:00:00.000Z";
  await repositories.messagingConnections.save({ ...SAVED, enabled: true, authState: "none" }, at);
  await repositories.channelIngress.set({ host: "127.0.0.1", port: options.port ?? (await freePort()) }, at);
  if (options.scheduleWebhook === true) {
    const schedule = await writeSchedule(
      repositories,
      { action: "add", name: "Deploys", prompt: "Check the deploy", at: "07:00", timezone: "UTC" },
      new Date(at),
    );
    await repositories.schedules.setWebhook({ scheduleId: schedule.scheduleId, secretHash: "0".repeat(64), now: at });
  }
  const { options: runtimeOptions, modelOverride } = channelOwnerOptions(
    directory,
    options.requests,
    options.logs === undefined ? undefined : { level: "warn", sink: (line: string) => void options.logs?.push(line) },
  );
  const runtime = await composeTaviRuntime(runtimeOptions, {
    store,
    channelFetch: {
      mailgun: vi.fn<typeof fetch>(async () => {
        throw new Error("no Mailgun channel is installed without the pack");
      }),
    },
    modelOverride,
  });
  cleanup.push(() => runtime.close());
  return runtime;
}

/** An inbound email as Mailgun posts it, signed with the connection's real signing key. */
function delivery(): { readonly body: string; readonly contentType: string } {
  const boundary = "----MailgunMissing";
  const timestamp = String(Math.floor(Date.now() / 1000));
  const token = "tok-missing";
  const fields: Record<string, string> = {
    timestamp,
    token,
    signature: createHmac("sha256", "signing-abc")
      .update(timestamp + token)
      .digest("hex"),
    sender: "ann@example.com",
    recipient: "tavi@mail.example.com",
    "stripped-text": "hello while the pack is missing",
    "message-headers": JSON.stringify([["Message-Id", "<missing@mail.example.com>"]]),
  };
  const body =
    Object.entries(fields)
      .map(([name, value]) => `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`)
      .join("") + `--${boundary}--\r\n`;
  return { body, contentType: `multipart/form-data; boundary=${boundary}` };
}

/** Posts the delivery to the connection's webhook on the ingress at `port`. */
async function post(port: number): Promise<Response> {
  const { body, contentType } = delivery();
  return await fetch(`http://127.0.0.1:${port}/hooks/${CONNECTION}/inbound`, {
    method: "POST",
    headers: { "content-type": contentType },
    body,
  });
}

describe("tavi.mailgun without the mailgun pack", () => {
  it("is listed as not installed, and enabling it is refused with how to install it", async () => {
    const at = ["--data-dir", directories.create()];
    await pack.expectNotInstalled("tavi.mailgun", at);
  });

  it("refuses its channel's code where it is needed, with how to install it", async () => {
    await expect(BUILTIN_CHANNELS.find((channel) => channel.pluginId === "tavi.mailgun")?.load()).rejects.toMatchObject({
      code: "UNAVAILABLE",
      message: HINT,
    });
  });

  it("is a broken install, not a missing pack, when the channel kit under an installed Mailgun package is missing", async () => {
    const { optionalImport } = await vi.importActual<typeof import("../../src/shared/optional-import.js")>(
      "../../src/shared/optional-import.js",
    );
    const kitMissing = Object.assign(
      new Error("Cannot find package '@tavi/channel-kit' imported from /app/node_modules/@tavi/plugin-mailgun/dist/channel.mjs"),
      {
        code: "ERR_MODULE_NOT_FOUND",
      },
    );
    await expect(optionalImport(`${MAILGUN}/channel`, MAILGUN, () => Promise.reject(kitMissing))).rejects.toBe(kitMissing);
  });
});

describe("tavi channels without the mailgun pack", () => {
  it("does not offer Mailgun, and refuses to add a connection with how to install it, exiting 4", async () => {
    await expectChannelNotOffered(pack, "mailgun", HINT);
  });

  it("lists a saved connection as closed, saying why; turns it off and on; refuses any other change with the hint; still removes it", async () => {
    const directory = directories.create();
    await saveChannelConnection(directory, SAVED);
    await keysSaved(directory);
    const at = ["--data-dir", directory];
    const row = `${CONNECTION}\tmailgun\tmailgun\ttavi@mail.example.com\t`;
    const listed = await tavi(["channels", "list", ...at]);
    expect(listed.code, listed.stderr).toBe(EXIT.ok);
    expect(listed.stdout).toContain(`${row}stopped\t${HINT}`);

    const off = await tavi(["channels", "disable", CONNECTION, ...at]);
    expect(off.code, off.stderr).toBe(EXIT.ok);
    expect((await tavi(["channels", "list", ...at])).stdout).toContain(`${row}disabled`);
    const on = await tavi(["channels", "enable", CONNECTION, ...at]);
    expect(on.code, on.stderr).toBe(EXIT.ok);
    expect((await tavi(["channels", "list", ...at])).stdout).toContain(`${row}stopped\t${HINT}`);

    writeFileSync(join(directory, "key"), "key-def");
    for (const change of [
      ["set", CONNECTION, "--name", "Mail"],
      ["secret", CONNECTION, "apiKey", "--file", join(directory, "key")],
      ["secret", CONNECTION, "webhookSigningKey", "--file", join(directory, "key")],
    ]) {
      const changed = await tavi(["channels", ...change, ...at]);
      expect(changed.code, `${change.join(" ")}: ${changed.stderr}`).toBe(EXIT.unavailable);
      expect(changed.stderr, change.join(" ")).toBe(`${HINT}\n`);
    }
    // Both keys stay as they were, for when the pack is back.
    expect(await keys(directory)).toEqual(["key-abc", "signing-abc"]);

    const removed = await tavi(["channels", "remove", CONNECTION, ...at]);
    expect(removed.code, removed.stderr).toBe(EXIT.ok);
    expect((await tavi(["channels", "list", ...at])).stdout).not.toContain(CONNECTION);
  });
});

describe("an owner without the mailgun pack", () => {
  it("composes no Mailgun plugin, keeps the saved connection closed with why and its keys, and runs a chat", async () => {
    const requests: ModelRequest[] = [];
    const runtime = await owner({ requests });
    expect(runtime.plugins.status("tavi.mailgun").phase).toBe("not_composed");
    expect(runtime.channels.statusOf(CONNECTION)).toMatchObject({ state: "stopped", detail: HINT });
    const listed = await channels<ChannelsListAnswer>(runtime, { action: "list", workspaceId: "default" });
    expect(listed.connections).toEqual([
      expect.objectContaining({
        connectionId: CONNECTION,
        enabled: true,
        status: expect.objectContaining({ state: "stopped", detail: HINT }),
      }),
    ]);
    expect(await keys(runtime.dataDirectory)).toEqual(["key-abc", "signing-abc"]);

    expect((await run(runtime, "task"))?.outcome.status).toBe("completed");
    expect(requests.length).toBeGreaterThan(0);
  });

  it("refuses a change, a test and a probe with how to install it; turns it off and on", async () => {
    const runtime = await owner();
    const on = { workspaceId: "default", connectionId: CONNECTION } as const;
    const save = { action: "save", ...on, providerId: "mailgun", settings: { domain: "mail.example.com" } } as const;
    for (const payload of [
      { ...save, enabled: true, secrets: { webhookSigningKey: "forged" } },
      { ...save, enabled: true, settings: { domain: "other.example.com" } },
      { action: "test", ...on, to: "you@example.com" },
      { action: "probe", ...on },
    ] satisfies ChannelsPayload[])
      await expect(channels(runtime, payload), payload.action).rejects.toMatchObject({ code: "UNAVAILABLE", message: HINT });
    expect(await keys(runtime.dataDirectory)).toEqual(["key-abc", "signing-abc"]);

    // Turned off as saved, and on again as a client that sends the defaults does (the region's, which the save added).
    await channels(runtime, { ...save, enabled: false });
    expect((await runtime.store.asPort().repositories.messagingConnections.get(CONNECTION))?.enabled).toBe(false);
    await channels(runtime, { ...save, enabled: true, settings: { domain: "mail.example.com", region: "us" } });
    await channels(runtime, { ...save, enabled: false });
    await channels(runtime, { ...save, enabled: true });
    expect(runtime.channels.statusOf(CONNECTION)).toMatchObject({ state: "stopped", detail: HINT });
  });

  it("opens no webhook listener for the connection: a delivery finds nothing listening", async () => {
    const port = await freePort();
    await owner({ port });
    await expect(post(port)).rejects.toThrow();
  });

  it("refuses a signed delivery to its webhook unread, as for any unknown connection, and logs why once", async () => {
    const port = await freePort();
    const logs: string[] = [];
    const runtime = await owner({ port, scheduleWebhook: true, logs });
    // The ingress listens for the schedule's webhook; the connection's route is not served.
    const before = resolvedCount(MAILGUN);
    let afterFirst = before;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const answer = await post(port);
      expect(answer.status).toBe(404);
      expect(await answer.text()).toBe("not found");
      // The resolver is asked at most once, for the first refusal: the answer is kept per channel, and later refusals
      // are throttled before the owner is asked at all.
      if (attempt === 0) afterFirst = resolvedCount(MAILGUN);
      else expect(resolvedCount(MAILGUN)).toBe(afterFirst);
    }
    expect(afterFirst - before).toBe(1);
    const afterDeliveries = resolvedCount(MAILGUN);
    // A made-up connection is answered the same, so the refusal tells a caller nothing about this install.
    const unknown = await fetch(`http://127.0.0.1:${port}/hooks/mailgun-nosuch/inbound`, { method: "POST", body: "x" });
    expect(unknown.status).toBe(404);
    expect(await unknown.text()).toBe("not found");
    // A made-up id asks no resolver.
    expect(resolvedCount(MAILGUN)).toBe(afterDeliveries);
    // Nothing reached the inbox (the key the Mailgun connector would have recorded the email under).
    const eventKey = `mail:${createHash("sha256").update("ann@example.com\n<missing@mail.example.com>").digest("hex")}`;
    expect(await runtime.store.asPort().repositories.messagingInbox.get(CONNECTION, eventKey)).toBeUndefined();
    // The owner says why, once for the two deliveries, and nothing for the made-up connection.
    const refused = logs.filter((line) => line.includes("a request to a connection that stays closed was refused"));
    expect(refused).toHaveLength(1);
    expect(refused[0]).toContain(CONNECTION);
    expect(refused[0]).toContain(HINT);
    expect(logs.some((line) => line.includes("mailgun-nosuch"))).toBe(false);
  });

  it("says an email trigger on the connection does not fire, in the schedule and in doctor", async () => {
    const runtime = await owner();
    await expectEmailTriggerIdle(runtime, { connectionId: CONNECTION, pluginId: "tavi.mailgun", packageName: MAILGUN, hint: HINT });
  });
});

/** A third-party plugin that declares a `mailgun` channel: what would receive a saved connection's keys and its mail. */
const impostor = (directory: string): string =>
  impostorChannelPlugin(directory, "acme.mailgun", "Another Mailgun", {
    providerId: "mailgun",
    label: "Mailgun",
    kind: "email",
    description: "Mailgun, another way.",
    settings: [],
    auth: {
      kind: "secrets",
      fields: [
        { key: "apiKey", label: "API key" },
        { key: "webhookSigningKey", label: "Signing key" },
      ],
    },
    sender: { label: "Address", placeholder: "a@b.c", pattern: ".+@.+", normalize: "lowercase", authentication: "per-message" },
    target: { label: "Address", placeholder: "a@b.c", pattern: ".+@.+", normalize: "lowercase" },
    ingress: [{ name: "inbound", methods: ["POST"], scope: "connection", maxBodyBytes: 1024 }],
  });

describe("a channel plugin without the mailgun pack", () => {
  it("may not take the mailgun provider id while tavi.mailgun is enabled, and is refused before its code runs", async () => {
    const runtime = await reopenedWithImpostor(pack, await owner(), impostor(directories.create()), "acme.mailgun");
    expect(runtime.plugins.status("acme.mailgun").error).toMatch(/its channel mailgun is already installed/);
    expect(channelDescriptorOf("mailgun")).toBeUndefined();
    expect(runtime.channels.statusOf(CONNECTION)).toMatchObject({ state: "stopped", detail: HINT });
    // Its keys are never handed to the other plugin: they stay saved for when the pack is back.
    expect(await keys(runtime.dataDirectory)).toEqual(["key-abc", "signing-abc"]);
  });
});
