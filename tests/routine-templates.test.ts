import { readdirSync, existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { PACK_TOOLS, packOfTool } from "../apps/cli/src/features/plugins/catalog.js";
import { ROUTINE_LLM_RELEASES_INSTRUCTIONS, ROUTINE_NEWS_INSTRUCTIONS } from "../packages/contracts/src/routines.js";
import { routineSetupPermissions } from "../packages/runtime/src/routines/control.js";

/** The test support's copy of the trends plugin's routine template stays the plugin's own. */

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const read = (path: string): unknown => JSON.parse(readFileSync(join(root, path), "utf8"));

describe("the trends-v1 fixture", () => {
  it("is the template the trends plugin's manifest declares", () => {
    const manifest = read("packages/external/trends/tavi-plugin.json") as { readonly routineTemplates?: readonly unknown[] };
    expect(read("packages/test-support/fixtures/trends-v1.json")).toEqual(manifest.routineTemplates?.[0]);
  });
});

/**
 * A routine set up from a template, the host's own or a plugin's, researches with the tools it names: with any
 * optional pack left out (`scripts/packs.config.json`), none of them is one of that pack's, so no routine is
 * created bound to a tool that is not there. One that is (a revision naming it by hand) is refused with the pack
 * to install, when it is saved and when it runs (`apps/cli/test/routines/routine-actions.test.ts`).
 */
interface Template {
  readonly id: string;
  readonly research: string;
  readonly synthesis: string;
  readonly tools: readonly string[];
}

/** Every plugin's routine templates, from the manifests in the workspace, and the test support's copy. */
function pluginTemplates(): readonly Template[] {
  const templates: Template[] = [read("packages/test-support/fixtures/trends-v1.json") as Template];
  for (const entry of readdirSync(join(root, "packages/external"), { withFileTypes: true })) {
    const manifest = join("packages/external", entry.name, "tavi-plugin.json");
    if (!entry.isDirectory() || !existsSync(join(root, manifest))) continue;
    templates.push(...((read(manifest) as { readonly routineTemplates?: readonly Template[] }).routineTemplates ?? []));
  }
  return templates;
}

/** `family.name` tokens in `text`: what it tells the research worker to call. */
const toolNames = (text: string): readonly string[] =>
  [...text.matchAll(/(?<![\w.$/-])[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)*/g)].map((match) => match[0]);

/** The packs that provide tools (`PACK_TOOLS`), each an optional pack of `scripts/packs.config.json`: only their leaving takes a tool away. */
const packs = (read("scripts/packs.config.json") as { readonly packs: readonly { readonly id: string; readonly kind: string }[] }).packs;
const toolPacks = [...new Set(PACK_TOOLS.map((entry) => entry.pack))];

it("every pack that provides tools is an optional pack", () => {
  for (const id of toolPacks) expect(packs.find((pack) => pack.id === id)?.kind, id).not.toBe("core");
});

describe.each(toolPacks)("with the %s pack not installed", (pack) => {
  const ofPack = (tool: string) => packOfTool(tool)?.pack === pack;

  it("the host's own templates research only with tools it still has", () => {
    for (const hosts of [[], ["example.com"]]) expect(routineSetupPermissions(hosts).researchTools.filter(ofPack)).toEqual([]);
    for (const instructions of [ROUTINE_NEWS_INSTRUCTIONS, ROUTINE_LLM_RELEASES_INSTRUCTIONS])
      expect(toolNames(instructions).filter(ofPack)).toEqual([]);
  });

  it("no plugin's template names a tool of the pack", () => {
    const templates = pluginTemplates();
    expect(templates.length).toBeGreaterThan(1);
    for (const template of templates)
      expect([...template.tools, ...toolNames(template.research), ...toolNames(template.synthesis)].filter(ofPack), template.id).toEqual(
        [],
      );
  });
});
