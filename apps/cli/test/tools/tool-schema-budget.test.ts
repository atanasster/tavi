import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { defaultEstimateTokens } from "@tavi/agent-host/context";
import { VOICE_SYSTEM_PROMPT, renderDeviceLayer, sampleRuntimeFacts } from "@tavi/agent-host/system-prompt";
import { deferAttendedFamilies, deferredFamilyLines, toolSearchDefinitionFor, toolSearchDescriptorFor } from "@tavi/agent-host/workflow";
import { DEFAULT_VOICE_CORE, type ToolDefinition } from "@tavi/contracts";
import { temporaryDirectories } from "@tavi/test-support";
import { createFixtureModel } from "@tavi/test-support/fakes";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createDeviceCamera } from "../../src/features/device/camera.js";
import { CAMERA_LOOK_TOOL_ID, registerCameraTool } from "../../src/features/device/camera-tool.js";
import { schemaTokenCount } from "../../src/features/mcp/review.js";
import { composeTaviRuntime } from "../../src/runtime/composition.js";
import type { TaviRuntime } from "../../src/runtime/types.js";
import { fixtureRuntimeOptions } from "../support/serve-fixture.js";

/**
 * What the tool schemas of a default attended turn cost, held to a committed
 * ceiling. Every model call sends them, so a description or schema that grows
 * is a cost on every turn: this test fails when the total passes the ceiling.
 * Tokens are counted as `tavi doctor` counts them (`schemaTokenCount`, over
 * the name the model is sent), and v2 includes the `tools.search` its turn adds,
 * whose description lists the deferred families. A change that shrinks the list lowers the ceiling in the same
 * commit (`TAVI_UPDATE_TOOL_SCHEMA_BUDGET=1`); one that must grow it raises it
 * there, where review sees it.
 */

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");
const budgetPath = join(root, "evals", "tool-selection", "schema-budget.json");
const directories = temporaryDirectories();
let runtime: TaviRuntime;

interface SchemaBudget {
  /** Every offered tool sent in full (`models.promptLayout` `v1`). */
  readonly v1: { readonly tools: number; readonly tokens: number };
  /** The attended families deferred behind `tools.search` (`v2`). */
  readonly v2: { readonly tools: number; readonly tokens: number };
  /**
   * A spoken turn under `tools.profile voice` and `--preset voice`: the shipped voice core's schemas, the voice
   * prompt and a spoken turn's runtime and step facts — everything but the person's words and the context block.
   */
  readonly voice: { readonly tools: number; readonly tokens: number };
}

/** Headroom over the measured size before the ceiling trips: room for a one-line description fix. */
const HEADROOM = 1.02;

/** What a spoken turn may send besides the person's words, whatever the committed ceiling says: a small board's budget. */
const VOICE_TURN_MAX_TOKENS = 1_500;

beforeAll(async () => {
  runtime = await composeTaviRuntime(fixtureRuntimeOptions(directories.create("tavi-tool-budget-"), { scheduleSweepEnabled: false }), {
    modelOverride: createFixtureModel({ turns: [] }),
  });
}, 60_000);

afterAll(async () => {
  await runtime?.close();
  directories.cleanup();
});

/** What `tools` cost the model, as `tavi doctor` counts it: each schema over the name the model is sent. */
function schemaTokensOf(tools: readonly ToolDefinition[]): number {
  return tools.reduce(
    (total, tool) =>
      total +
      schemaTokenCount({
        name: runtime.tools.modelNameOf(tool.id) ?? tool.id,
        description: tool.description,
        parameters: runtime.tools.inputJsonSchemaOf(tool.id),
      }),
    0,
  );
}

