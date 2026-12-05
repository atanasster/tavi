import { writeFileSync } from "node:fs";
import { join } from "node:path";

import {
  CHANNEL_ABI,
  type ChannelsDeleteAnswer,
  type ChannelsListAnswer,
  type ChannelsOAuthDisconnectAnswer,
  type ChannelsPayload,
  type ModelRequest,
} from "@tavi/contracts";
import { capture as captureIo, temporaryDirectories } from "@tavi/test-support";
import { afterEach, describe, expect, it, vi } from "vitest";

import { oauthClientCredentialRefs } from "../../src/features/apps/oauth-clients.js";
import { channelDescriptorOf } from "../../src/features/channels/catalog.js";
import { savedGrantProviderOf } from "../../src/features/channels/oauth.js";
import { channelsCommand } from "../../src/features/channels/owner.js";
import { createLocalCredentialStore } from "../../src/features/credentials/store.js";
import { buildDoctorDocument } from "../../src/features/doctor/reports.js";
import { oauthTokenRef } from "../../src/features/oauth/flow.js";
import { BUILTIN_CHANNELS } from "../../src/features/plugins/catalog.js";
import { scheduleShow, writeSchedule } from "../../src/features/schedules/actions.js";
import { scheduleEmailTriggerText, setScheduleEmailTrigger } from "../../src/features/schedules/email-trigger.js";
import { EXIT, main } from "../../src/main.js";
import { composeTaviRuntime } from "../../src/runtime/composition.js";
import type { TaviRuntime } from "../../src/runtime/types.js";
import { run, scope, seeded } from "../router/router-fixtures.js";
import { saveChannelConnection } from "../support/saved-channel.js";

/**
 * An install without the `gmail` pack: the resolver and the importer are faked to "missing" for `@tavi/plugin-gmail`
 * (it is really there, so a channel the owner installed would show). Gmail signs in with Google, so beyond what
 * Telegram's pack checks: a saved, signed-in Gmail connection keeps its token and its place in Google's shared grant,
 * signing it in, its OAuth client and testing it are refused with how to install the pack, signing it out or removing
 * it deletes its token here only (never revoked at Google, saying why), and an email trigger on it says it does not
 * fire, in `schedules show` and in doctor.
 */

const GMAIL = "@tavi/plugin-gmail";
vi.mock("../../src/shared/optional-import.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/shared/optional-import.js")>();
  return {
    ...actual,
    packInstalled: (packageName: string) => packageName !== GMAIL && actual.packInstalled(packageName),
    optionalImport: (specifier: string, packageName: string | readonly string[], importer?: (specifier: string) => Promise<unknown>) =>
      [packageName].flat().includes(GMAIL) ? Promise.resolve(undefined) : actual.optionalImport(specifier, packageName, importer),
  };
});

const HINT = "tavi.gmail is not installed. Install it with: tavi plugins install tavi.gmail";
const NOT_REVOKED = `its sign-in was removed here only, not revoked at Gmail: ${HINT}`;

const directories = temporaryDirectories({ prefix: "tavi-gmail-missing-" });
const cleanup: (() => unknown)[] = [];
afterEach(async () => {
  vi.unstubAllGlobals();
  for (const close of cleanup.splice(0).reverse()) await close();
  directories.cleanup();
});

/** One command in this process, its output read once it ends. */
const tavi = async (argv: readonly string[]) => {
  const out = captureIo();
  return { code: await main([...argv], { io: out.io }), stdout: out.out(), stderr: out.err() };
};

const CONNECTION = "gmail-default";
/** Where the sign-in keeps the account's Google token. */
const TOKEN = oauthTokenRef(CONNECTION);
const TOKEN_VALUE = JSON.stringify({ accessToken: "ya29.a", refreshToken: "1//r", scopes: ["openid"], tokenType: "Bearer" });
/** The OAuth client Google's apps share. */
const CLIENT = oauthClientCredentialRefs("google");

/** The account as `tavi channels add gmail` and its sign-in saved it while the pack was installed. */
const SAVED = {
  connectionId: CONNECTION,
  providerId: "gmail",
  workspaceId: "default",
  accountIdentity: "me@example.com",
  settings: { label: "tavi", receive: true },
  credentialRefs: { oauth: TOKEN },
};

/** Its token, and the shared Google client it signed in with, in the data directory's credential store. */
async function signedIn(directory: string): Promise<void> {
  const store = createLocalCredentialStore(directory);
  await store.setSecret(TOKEN, TOKEN_VALUE);
  await store.setSecret(CLIENT.id, "123-abc.apps.googleusercontent.com");
}

