import type { ModEnvelope, ModHookInput, ModHookResult, ModNext, ModelRequest } from "@tavi/contracts";
import { GUARD_PLUGIN_ID } from "@tavi/plugin-guard/manifest";
import { describe, expect, it, vi } from "vitest";

import { guardMissingCheck } from "../../src/features/plugins/guard-missing.js";
import { EXIT } from "../../src/main.js";
import type { TaviRuntime } from "../../src/runtime/types.js";
import { compose as composeRouted, run, seeded } from "../router/router-fixtures.js";
import { missingOnly } from "../support/missing-pack.js";
import { doctorMissingPackages, missingPackHarness } from "../support/missing-pack-harness.js";

/**
 * An install without the `guard` pack: the resolver and the importer are faked to "missing" for `@tavi/plugin-guard`
 * (it is really there, so a check the owner loaded would show). `tavi plugins` lists `tavi.guard` as not installed
 * and refuses to enable it with how to install it; an owner with it off composes without it and runs a chat. One
 * turned on before the pack went fails closed: every shell command asks, or is refused where nobody can answer, and
 * doctor warns.
 */

vi.mock("../../src/shared/optional-import.js", async (importOriginal) =>
  (await import("../support/missing-pack.js")).fakeOptionalImport(await importOriginal()),
);

const GUARD = "@tavi/plugin-guard";
const FAIL_CLOSED =
  "The tavi.guard plugin is on but not installed, so it cannot check this command. Install it with: tavi plugins install tavi.guard, or turn it off with: tavi plugins disable tavi.guard";

const envelope: ModEnvelope = { workspaceId: "default", principalId: "operator", taskId: "t", runId: "t", source: "cli", attended: true };
const check = (command: string, over: Partial<ModEnvelope> = {}): ModHookInput<"tool.check"> => ({
  envelope: { ...envelope, ...over },
  tool: "sandbox.run",
  callId: "c",
  input: { command },
  verdict: { decision: "allow", reasons: [] },
});
const allowed = async () => ({ decision: "allow" as const });

const pack = missingPackHarness({ prefix: "tavi-guard-missing-", missing: [GUARD] });
const { cleanup, tavi } = pack;

async function owner(directory: string, store?: Awaited<ReturnType<typeof seeded>>["store"], requests: ModelRequest[] = []) {
  const runtime: TaviRuntime = await composeRouted(directory, store, vi.fn<typeof fetch>(), requests);
  cleanup.push(() => runtime.close());
  return runtime;
}

/** A data directory whose guard was turned on while its pack was installed, and the pack then removed. */
async function turnedOnThenRemoved(): Promise<Awaited<ReturnType<typeof seeded>>> {
  const fixture = await seeded(cleanup);
  missingOnly([]);
  expect((await tavi(["plugins", "enable", GUARD_PLUGIN_ID, "--data-dir", fixture.directory])).code).toBe(EXIT.ok);
  missingOnly([GUARD]);
  return fixture;
}

describe("tavi.guard without the guard pack", () => {
  it("is listed as not installed, and enabling it is refused with how to install it", async () => {
    const { directory } = await seeded(cleanup);
    const at = ["--data-dir", directory];
    await pack.expectNotInstalled(GUARD_PLUGIN_ID, at);
  });

  it("is not composed while off, and a chat completes", async () => {
    const { directory, store } = await seeded(cleanup);
    const requests: ModelRequest[] = [];
    const runtime = await owner(directory, store, requests);
    expect(runtime.plugins.status(GUARD_PLUGIN_ID).phase).toBe("not_composed");
    expect(runtime.turnHooks.has("tool.check", envelope, "sandbox.run")).toBe(false);
    expect((await run(runtime, "task"))?.outcome.status).toBe("completed");
    expect(requests.length).toBeGreaterThan(0);
  });

  it("fails closed when it was turned on: every shell command asks, or is refused unattended, until it is disabled", async () => {
    const { directory, store } = await turnedOnThenRemoved();
    const runtime = await owner(directory, store);
    expect((await runtime.plugins.registry.show(GUARD_PLUGIN_ID)).installed).toBe(false);

    // A command the guard would have let through is asked about, since nobody can tell which commands delete.
    const asked = await runtime.turnHooks.dispatch("tool.check", check("ls"), allowed);
    expect(asked.decidedBy).toBe(GUARD_PLUGIN_ID);
    expect(asked.result).toEqual({ decision: "ask", reason: FAIL_CLOSED });
    const refused = await runtime.turnHooks.dispatch("tool.check", check("ls", { attended: false }), allowed);
    expect(refused.result).toEqual({ decision: "deny", reason: FAIL_CLOSED });
    // A chat with no shell command still completes.
    expect((await run(runtime, "task"))?.outcome.status).toBe("completed");

    // Turning it off is the person's choice, and takes effect at once.
    await runtime.plugins.registry.disable(GUARD_PLUGIN_ID, "operator");
    expect(runtime.turnHooks.has("tool.check", envelope, "sandbox.run")).toBe(false);
  });

  it("never loosens a refusal from beneath it, and asks in the workspace's language", async () => {
    const refusal = { decision: "deny" as const, reason: "core refused it" };
    /** What the gate beneath answers, as a hook's `next`. */
    const beneath = (result: ModHookResult<"tool.check">): ModNext<"tool.check"> =>
      Object.assign(async () => result, { signal: new AbortController().signal });
    expect(await guardMissingCheck(check("ls"), beneath(refusal))).toBe(refusal);
    expect(await guardMissingCheck(check("ls", { attended: false }), beneath(refusal))).toBe(refusal);
    expect(await guardMissingCheck(check("ls", { locale: "bg" }), beneath({ decision: "allow" }))).toEqual({
      decision: "ask",
      reason:
        "Плъгинът tavi.guard е включен, но не е инсталиран, затова не може да провери тази команда. Инсталирайте го с: tavi plugins install tavi.guard или го изключете с: tavi plugins disable tavi.guard",
    });
  });

  it("is warned about by doctor while it is on, with how to install it", async () => {
    const { directory, store } = await turnedOnThenRemoved();
    const runtime = await composeRouted(directory, store, vi.fn<typeof fetch>(), []);
    try {
      expect(await doctorMissingPackages(runtime)).toContainEqual({
        pluginId: GUARD_PLUGIN_ID,
        package: GUARD,
        warning:
          "it is on but tavi.guard is not installed; until then every shell command asks first, or is refused where nobody can answer",
      });
    } finally {
      await runtime.close();
    }

    const text = await tavi(["doctor", "--format", "text", "--data-dir", directory]);
    // A warning of its own, marked ✗ (SER8 INST-20), and no raw JSON log line beside the report.
    expect(text.stdout).toContain(
      "✗ tavi.guard: it is on but tavi.guard is not installed; until then every shell command asks first, or is refused where nobody can answer",
    );
    expect(`${text.stdout}${text.stderr}`).not.toContain('{"at":');
    expect(text.stdout).toContain("fix: tavi plugins install tavi.guard");
  });

  it("is not warned about by doctor while it is off", async () => {
    const { directory, store } = await seeded(cleanup);
    const runtime = await owner(directory, store);
    expect(await doctorMissingPackages(runtime)).toContainEqual({ pluginId: GUARD_PLUGIN_ID, package: GUARD });
  });
});
