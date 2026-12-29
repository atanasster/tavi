import { readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { temporaryDirectories } from "@tavi/test-support";
import { afterEach, expect, it } from "vitest";
import { readWebProviderConfiguration, webProviderChoices } from "../../src/features/search/provider-config.js";
const paths = temporaryDirectories();
const directory = () => {
  const path = paths.create("tavi-web-selection-");
  return path;
};
afterEach(() => paths.cleanup());
it("reads explicit per-workspace chains with one bounded deadline", () => {
  const path = directory();
  expect(readWebProviderConfiguration(path)).toEqual({ schemaVersion: 1, workspaces: {} });
  writeFileSync(
    join(path, "web-providers.json"),
    JSON.stringify({
      schemaVersion: 1,
      workspaces: {
        home: { search: { providers: ["primary", "backup"] }, fetch: { providers: ["builtin:public-fetch"], timeoutMs: 4000 } },
      },
    }),
  );
  expect(readWebProviderConfiguration(path).workspaces["home"]).toEqual({
    search: { providers: ["primary", "backup"], timeoutMs: 10_000 },
    fetch: { providers: ["builtin:public-fetch"], timeoutMs: 4000 },
  });
});
it.each([
  { providers: ["same", "same"] },
  { providers: ["a", "b", "c", "d", "e"] },
  { providers: ["a"], timeoutMs: 30_001 },
  { providers: [] },
  { providers: ["a"], apiKey: "secret" },
])("refuses malformed selection %j", (selection) => {
  const path = directory();
  writeFileSync(join(path, "web-providers.json"), JSON.stringify({ schemaVersion: 1, workspaces: { home: { search: selection } } }));
  expect(() => readWebProviderConfiguration(path)).toThrow();
});
it("refuses oversized files and symlinks", () => {
  const path = directory();
  const config = join(path, "web-providers.json");
  writeFileSync(config, " ".repeat(65_537));
  expect(() => readWebProviderConfiguration(path)).toThrow(/64 KiB/);
  rmSync(config);
  writeFileSync(join(path, "target"), "{}");
  symlinkSync(join(path, "target"), config);
  expect(() => readWebProviderConfiguration(path)).toThrow();
});
it("saves an order beside what else the file holds by then, and starts to use nothing of that before the next start", () => {
  const path = directory();
  const config = join(path, "web-providers.json");
  const fetch = { providers: ["builtin:public-fetch"], timeoutMs: 4000 };
  const written = (home: object) => writeFileSync(config, JSON.stringify({ schemaVersion: 1, workspaces: { home } }));
  written({ search: { providers: ["a"], timeoutMs: 7000 } });
  const choices = webProviderChoices(path);
  expect(choices.search("home")?.providers).toEqual(["a"]);
  written({ search: { providers: ["a"], timeoutMs: 7000 }, fetch });
  choices.order("home", ["b", "a"]);
  expect(JSON.parse(readFileSync(config, "utf8"))).toEqual({
    schemaVersion: 1,
    workspaces: { home: { search: { providers: ["b", "a"], timeoutMs: 7000 }, fetch } },
  });
  expect(choices.search("home")).toEqual({ providers: ["b", "a"], timeoutMs: 7000 });
  expect(choices.fetch("home")).toBeUndefined();
  choices.order("home", undefined);
  expect(JSON.parse(readFileSync(config, "utf8")).workspaces).toEqual({ home: { fetch } });
});
it("adds a provider to a saved order only while there is room, and never leaves one of nobody", () => {
  const path = directory();
  const choices = webProviderChoices(path);
  // With no order saved there is none to keep in step.
  choices.offered("a");
  expect(choices.search("home")).toBeUndefined();
  choices.order("home", ["a", "b", "c", "d"]);
  choices.offered("e");
  expect(choices.search("home")?.providers).toEqual(["a", "b", "c", "d"]);
  for (const id of ["a", "b", "c", "d"]) choices.withdrawn(id);
  // The last one stays: a search is refused then, and not sent to a provider that nobody chose.
  expect(choices.search("home")?.providers).toEqual(["d"]);
});
it("reads a damaged file only once it is needed", () => {
  const path = directory();
  writeFileSync(join(path, "web-providers.json"), "{");
  const choices = webProviderChoices(path);
  expect(() => choices.search("home")).toThrow(/not valid JSON/);
  expect(() => choices.order("home", ["a"])).toThrow(/not valid JSON/);
});