/** Any request to Google: none goes out while the pack is missing. */
function googleWatched(): ReturnType<typeof vi.fn<typeof fetch>> {
  const fetched = vi.fn<typeof fetch>(async () => {
    throw new Error("nothing goes to Google without the gmail pack");
  });
  vi.stubGlobal("fetch", fetched);
  return fetched;
}

/** An owner over a seeded data directory with the account saved and signed in, opening saved channels. */
async function owner(requests: ModelRequest[] = [], oauthFetch = googleWatched()): Promise<TaviRuntime> {
  const { directory, store } = await seeded(cleanup);
  await signedIn(directory);
  await store
    .asPort()
    .repositories.messagingConnections.save({ ...SAVED, enabled: true, authState: "connected" }, "2026-01-01T00:00:00.000Z");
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
      oauthFetchOverride: oauthFetch,
      channelFetch: { gmail: oauthFetch },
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
        revokeToken: (connection, options) => runtime.oauthBroker.revoke(connection, options),
        now: () => runtime.clock.now(),
      },
      payload,
    )
  ).result as T;

describe("tavi.gmail without the gmail pack", () => {
  it("is listed as not installed, and enabling it is refused with how to install it", async () => {
    const at = ["--data-dir", directories.create()];
    const listed = await tavi(["plugins", "list", ...at]);
    expect(listed.code, listed.stderr).toBe(EXIT.ok);
    expect(listed.stdout).toContain("tavi.gmail\tbuiltin\tnot installed\tbuilt-in");

    const enabled = await tavi(["plugins", "enable", "tavi.gmail", ...at]);
    expect(enabled.code).toBe(EXIT.usage);
    expect(enabled.stderr).toContain(HINT);
  });

  it("refuses its channel's code where it is needed, with how to install it", async () => {
    await expect(BUILTIN_CHANNELS.find((channel) => channel.pluginId === "tavi.gmail")?.load()).rejects.toMatchObject({
      code: "UNAVAILABLE",
      message: HINT,
    });
  });

  it("keeps a saved account in Google's shared grant, so revoking another Google app weighs it", () => {
    expect(channelDescriptorOf("gmail")).toBeUndefined();
    expect(savedGrantProviderOf("gmail")).toBe("google");
  });
});

describe("tavi channels without the gmail pack", () => {
  it("does not offer Gmail, and refuses to add an account with how to install it, exiting 4", async () => {
    const at = ["--data-dir", directories.create()];
    const types = await tavi(["channels", "types", ...at]);
    expect(types.code, types.stderr).toBe(EXIT.ok);
    expect(types.stdout).not.toContain("gmail");

    const added = await tavi(["channels", "add", "gmail", ...at]);
    expect(added.code).toBe(EXIT.unavailable);
    expect(added.stderr).toBe(`${HINT}\n`);
  });

  it("keeps a signed-in account and its token; turns it off and on; refuses a sign-in or a change; signs it out here only", async () => {
    const fetched = googleWatched();
    const directory = directories.create();
    await saveChannelConnection(directory, { ...SAVED, authState: "connected" });
    await signedIn(directory);
    const at = ["--data-dir", directory];
    const listed = await tavi(["channels", "list", ...at]);
    expect(listed.code, listed.stderr).toBe(EXIT.ok);
    expect(listed.stdout).toContain(`${CONNECTION}\tgmail\tgmail\tme@example.com\tstopped\t${HINT}`);

    for (const turn of ["disable", "enable"]) {
      const turned = await tavi(["channels", turn, CONNECTION, ...at]);
      expect(turned.code, `${turn}: ${turned.stderr}`).toBe(EXIT.ok);
    }
    expect(await createLocalCredentialStore(directory).getSecret(TOKEN)).toBe(TOKEN_VALUE);

    for (const change of [
      ["set", CONNECTION, "--name", "Inbox"],
      ["connect", CONNECTION],
    ]) {
      const changed = await tavi(["channels", ...change, ...at]);
      expect(changed.code, `${change.join(" ")}: ${changed.stderr}`).toBe(EXIT.unavailable);
      expect(changed.stderr, change.join(" ")).toBe(`${HINT}\n`);
    }
    expect(await createLocalCredentialStore(directory).getSecret(TOKEN)).toBe(TOKEN_VALUE);

    // Signed out: the token goes here, the grant at Google is left, and it says why.
    const out = await tavi(["channels", "disconnect", CONNECTION, ...at]);
    expect(out.code, out.stderr).toBe(EXIT.ok);
    expect(out.stdout).toBe(`signed ${CONNECTION} out of Gmail; ${NOT_REVOKED}\n`);
    expect(await createLocalCredentialStore(directory).getSecret(TOKEN)).toBeNull();
    expect((await tavi(["channels", "list", ...at])).stdout).toContain(CONNECTION);
    // The shared client stays for Google's other apps.
    expect(await createLocalCredentialStore(directory).getSecret(CLIENT.id)).toBe("123-abc.apps.googleusercontent.com");
    expect(fetched).not.toHaveBeenCalled();

    const removed = await tavi(["channels", "remove", CONNECTION, ...at]);
    expect(removed.code, removed.stderr).toBe(EXIT.ok);
    expect((await tavi(["channels", "list", ...at])).stdout).not.toContain(CONNECTION);
  });

  it("removes a signed-in account, deleting its token here only and saying why", async () => {
    const fetched = googleWatched();
    const directory = directories.create();
    await saveChannelConnection(directory, { ...SAVED, authState: "connected" });
    await signedIn(directory);
    const removed = await tavi(["channels", "remove", CONNECTION, "--data-dir", directory]);
    expect(removed.code, removed.stderr).toBe(EXIT.ok);
    expect(removed.stdout).toBe(`removed ${CONNECTION}; ${NOT_REVOKED}\n`);
    expect(await createLocalCredentialStore(directory).getSecret(TOKEN)).toBeNull();
    expect(fetched).not.toHaveBeenCalled();
  });
});

