import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { BUILTIN_PLUGINS, PACK_TOOLS, packOfTool } from "../apps/cli/src/features/plugins/catalog.js";
import { offeredToolFlags, renderRuntimeFacts } from "../packages/agent-host/src/prompts/system-prompt.js";
import { COMPACT_CORE_TOOL_IDS, deferredFamilyLines, shortlistTools } from "../packages/agent-host/src/tools/tool-routing.js";
import { DEFAULT_VOICE_CORE } from "../packages/contracts/src/workspace-settings.js";
import { readManifest, workspacePackageDirectories } from "./support/dependency-rules.js";

/**
 * Every tool the system prompt names is a tool that exists. A name the prompt
 * teaches and the registry does not hold is a call the model makes and the
 * dispatcher refuses, on every turn that reads it.
 *
 * The registered ids are read from the sources (`id: "family.name"`, or a
 * `…_ID = "family.name"` constant), so the check needs no runtime
 * wiring. A family whose ids are built from a template is listed in
 * `TEMPLATED_FAMILIES` and accepts any name.
 */

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** Families whose tool ids are assembled at registration, so no literal names each one. */
const TEMPLATED_FAMILIES: readonly string[] = ["reminders", "routines"];

const TOOL_ID = /^[a-z][a-z_]*\.[a-z][a-z_]*$/;

function sourceFiles(): string[] {
  // A git pathspec's `*` crosses `/`: these match every source file under any depth of each package's `src`.
  return execFileSync("git", ["ls-files", "-z", "--", "apps/*/src/*.ts", "packages/*/src/*.ts"], {
    cwd: root,
    encoding: "utf8",
  })
    .split("\0")
    .filter((path) => path !== "" && !path.endsWith(".d.ts"));
}

/** The tool ids `source` registers: `id: "family.name"`, or a `…_ID = "family.name"` constant. */
function idsIn(source: string): Set<string> {
  const ids = new Set<string>();
  for (const line of source.split("\n")) {
    const at = line.search(/\bid:\s|_ID\s*=/);
    if (at === -1) continue;
    for (const match of line.slice(at).matchAll(/"([^"]+)"/g)) {
      const id = match[1] as string;
      if (TOOL_ID.test(id)) ids.add(id);
    }
  }
  return ids;
}

function registeredToolIds(): Set<string> {
  return new Set(sourceFiles().flatMap((path) => [...idsIn(readFileSync(join(root, path), "utf8"))]));
}

/** Backticked `family.name` tokens whose family is a tool family: the ones a reader takes for a tool. */
function namedTools(text: string, families: ReadonlySet<string>): string[] {
  const named = new Set<string>();
  for (const match of text.matchAll(/`([a-z][a-z_]*\.[a-z][a-z_]*)`/g)) {
    const id = match[1] as string;
    if (families.has(id.slice(0, id.indexOf(".")))) named.add(id);
  }
  return [...named];
}

it("the system prompt names only registered tools", () => {
  const ids = registeredToolIds();
  // The scan found the registrations: an empty set would pass the check below without checking anything.
  expect(ids).toContain("browser.close");
  expect(ids).toContain("tools.search");
  const families = new Set([...ids].map((id) => id.slice(0, id.indexOf("."))));
  const prompt = readFileSync(join(root, "packages/agent-host/src/prompts/system-prompt.ts"), "utf8");
  const unknown = namedTools(prompt, families).filter(
    (id) => !ids.has(id) && !TEMPLATED_FAMILIES.some((family) => id.startsWith(`${family}.`)),
  );
  expect(unknown).toEqual([]);
});

const LITERAL = /"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`/y;

/**
 * The text of every tool and field description in `source`: the string
 * literals after `description:` or `.describe(`, joined across `+`. A
 * template's `${…}` holes are code, not text, and are left out.
 */