describe("the tool schemas a default turn sends", () => {
  it("stay under the committed token ceiling: every family sent, the attended families deferred, and a spoken turn", async () => {
    const offered = await runtime.tools.listOffered({
      workspaceId: "default",
      principalId: "operator",
      operator: true,
      outsideConversation: true,
    });
    const sent = (tools: readonly ToolDefinition[]) => {
      const shown = tools.filter((tool) => tool.deferred !== true);
      const tokens = schemaTokensOf(shown);
      // A turn that holds tools back offers tools.search, which lists what waits behind it.
      if (shown.length === tools.length) return { tools: shown.length, tokens };
      const search = toolSearchDescriptorFor(toolSearchDefinitionFor(deferredFamilyLines(tools)));
      return {
        tools: shown.length + 1,
        tokens: tokens + schemaTokenCount({ name: search.name, description: search.description, parameters: search.inputJsonSchema }),
      };
    };
    const core = offered.filter((tool) => DEFAULT_VOICE_CORE.includes(tool.id));
    expect(core.map((tool) => tool.id).sort()).toEqual([...DEFAULT_VOICE_CORE].sort());
    // A spoken form is offered to a voice core only.
    const everyday = offered.filter((tool) => tool.voiceOnly !== true);
    const spokenFacts = sampleRuntimeFacts({ now: "2026-12-03T09:30:00.000Z", timezone: "Europe/Sofia" }, undefined, true);
    const measured: SchemaBudget = {
      v1: sent(everyday),
      v2: sent(deferAttendedFamilies(everyday)),
      voice: {
        tools: core.length,
        tokens: schemaTokensOf(core) + defaultEstimateTokens(VOICE_SYSTEM_PROMPT) + defaultEstimateTokens(spokenFacts),
      },
    };
    if (process.env["TAVI_UPDATE_TOOL_SCHEMA_BUDGET"] === "1") {
      const ceiling = (size: { readonly tools: number; readonly tokens: number }) => ({
        tools: size.tools,
        tokens: Math.ceil(size.tokens * HEADROOM),
      });
      writeFileSync(
        budgetPath,
        `${JSON.stringify({ v1: ceiling(measured.v1), v2: ceiling(measured.v2), voice: ceiling(measured.voice) }, null, 2)}\n`,
      );
    }
    const budget = JSON.parse(readFileSync(budgetPath, "utf8")) as SchemaBudget;
    expect(measured.v1.tokens, `v1 sends ${measured.v1.tokens} tokens of tool schemas`).toBeLessThanOrEqual(budget.v1.tokens);
    expect(measured.v2.tokens, `v2 sends ${measured.v2.tokens} tokens of tool schemas`).toBeLessThanOrEqual(budget.v2.tokens);
    expect(measured.v2.tokens).toBeLessThan(measured.v1.tokens);
    expect(measured.voice.tokens, `a voice turn sends ${measured.voice.tokens} tokens of prompt and tool schemas`).toBeLessThanOrEqual(
      budget.voice.tokens,
    );
    expect(measured.voice.tokens).toBeLessThanOrEqual(VOICE_TURN_MAX_TOKENS);
    // What a device's own chat is told of it, however long its names and its maker's sentence.
    const longest = renderDeviceLayer({
      id: "kitchen",
      name: "Говорителят до кухненския прозорец в дома",
      area: "Голямата кухня с балкона към градината",
      channel: "speech",
      hears: true,
      speaks: true,
      shows: true,
      screen: { lines: 10, columns: 29, overflow: "truncate", captions: true },
      sees: false,
      whole: true,
      about: { by: "maker", text: "Малък говорител с един бутон. ".repeat(8).trim() },
    });
    expect(measured.voice.tokens + defaultEstimateTokens(longest)).toBeLessThanOrEqual(VOICE_TURN_MAX_TOKENS);
    // A device's spoken turn adds `camera.look` while a camera is watched: with its `closer`, `zone` and `read`, still under the ceiling.
    registerCameraTool(runtime.tools, {
      camera: createDeviceCamera(),
      muted: () => false,
      glanceEdge: async () => 448,
      qosLevel: () => "normal",
    });
    const look = runtime.tools.get(CAMERA_LOOK_TOOL_ID);
    if (look === undefined) throw new Error("camera.look was not registered");
    const lookTokens = schemaTokensOf([look]);
    expect(lookTokens, `camera.look costs ${lookTokens} tokens; the voice turn ${measured.voice.tokens}`).toBeLessThanOrEqual(125);
    expect(measured.voice.tokens + lookTokens).toBeLessThanOrEqual(VOICE_TURN_MAX_TOKENS);
  });
});