describe("an owner without the gmail pack", () => {
  it("composes no Gmail plugin, keeps the saved account closed with why, and runs a chat", async () => {
    const requests: ModelRequest[] = [];
    const runtime = await owner(requests);
    expect(runtime.plugins.status("tavi.gmail").phase).toBe("not_composed");
    expect(runtime.channels.statusOf(CONNECTION)).toMatchObject({ state: "stopped", detail: HINT });
    const listed = await channels<ChannelsListAnswer>(runtime, { action: "list", workspaceId: "default" });
    expect(listed.connections).toEqual([
      expect.objectContaining({ connectionId: CONNECTION, status: expect.objectContaining({ state: "stopped", detail: HINT }) }),
    ]);
    expect((await run(runtime, "task"))?.outcome.status).toBe("completed");
    expect(requests.length).toBeGreaterThan(0);
  });

  it("refuses a sign-in, its OAuth client, a test and a probe with how to install it, keeping the token and the client", async () => {
    const fetched = googleWatched();
    const runtime = await owner([], fetched);
    const on = { workspaceId: "default", connectionId: CONNECTION } as const;
    for (const payload of [
      { action: "oauth-start", ...on, origin: "http://127.0.0.1:4000" },
      { action: "oauth-client", providerId: "gmail", clientId: "456-def.apps.googleusercontent.com" },
      { action: "oauth-client-clear", providerId: "gmail" },
      { action: "test", ...on, to: "you@example.com" },
      { action: "probe", ...on },
    ] satisfies ChannelsPayload[])
      await expect(channels(runtime, payload), payload.action).rejects.toMatchObject({ code: "UNAVAILABLE", message: HINT });
    const credentials = createLocalCredentialStore(runtime.dataDirectory);
    expect(await credentials.getSecret(TOKEN)).toBe(TOKEN_VALUE);
    expect(await credentials.getSecret(CLIENT.id)).toBe("123-abc.apps.googleusercontent.com");
    expect(fetched).not.toHaveBeenCalled();
  });

  it("signs the account out and removes it, deleting its token here only, never at Google, saying why", async () => {
    const fetched = googleWatched();
    const runtime = await owner([], fetched);
    const out = await channels<ChannelsOAuthDisconnectAnswer>(runtime, {
      action: "oauth-disconnect",
      workspaceId: "default",
      connectionId: CONNECTION,
    });
    expect(out).toEqual({ ok: true, keptBy: [], notRevoked: NOT_REVOKED });
    expect(await createLocalCredentialStore(runtime.dataDirectory).getSecret(TOKEN)).toBeNull();
    expect(await runtime.store.asPort().repositories.messagingConnections.get(CONNECTION)).toMatchObject({ authState: "revoked" });

    // Signed out, there is nothing left to revoke: the removal says nothing of it.
    const removed = await channels<ChannelsDeleteAnswer>(runtime, { action: "delete", workspaceId: "default", connectionId: CONNECTION });
    expect(removed).toEqual({ ok: true });
    expect(fetched).not.toHaveBeenCalled();
  });

  it("says an email trigger on the account does not fire, in the schedule and in doctor", async () => {
    const runtime = await owner();
    const repositories = runtime.store.asPort().repositories;
    const schedule = await writeSchedule(
      repositories,
      { action: "add", name: "Invoices", prompt: "Summarise the invoice", at: "07:00", timezone: "UTC" },
      new Date("2026-10-29T08:00:00.000Z"),
    );
    // Turned on, it is saved, and the answer says it does not fire.
    const on = await setScheduleEmailTrigger(
      repositories,
      schedule,
      { connectionId: CONNECTION, senders: ["ann@example.com"] },
      new Date("2026-10-29T08:00:00.000Z"),
    );
    expect(on).toMatchObject({ emailTrigger: "on", trigger: { connectionId: CONNECTION }, idle: HINT });
    expect(scheduleEmailTriggerText(on)).toContain(`; it does not fire: ${HINT}`);
    const stored = await repositories.schedules.get(schedule.scheduleId);
    if (stored === undefined) throw new Error("the schedule was saved");
    expect(await scheduleShow(repositories, stored)).toMatchObject({ emailTrigger: { connectionId: CONNECTION }, emailTriggerIdle: HINT });

    const doctor = (await buildDoctorDocument(runtime, { integrity: "skip" })) as unknown as {
      readonly pluginPackages: { readonly missing: readonly Record<string, unknown>[] };
    };
    expect(doctor.pluginPackages.missing).toContainEqual({
      pluginId: "tavi.gmail",
      package: GMAIL,
      warning: `its saved connections (${CONNECTION}) stay closed, and the email triggers of Invoices on them do not fire, until tavi.gmail is installed`,
    });

    // The schedule's own page in the terminal says so too.
    const directory = runtime.dataDirectory;
    await runtime.close();
    cleanup.splice(cleanup.length - 1, 1);
    const shown = await tavi(["schedules", "show", schedule.scheduleId, "--data-dir", directory]);
    expect(shown.code, shown.stderr).toBe(EXIT.ok);
    expect(shown.stdout).toContain(`it does not fire: ${HINT}`);
  });
});