function descriptionTexts(source: string): string[] {
  const texts: string[] = [];
  for (const start of source.matchAll(/\bdescription:\s*|\.describe\(\s*/g)) {
    let at = (start.index ?? 0) + start[0].length;
    let text = "";
    for (;;) {
      LITERAL.lastIndex = at;
      const literal = LITERAL.exec(source);
      if (literal === null) break;
      text += literal[0].slice(1, -1).replace(/\$\{[^}]*\}/g, " ");
      const joined = /^\s*\+\s*/.exec(source.slice(LITERAL.lastIndex));
      if (joined === null) break;
      at = LITERAL.lastIndex + joined[0].length;
    }
    if (text !== "") texts.push(text);
  }
  return texts;
}

/** `family.name` tokens in `text` whose family is a tool family: what a description tells the model to call. */
function toolNamesIn(text: string, families: ReadonlySet<string>): string[] {
  const named = new Set<string>();
  for (const match of text.matchAll(/(?<![\w.$/-])([a-z][a-z_]*)\.([a-z][a-z_]*)(?![\w(-]|\.\w)/g)) {
    if (families.has(match[1] as string)) named.add(`${match[1]}.${match[2]}`);
  }
  return [...named];
}

it("tool descriptions name only registered tools", () => {
  const ids = registeredToolIds();
  const families = new Set([...ids].map((id) => id.slice(0, id.indexOf("."))));
  const unknown: string[] = [];
  const seen = new Set<string>();
  for (const path of sourceFiles()) {
    const names = descriptionTexts(readFileSync(join(root, path), "utf8")).flatMap((text) => toolNamesIn(text, families));
    for (const id of new Set(names)) {
      seen.add(id);
      if (!ids.has(id) && !TEMPLATED_FAMILIES.some((family) => id.startsWith(`${family}.`))) unknown.push(`${path}: ${id}`);
    }
  }
  // The scan read descriptions: pdf.overlay's description names pdf.fill, agents.request's names agents.wait.
  expect(seen).toContain("pdf.fill");
  expect(seen).toContain("agents.wait");
  expect(unknown).toEqual([]);
});

/**
 * The same checks with each optional pack left out (`scripts/packs.config.json`): the tools it registers are not
 * there, so whatever names a tool to the model outside the pack's own code — a description, the system prompt's facts,
 * `tools.search`'s family lines, the compact and voice cores — names only the tools core and the other packs still
 * provide. Inside the pack's own code a tool may name its siblings: they are registered together or not at all.
 */
interface PackConfig {
  readonly id: string;
  readonly kind: string;
  readonly plugins: readonly string[];
  readonly packages: readonly string[];
}
const packs = (JSON.parse(readFileSync(join(root, "scripts/packs.config.json"), "utf8")) as { readonly packs: readonly PackConfig[] })
  .packs;
const optionalPacks = packs.filter((pack) => pack.kind !== "core");

it("each pack's tools are the pack's own, registered by its code", () => {
  const ids = registeredToolIds();
  const sources = sourceFiles().map((path) => readFileSync(join(root, path), "utf8"));
  for (const entry of PACK_TOOLS) {
    const pack = packs.find((candidate) => candidate.id === entry.pack);
    expect(pack, entry.pack).toBeDefined();
    if (entry.pluginId !== undefined) expect(pack?.plugins, entry.pack).toContain(entry.pluginId);
    // `mcp.*` are the person's servers' tools: no source registers one.
    if (entry.pack === "mcp") continue;
    // An exact id is looked for as written (`ga4.report` has a digit, which `TOOL_ID` leaves out).
    for (const pattern of entry.tools)
      expect(
        pattern.endsWith(".*")
          ? [...ids].some((id) => id.startsWith(pattern.slice(0, -1)))
          : sources.some((source) => source.includes(`id: "${pattern}"`) || source.includes(`_ID = "${pattern}"`)),
        pattern,
      ).toBe(true);
  }
});

/** A turn's facts, all but what the offered tools decide. */
const baseFacts = {
  policy: { mode: "attended", humanQuestionsAllowed: true, workerWaitsAllowed: true },
  stepIndex: 1,
  maxSteps: 4,
  toolCallsRemaining: 3,
  approvalRequiredFor: [],
  toolsOffered: true,
  askUserOffered: true,
  waitsOffered: true,
  outputLimitBytes: 1024,
  reviewEnabled: false,
} as const;

/**
 * The owner's own code that hosts a pack (its tools' registrations and schemas): loaded, and its tools registered,
 * only with the pack. A path ending in `-` is a file-name prefix.
 */
const PACK_SOURCES: Readonly<Record<string, readonly string[]>> = {
  browser: ["apps/cli/src/features/browser", "apps/cli/src/features/sandbox/browser-"],
  pdf: ["apps/cli/src/features/pdf", "packages/contracts/src/pdf.ts"],
  video: ["apps/cli/src/features/video", "packages/contracts/src/video.ts"],
  desktop: ["apps/cli/src/features/desktop", "packages/contracts/src/desktop.ts"],
  collectors: ["apps/cli/src/features/collectors"],
  flights: ["apps/cli/src/features/flights"],
  mcp: ["apps/cli/src/features/mcp"],
};

/** Whether `path` is `directory`'s, or the file it names, or one whose name it begins (a path ending in `-`). */
const inside = (path: string, directory: string) =>
  path === directory || path.startsWith(directory.endsWith(".ts") || directory.endsWith("-") ? directory : `${directory}/`);

/** The built-ins' own ids (`tavi.browser`): written as `…_ID = "…"` too, and no tool. */
const PLUGIN_IDS: ReadonlySet<string> = new Set(BUILTIN_PLUGINS.map((plugin) => plugin.id));

/** Tools a pack's host code registers whether or not the pack is installed: a voice note's line names it, and it says what is missing. */
const ALWAYS_REGISTERED: ReadonlySet<string> = new Set(["audio.transcribe"]);

/** Each workspace package's directory, by its name. */
const packageDirectories = new Map(
  workspacePackageDirectories(root).map((directory) => [readManifest(root, directory).name as string, directory]),
);

/** The packs that provide tools (`PACK_TOOLS`): with any other left out, no tool goes, so there is nothing to check. */
const toolPacks = [...new Set(PACK_TOOLS.map((entry) => entry.pack))].map((id) => {
  const pack = optionalPacks.find((candidate) => candidate.id === id);
  if (pack === undefined) throw new Error(`PACK_TOOLS names ${id}, which scripts/packs.config.json has no optional pack of`);
  return pack;
});

/** A registered id as written in source, digits allowed (`ga4.report`): `id: "…"`, or a `…_ID = "…"` constant. */
function writtenIdsIn(source: string): Set<string> {
  return new Set([...source.matchAll(/(?:\bid:\s*|_ID\s*=\s*)"([a-z][a-z0-9_]*\.[a-z][a-z0-9_]*)"/g)].map((match) => match[1] as string));
}

describe.each(toolPacks.map((pack) => [pack.id, pack] as const))("with the %s pack not installed", (_id, pack) => {
  const all = registeredToolIds();
  const missing = new Set([...all].filter((id) => packOfTool(id)?.pack === pack.id));
  const left = new Set([...all].filter((id) => !missing.has(id)));
  const families = new Set([...all].map((id) => id.slice(0, id.indexOf("."))));
  /** A name the model may be given with the pack left out: a tool still registered, or one assembled at registration. */
  const named = (id: string) => left.has(id) || TEMPLATED_FAMILIES.some((family) => id.startsWith(`${family}.`));
  /** Where the pack's code is: its packages, the owner's code that hosts it, and an external plugin that requires one of its tools (offered only with it). */
  const packDirectories = [...pack.packages.flatMap((name) => packageDirectories.get(name) ?? []), ...(PACK_SOURCES[pack.id] ?? [])];
  const directories = [
    ...packDirectories,
    ...[...packageDirectories.values()].filter((directory) => {
      const manifest = join(root, directory, "tavi-plugin.json");
      if (!existsSync(manifest)) return false;
      const tools = (
        JSON.parse(readFileSync(manifest, "utf8")) as { readonly tools?: readonly { readonly requiresTools?: readonly string[] }[] }
      ).tools;
      return (tools ?? []).some((tool) => (tool.requiresTools ?? []).some((id) => missing.has(id)));
    }),
  ];
  /** The pack's own code, where a tool may name its siblings: under one of `directories`, or a file registering one of its tools. */
  const own = (path: string, source: string) =>
    directories.some((directory) => inside(path, directory)) || [...idsIn(source)].some((id) => missing.has(id));

  it("takes some tool away, and every tool its own code registers is listed as the pack's", () => {
    // `mcp.*` are the person's servers' tools: no source registers one.
    if (pack.id !== "mcp") expect(missing.size).toBeGreaterThan(0);
    const unlisted: string[] = [];
    for (const path of sourceFiles()) {
      if (!packDirectories.some((directory) => inside(path, directory))) continue;
      for (const id of writtenIdsIn(readFileSync(join(root, path), "utf8")))
        if (!PLUGIN_IDS.has(id) && !ALWAYS_REGISTERED.has(id) && packOfTool(id)?.pack !== pack.id) unlisted.push(`${path}: ${id}`);
    }
    // A tool added to the pack and not to its built-in's `tools` would be named where the pack is missing.
    expect(unlisted).toEqual([]);
  });

  it("tool descriptions outside the pack name only the tools left", () => {
    const unknown: string[] = [];
    for (const path of sourceFiles()) {
      const source = readFileSync(join(root, path), "utf8");
      if (own(path, source)) continue;
      for (const id of new Set(descriptionTexts(source).flatMap((text) => toolNamesIn(text, families))))
        if (!named(id)) unknown.push(`${path}: ${id}`);
    }
    expect(unknown).toEqual([]);
  });

  it("the system prompt's facts, derived from the tools offered, name only the tools left", () => {
    const facts = renderRuntimeFacts({
      ...baseFacts,
      toolSearchOffered: left.has("tools.search"),
      askUserOffered: left.has("operator.ask_user"),
      waitsOffered: left.has("agents.wait"),
      ...offeredToolFlags(left),
    });
    expect(namedTools(facts, families).filter((id) => !named(id))).toEqual([]);
    // With every pack the same facts name the pack's tools: the check reads what the flags let through.
    if (pack.id === "browser") expect(renderRuntimeFacts({ ...baseFacts, ...offeredToolFlags(all) })).toContain("`browser.extract`");
  });

  it("tools.search's family lines, the compact and voice cores and the routed families name only the tools left", () => {
    const tools = [...left].map((id) => ({
      id,
      version: "1",
      description: id,
      effect: "read-only" as const,
      requiredPermissions: [],
      deferred: true,
    }));
    for (const line of deferredFamilyLines(tools))
      for (const match of line.matchAll(/\b([a-z][a-z_]*)\.([a-z][a-z_]*|\*)/g))
        expect(
          [...left].some((id) => (match[2] === "*" ? id.startsWith(`${match[1]}.`) : id === match[0])),
          `${line}: ${match[0]}`,
        ).toBe(true);
    for (const id of [...COMPACT_CORE_TOOL_IDS, ...DEFAULT_VOICE_CORE]) expect(packOfTool(id), id).toBeUndefined();
    // A PDF, a video, a voice message, a site and a time in the conversation: what it brings in is what is there.
    const routed = shortlistTools(
      tools.map((tool) => ({ ...tool, deferred: false })),
      "open example.com and remind me tomorrow at 9",
      [],
      [],
      undefined,
      { pdfInConversation: true, videoInConversation: true, audioInConversation: true },
    );
    expect(routed.filter((tool) => !left.has(tool.id))).toEqual([]);
  });
});
