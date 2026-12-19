import { temporaryDirectories } from "@tavi/test-support";
import { createFixtureModel } from "@tavi/test-support/fakes";
import { afterEach, describe, expect, it } from "vitest";

import { composeTaviRuntime } from "../../src/runtime/composition.js";
import type { TaviRuntime } from "../../src/runtime/types.js";
import { fixtureRuntimeOptions } from "../support/serve-fixture.js";

/**
 * What composing an owner logs on a fresh data directory: nothing it reads at
 * start fails for its own order. The site profiles' first read ran before the
 * external plugins were loaded, and failed on every start until it asked for
 * withdrawn plugins only once there were any to ask about.
 */

const directories = temporaryDirectories();
const runtimes: TaviRuntime[] = [];
afterEach(async () => {
  for (const runtime of runtimes.splice(0)) await runtime.close();
  directories.cleanup();
});

it("reads the site profiles at start without a warning", async () => {
  const directory = directories.create("tavi-startup-");
  const logged: string[] = [];
  runtimes.push(
    await composeTaviRuntime(
      fixtureRuntimeOptions(directory, { logger: { level: "warn", sink: (entry: unknown) => void logged.push(JSON.stringify(entry)) } }),
      { requireModelTransport: false },
    ),
  );
  expect(logged.filter((line) => line.includes("site profiles"))).toEqual([]);
});

async function owner(options: { readonly unconfigured?: boolean } = {}) {
  const runtime = await composeTaviRuntime(
    fixtureRuntimeOptions(directories.create("tavi-fast-model-"), {
      scheduleSweepEnabled: false,
      ...(options.unconfigured === true ? { modelTargetUnconfigured: true } : {}),
    }),
    { modelOverride: createFixtureModel({ turns: [] }) },
  );
  runtimes.push(runtime);
  await runtime.store.services.modelConfig.putConnection({
    connectionId: "box",
    label: "box",
    baseUrl: "http://127.0.0.1:9931/v1",
    credentialRef: "box.key",
    localOnly: true,
  });
  return runtime;
}

describe("the workspace's fast model", () => {
  it("is the default's model when Fast is not bound, as Settings says ('Uses default') (SER8 UI-29)", async () => {
    const runtime = await owner();
    expect(await runtime.localChats.fastModel("default")).toEqual({ connectionId: "fixture", model: "fixture-model" });
  });

  it("is the fast role's model when one is bound", async () => {
    const runtime = await owner();
    await runtime.store.services.modelConfig.setRoleBinding({
      workspaceId: "default",
      role: "fast",
      target: { connectionId: "box", model: "small" },
    });
    expect(await runtime.localChats.fastModel("default")).toEqual({ connectionId: "box", model: "small" });
  });

  it("is none on an owner started with no model: its placeholder default words nothing", async () => {
    const runtime = await owner({ unconfigured: true });
    expect(await runtime.localChats.fastModel("default")).toBeUndefined();
  });
});