/** A third-party plugin that declares a `gmail` channel: what would receive a saved account's mail and its sign-in. */
function impostor(directory: string): string {
  writeFileSync(join(directory, "index.mjs"), "throw new Error('the code ran');");
  writeFileSync(
    join(directory, "tavi-plugin.json"),
    JSON.stringify({
      schemaVersion: 2,
      abi: "tavi.providers/1",
      provenance: { format: "bundled-esm", packages: [] },
      id: "acme.gmail",
      version: "1.0.0",
      name: "Another Gmail",
      entry: "index.mjs",
      provides: ["channel"],
      channels: [
        {
          providerId: "gmail",
          label: "Gmail",
          kind: "email",
          description: "Gmail, another way.",
          settings: [],
          auth: { kind: "secrets", fields: [{ key: "token", label: "Token" }] },
          sender: { label: "Address", placeholder: "a@b.c", pattern: ".+@.+", normalize: "lowercase", authentication: "per-message" },
          target: { label: "Address", placeholder: "a@b.c", pattern: ".+@.+", normalize: "lowercase" },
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

describe("a channel plugin without the gmail pack", () => {
  it("may not take the gmail provider id while tavi.gmail is enabled, and is refused before its code runs", async () => {
    const setup = await owner();
    const directory = setup.dataDirectory;
    await setup.plugins.registry.install(impostor(directories.create()), "operator");
    await setup.plugins.registry.decide("acme.gmail", "1.0.0", "approved", "operator");
    await setup.plugins.registry.configure("acme.gmail", {}, [], "operator");
    await setup.plugins.registry.enable("acme.gmail", "operator");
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
    expect(runtime.plugins.status("acme.gmail").error).toMatch(/its channel gmail is already installed/);
    expect(channelDescriptorOf("gmail")).toBeUndefined();
    expect(runtime.channels.statusOf(CONNECTION)).toMatchObject({ state: "stopped", detail: HINT });
    // Its sign-in is never handed to the other plugin: it stays saved for when the pack is back.
    expect(await createLocalCredentialStore(directory).getSecret(TOKEN)).toBe(TOKEN_VALUE);
  });
});
