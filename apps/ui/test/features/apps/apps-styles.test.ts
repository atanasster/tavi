import { describe, expect, it } from "vitest";

import { stylesheet } from "../../css.js";

/** Read from the stylesheet as text: jsdom lays nothing out, so this proves the rules as written. */
const uncommented = (name: string): string => stylesheet(name).replace(/\/\*[\s\S]*?\*\//g, "");
/** The declarations of the rule whose selector list includes `selector`. */
const ruleIn = (name: string, selector: string): string =>
  [...uncommented(name).matchAll(/([^{}]+)\{([^}]*)\}/g)].find((match) =>
    match[1]!.split(",").some((each) => each.trim() === selector),
  )?.[2] ?? "";
const rule = (selector: string): string => ruleIn("apps.css", selector);

describe("the tool review", () => {
  it("wraps a long tool id or link, and puts a tool's choices on another line where they have no room", () => {
    expect(rule(".mcp-tools > li")).toMatch(/overflow-wrap:\s*anywhere/);
    expect(rule(".mcp-tool-choices")).toMatch(/flex-wrap:\s*wrap/);
  });
});

describe("the Connected / Discover switch", () => {
  it("draws the segment the page is on as chosen, as the top nav's active one", () => {
    expect(ruleIn("controls.css", '.segment[aria-current="page"]')).toBe(ruleIn("controls.css", ".segment.active"));
    expect(ruleIn("controls.css", ".segment.active")).toMatch(/background:\s*hsl\(var\(--card\)\)/);
  });
});
