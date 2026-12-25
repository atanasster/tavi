import { describe, expect, it } from "vitest";
import type { ToolDefinition } from "@tavi/contracts";
import {
  COMPACT_CORE_TOOL_IDS,
  deferForCompactProfile,
  deferredFamilyLines,
  discoverTools,
  toolSearchDefinitionFor,
} from "../src/tools/tool-routing.js";
import { COMPACT_SYSTEM_PROMPT, DEFAULT_SYSTEM_PROMPT, SYSTEM_PROMPT_PRESETS } from "../src/prompts/system-prompt.js";

const tool = (id: string, description: string): ToolDefinition => ({
  id,
  version: "1",
  description,
  effect: "read-only",
  requiredPermissions: ["tools.invoke"],
});

describe("compact tool profile & prompt preset", () => {
  const catalog: readonly ToolDefinition[] = [
    tool("reminders.create", "Create a reminder"),
    tool("reminders.list", "List reminders"),
    tool("todos.add", "Add a to-do"),
    tool("todos.list", "List to-dos"),
    tool("todos.complete", "Complete a to-do"),
    tool("memory.search", "Search memories"),
    tool("memory.propose", "Propose a memory"),
    tool("web_search", "Search the web"),
    tool("web_fetch", "Fetch a web page"),
    tool("operator.ask_user", "Ask the operator a question"),
    tool("browser.create_session", "Open a browser session"),
    tool("browser.navigate", "Navigate browser to a URL"),
    tool("fs.read", "Read a file"),
    tool("fs.write", "Write a file"),
    tool("sandbox.run", "Run a command in the sandbox"),
    tool("pdf.read", "Read a PDF document"),
    tool("schedules.create", "Create a schedule"),
  ];

  it("defers all non-core tools and keeps only the compact core upfront", () => {
    const result = deferForCompactProfile(catalog);
    const upfront = result.filter((t) => t.deferred !== true);
    const deferred = result.filter((t) => t.deferred === true);

    expect(upfront.length).toBeLessThanOrEqual(COMPACT_CORE_TOOL_IDS.size);
    expect(upfront.every((t) => COMPACT_CORE_TOOL_IDS.has(t.id))).toBe(true);
    expect(deferred.map((t) => t.id)).toContain("browser.create_session");
    expect(deferred.map((t) => t.id)).toContain("fs.read");
    expect(deferred.map((t) => t.id)).toContain("sandbox.run");
    expect(deferred.map((t) => t.id)).toContain("pdf.read");
  });

  it("keeps up front what else it is told to", () => {
    const kept = deferForCompactProfile(catalog, new Set(["pdf.read"])).find(({ id }) => id === "pdf.read");
    expect(kept?.deferred).not.toBe(true);
  });

  it("summarizes both known and extra compact-deferred families for tools.search", () => {
    const deferred = deferForCompactProfile(catalog).filter((t) => t.deferred === true);
    const lines = deferredFamilyLines(deferred);
    expect(lines.some((l) => l.startsWith("pdf.*:"))).toBe(true);
    expect(lines.some((l) => l.startsWith("schedules.*:"))).toBe(true);
    expect(lines.some((l) => l.startsWith("browser.*:"))).toBe(true);
    expect(lines.some((l) => l.startsWith("fs.*:"))).toBe(true);
    expect(lines.some((l) => l.startsWith("sandbox.*:"))).toBe(true);

    // Deferred tools remain discoverable via tools.search.
    const hits = discoverTools("browser", deferred, 5);
    expect(hits.map((h) => h.id)).toContain("browser.create_session");

    // Passing the full unfiltered catalog (mix of upfront + deferred) only lists deferred families.
    const mixed = deferForCompactProfile(catalog);
    const mixedLines = deferredFamilyLines(mixed);
    expect(mixedLines.some((l) => l.startsWith("reminders.create"))).toBe(false);
    expect(mixedLines.some((l) => l.startsWith("browser.*:"))).toBe(true);
  });

  it("ships a compact system prompt dramatically shorter than the default", () => {
    expect(SYSTEM_PROMPT_PRESETS.compact).toBe(COMPACT_SYSTEM_PROMPT);
    expect(SYSTEM_PROMPT_PRESETS.default).toBe(DEFAULT_SYSTEM_PROMPT);
    expect(COMPACT_SYSTEM_PROMPT.length).toBeLessThan(DEFAULT_SYSTEM_PROMPT.length / 3);
    expect(COMPACT_SYSTEM_PROMPT).toContain("tools.search");
  });

  it("keeps upfront schema token footprint under 4,500 tokens even with a 60-tool catalog", () => {
    const largeCatalog: ToolDefinition[] = [
      ...catalog,
      ...Array.from({ length: 45 }, (_, index) =>
        tool(`plugin_extra.action_${index}`, `Perform specialized plugin action number ${index} with detailed parameters`),
      ),
    ];
    const profiled = deferForCompactProfile(largeCatalog);
    const upfront = profiled.filter((t) => t.deferred !== true);
    const deferred = profiled.filter((t) => t.deferred === true);
    const searchTool = toolSearchDefinitionFor(deferredFamilyLines(deferred));
    const offered = [...upfront, searchTool];
    const estTokens = Math.ceil(JSON.stringify(offered).length / 4);
    expect(offered.length).toBeLessThanOrEqual(COMPACT_CORE_TOOL_IDS.size + 1);
    expect(estTokens).toBeLessThan(4_500);
    expect(searchTool.description).toContain("plugin_extra.*");
  });
});
