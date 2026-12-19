import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { CHANNEL_ABI, type ModelPort, type ModelRequest, type PluginView } from "@tavi/contracts";
import { capture, temporaryDirectories, type TemporaryDirectories } from "@tavi/test-support";
import { afterEach, beforeEach, expect } from "vitest";

import { buildDoctorDocument } from "../../src/features/doctor/reports.js";
import { scheduleShow, writeSchedule } from "../../src/features/schedules/actions.js";
import { scheduleEmailTriggerText, setScheduleEmailTrigger } from "../../src/features/schedules/email-trigger.js";
import { EXIT, main } from "../../src/main.js";
import { composeTaviRuntime } from "../../src/runtime/composition.js";
import type { TaviRuntime, TaviRuntimeOptions, TaviRuntimeOverrides } from "../../src/runtime/types.js";
import { missingOnly } from "./missing-pack.js";
import { fixtureRuntimeOptions } from "./serve-fixture.js";

/**
 * The setup a missing-pack test repeats, over the fake in `missing-pack.ts` (which the test mocks
 * `src/shared/optional-import.js` with): its temporary directories, what to close after each test, the CLI run in
 * this process, an owner composed on a data directory, and the checks every such test makes of a pack left out.
 */

/** What one `tavi` command exited with and wrote. */
interface Ran {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

export interface MissingPackHarness {
  readonly directories: TemporaryDirectories;
  /** Closed newest first after each test: the owners `compose` makes, and what a test or a fixture adds. */
  readonly cleanup: (() => unknown)[];
  /** One command in this process, its output read once it ends. */
  tavi(argv: readonly string[]): Promise<Ran>;
  /** An owner on `dataDirectory` with no schedule sweep and no model, closed after the test. */
  compose(dataDirectory: string, overrides?: TaviRuntimeOverrides): Promise<TaviRuntime>;
  /**
   * Runs `cleanup` now, newest first, as after the test: while it holds only owners, so that another owner can start
   * on the same data directory.
   */
  closeAll(): Promise<void>;
  /**
   * `tavi plugins` lists `pluginId` as not installed and refuses to enable it with `refusal` (by default, how to
   * install it). Given `view`, the JSON list matches it as well as `installed: false`, and `show` says so too.
   */
  expectNotInstalled(pluginId: string, at: readonly string[], options?: NotInstalledOptions): Promise<void>;
}

interface NotInstalledOptions {
  readonly refusal?: string;
  readonly view?: Partial<PluginView>;
}

/**
 * Registers the per-test setup: the packages in `missing` (none by default) are what is missing as each test
 * starts, and after it the owners and the directories go.
 */
export function missingPackHarness(options: { readonly prefix: string; readonly missing?: readonly string[] }): MissingPackHarness {
  const directories = temporaryDirectories({ prefix: options.prefix });
  const cleanup: (() => unknown)[] = [];
  const closeAll = async (): Promise<void> => {
    for (const close of cleanup.splice(0).reverse()) await close();
  };
  missingOnly(options.missing ?? []);
  beforeEach(() => missingOnly(options.missing ?? []));
  afterEach(async () => {
    await closeAll();
    directories.cleanup();
  });
  const tavi = async (argv: readonly string[]): Promise<Ran> => {
    const out = capture();
    return { code: await main([...argv], { io: out.io }), stdout: out.out(), stderr: out.err() };
  };
  return {
    directories,
    cleanup,
    tavi,
    closeAll,
    async compose(dataDirectory, overrides = {}) {
      const runtime = await composeTaviRuntime(fixtureRuntimeOptions(dataDirectory, { scheduleSweepEnabled: false }), {
        requireModelTransport: false,
        ...overrides,
      });
      cleanup.push(() => runtime.close());
      return runtime;
    },
    async expectNotInstalled(pluginId, at, { refusal = notInstalledHint(pluginId), view } = {}) {
      const listed = await tavi(["plugins", "list", ...at]);
      expect(listed.code, listed.stderr).toBe(EXIT.ok);
      expect(listed.stdout, pluginId).toContain(`${pluginId}\tbuiltin\tnot installed\tbuilt-in`);
      if (view !== undefined) {
        const json = JSON.parse((await tavi(["plugins", "list", "--format", "json", ...at])).stdout) as { plugins: PluginView[] };
        expect(
          json.plugins.find((plugin) => plugin.id === pluginId),
          pluginId,
        ).toMatchObject({ installed: false, ...view });
        expect((await tavi(["plugins", "show", pluginId, ...at])).stdout, pluginId).toContain("not installed");
      }
      const enabled = await tavi(["plugins", "enable", pluginId, ...at]);
      expect(enabled.code, pluginId).toBe(EXIT.unavailable);
      expect(enabled.stderr, pluginId).toContain(refusal);
    },
  };
}

/** What Tavi says of a built-in plugin whose pack is not installed. */
export const notInstalledHint = (pluginId: string): string =>
  `${pluginId} is not installed. Install it with: tavi plugins install ${pluginId}`;

/** Doctor's list of plugins whose package is not installed. */
export async function doctorMissingPackages(runtime: TaviRuntime): Promise<readonly Record<string, unknown>[]> {
  const doctor = (await buildDoctorDocument(runtime, { integrity: "skip" })) as unknown as {
    readonly pluginPackages: { readonly missing: readonly Record<string, unknown>[] };
  };
  return doctor.pluginPackages.missing;
}

/** `tavi channels` does not offer `providerId`, and refuses to add one with `hint`, exiting 4. */
export async function expectChannelNotOffered(harness: MissingPackHarness, providerId: string, hint: string): Promise<void> {
  const at = ["--data-dir", harness.directories.create()];
  const types = await harness.tavi(["channels", "types", ...at]);
  expect(types.code, types.stderr).toBe(EXIT.ok);
  expect(types.stdout).not.toContain(providerId);

  const added = await harness.tavi(["channels", "add", providerId, ...at]);
  expect(added.code).toBe(EXIT.unavailable);
  expect(added.stderr).toBe(`${hint}\n`);
}

/** The options of an owner over a seeded data directory that opens saved channels, its model answering "done". */
export function channelOwnerOptions(
  directory: string,
  requests: ModelRequest[] | undefined,
  logger: TaviRuntimeOptions["logger"] = { level: "error", sink: () => {} },
): { readonly options: TaviRuntimeOptions; readonly modelOverride: ModelPort } {
  return {
    options: {
      dataDirectory: directory,
      workspaces: [{ workspaceId: "default", principalId: "operator", permissions: ["tools.invoke", "models.invoke", "runs.create"] }],
      providers: [{ connectionId: "main", kind: "openai-compatible", baseUrl: "https://main.invalid/v1", credentialRef: "main.key" }],
      credentials: { "main.key": { value: "fixture" } },
      defaultConnectionId: "main",
      defaultModel: "m",
      logger,
      approvalRequiredFor: [],
      openSavedChannels: true,
    },
    modelOverride: {
      async stream(request) {
        requests?.push(request);
        return { status: "completed", attemptId: request.attemptId, text: "done", toolCalls: [], usage: {} };
      },
    },
  };
}

export { channels } from "./channels-command.js";

/**
 * A third-party plugin `id` that declares `channel` (a channel a built-in pack also declares): what would receive a
 * saved connection's secrets and its messages. Its code throws if it ever runs.
 */
export function impostorChannelPlugin(directory: string, id: string, name: string, channel: Record<string, unknown>): string {
  writeFileSync(join(directory, "index.mjs"), "throw new Error('the code ran');");
  writeFileSync(
    join(directory, "tavi-plugin.json"),
    JSON.stringify({
      schemaVersion: 2,
      abi: "tavi.providers/1",
      provenance: { format: "bundled-esm", packages: [] },
      id,
      version: "1.0.0",
      name,
      entry: "index.mjs",
      provides: ["channel"],
      channels: [channel],
      channelAbi: CHANNEL_ABI,
      capabilities: [],
      tools: [],
      config: {},
    }),
  );
  return directory;
}

/**
 * Installs, approves and turns on the impostor in `pluginDirectory` on `setup` (the owner last added to the
 * harness's `cleanup`), closes it, and starts the data directory again with no model: the owner an impostor test checks.
 */
export async function reopenedWithImpostor(
  harness: MissingPackHarness,
  setup: TaviRuntime,
  pluginDirectory: string,
  pluginId: string,
): Promise<TaviRuntime> {
  const directory = setup.dataDirectory;
  await setup.plugins.registry.install(pluginDirectory, "operator");
  await setup.plugins.registry.decide(pluginId, "1.0.0", "approved", "operator");
  await setup.plugins.registry.configure(pluginId, {}, [], "operator");
  await setup.plugins.registry.enable(pluginId, "operator");
  // The setup owner was the last thing added to close; its data directory stays for the next.
  await setup.close();
  harness.cleanup.splice(harness.cleanup.length - 1, 1);

  const runtime = await composeTaviRuntime(
    {
      dataDirectory: directory,
      workspaces: [{ workspaceId: "default", principalId: "operator", permissions: ["tools.invoke", "models.invoke", "runs.create"] }],
      providers: [],
      credentials: {},
      defaultConnectionId: "main",
      defaultModel: "m",
      logger: { level: "error", sink: () => {} },
      openSavedChannels: true,
    },
    { requireModelTransport: false },
  );
  harness.cleanup.push(() => runtime.close());
  return runtime;
}

/**
 * An email trigger turned on for `connectionId`, whose pack is missing: it is saved, and the answer, the schedule's
 * page and doctor say it does not fire. Returns the schedule.
 */
export async function expectEmailTriggerIdle(
  runtime: TaviRuntime,
  connection: { readonly connectionId: string; readonly pluginId: string; readonly packageName: string; readonly hint: string },
): Promise<{ readonly scheduleId: string }> {
  const { connectionId, hint } = connection;
  const repositories = runtime.store.asPort().repositories;
  const schedule = await writeSchedule(
    repositories,
    { action: "add", name: "Invoices", prompt: "Summarise the invoice", at: "07:00", timezone: "UTC" },
    new Date("2026-10-29T08:00:00.000Z"),
  );
  const on = await setScheduleEmailTrigger(
    repositories,
    schedule,
    { connectionId, senders: ["ann@example.com"] },
    new Date("2026-10-29T08:00:00.000Z"),
  );
  expect(on).toMatchObject({ emailTrigger: "on", trigger: { connectionId }, idle: hint });
  expect(scheduleEmailTriggerText(on)).toContain(`; it does not fire: ${hint}`);
  const stored = await repositories.schedules.get(schedule.scheduleId);
  if (stored === undefined) throw new Error("the schedule was saved");
  expect(await scheduleShow(repositories, stored)).toMatchObject({ emailTrigger: { connectionId }, emailTriggerIdle: hint });

  expect(await doctorMissingPackages(runtime)).toContainEqual({
    pluginId: connection.pluginId,
    package: connection.packageName,
    warning: `its saved connections (${connectionId}) stay closed, and the email triggers of Invoices on them do not fire, until ${connection.pluginId} is installed`,
  });
  return schedule;
}
