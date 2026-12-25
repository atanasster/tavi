import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { importedBy, staticallyImportedBy } from "./support/imports.js";

/**
 * What a CLI command loads before its own code runs: the static import graph of
 * the built entry, and of the chunk each light command's handler is loaded from.
 *
 * `tavi --version` used to load one 3.84 MB chunk holding the owner runtime, the
 * workflow and the plugins, because `main.ts` imported every command handler
 * (and the owner's `serve.ts`) statically. Each handler is now loaded by its own
 * `case`, and what only one path needs is loaded on that path. A static import
 * that drags one of these back in fails here, before it reaches anyone's start-up.
 */

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(root, "apps/cli/dist");
const runtimeDist = join(root, "packages/runtime/dist");

/** The packages no light path may load up front. */
const HEAVY = [
  "@tavi/agent-host/workflow",
  "@tavi/runtime",
  "@tavi/plugin-browser",
  "@tavi/plugin-pdf",
  "@tavi/plugin-video",
  "@tavi/plugin-sandbox",
  "@tavi/sensors",
  "@tavi/plugin-sensors",
  "rolldown",
  // The MCP client and SDK, loaded when the first MCP server starts or a flight is first searched; AJV with the first MCP tool's
  // schemas, undici with the first remote MCP request.
  "@modelcontextprotocol/client",
  "@modelcontextprotocol/core",
  "ajv",
  "undici",
];
/** The host allowlist language alone: a pure module with no runtime behind it, which the CLI's flag check needs. */
const ALLOWED = new Set(["@tavi/runtime/host-policy"]);

function heavy(specifier: string): boolean {
  if (ALLOWED.has(specifier)) return false;
  return HEAVY.some((name) => specifier === name || specifier.startsWith(`${name}/`));
}

/** Each heavy package a built file reaches through static imports, with the chunk that imports it. */
function heavyReachedFrom(start: string): string[] {
  return staticGraphOf(start).flatMap((file) =>
    staticallyImportedBy(readFileSync(file, "utf8"))
      .filter(heavy)
      .map((specifier) => `${specifier} (from ${file.slice(dist.length + 1)})`),
  );
}

/** The sources a built CLI file was bundled from, read from its source map. */
function sourcesOf(file: string): string[] {
  return (JSON.parse(readFileSync(`${file}.map`, "utf8")) as { sources: string[] }).sources;
}

/** The built chunk a source module was bundled into, read from the chunks' source maps. */
function chunkOf(source: string): string {
  const chunks = readdirSync(dist).filter(
    (file) =>
      file.endsWith(".mjs.map") && sourcesOf(join(dist, file.replace(/\.map$/, ""))).some((path) => path.endsWith(`/src/${source}`)),
  );
  expect(chunks, `the chunk that holds src/${source}`).toHaveLength(1);
  return join(dist, (chunks[0] ?? "").replace(/\.map$/, ""));
}

/** Every built file a file reaches through static imports, itself included. */
function staticGraphOf(start: string): string[] {
  const pending = [start];
  const visited = new Set<string>();
  while (pending.length > 0) {
    const file = pending.pop();
    if (file === undefined || visited.has(file)) continue;
    expect(existsSync(file), `Missing built module: ${file}; run the build`).toBe(true);
    visited.add(file);
    for (const specifier of staticallyImportedBy(readFileSync(file, "utf8"))) {
      if (specifier.startsWith(".")) pending.push(resolve(dirname(file), specifier));
    }
  }
  return [...visited];
}

describe("CLI start-up imports", () => {
  it("loads no owner runtime, workflow, plugin or bundler for --version and --help", () => {
    // The executable imports `main` only after its Node.js check, so the check runs on a Node.js too old for the rest.
    expect(staticGraphOf(join(dist, "executable.mjs"))).not.toContain(join(dist, "main.mjs"));
    expect(heavyReachedFrom(join(dist, "executable.mjs"))).toEqual([]);
    expect(heavyReachedFrom(join(dist, "main.mjs"))).toEqual([]);
  });

  // `tavi tasks` and an attached `tavi run` ask the owner over IPC; `tavi chat` is the
  // TUI over the owner. What their offline paths need is loaded when they take them.
  it.each([
    ["tasks", "features/tasks/client.ts"],
    ["run", "features/run/client.ts"],
    ["chat", "tui/index.ts"],
  ])("loads none of them up front for `tavi %s`", (_command, source) => {
    expect(heavyReachedFrom(chunkOf(source))).toEqual([]);
  });

  // Ink and React are the `terminal-ui` pack's, which an install may leave out: only the terminal UI's chunk, loaded
  // by import() where that is caught, imports them, and no other command reaches them.
  it("imports Ink and React only from the terminal UI's chunk", () => {
    const tui = chunkOf("tui/index.ts");
    const chunks = readdirSync(dist).filter((file) => file.endsWith(".mjs"));
    const importing = chunks.filter((file) =>
      staticallyImportedBy(readFileSync(join(dist, file), "utf8")).some(
        (specifier) => ["ink", "react"].includes(specifier) || specifier.startsWith("react/"),
      ),
    );
    expect(importing).toEqual([tui.slice(dist.length + 1)]);
    expect(staticGraphOf(join(dist, "main.mjs"))).not.toContain(tui);
  });

  // Attaching asks for the discovery files, the ownership probe and the IPC client
  // alone: `@tavi/runtime/owner-attach`, never the runtime's root, whose import
  // loads the SQLite loader and every repository and service.
  it("attaches to a live owner without loading the runtime's root", () => {
    for (const source of ["cli/live-owner.ts", "cli/owner-connection.ts"]) {
      const runtime = new Set(
        importedBy(readFileSync(chunkOf(source), "utf8")).filter((specifier) => specifier.startsWith("@tavi/runtime")),
      );
      expect([...runtime], `what src/${source}'s chunk loads from @tavi/runtime`).toEqual(["@tavi/runtime/owner-attach"]);
    }
    // The runtime ships no source maps, so the database client and the SQLite loader are found by their definitions.
    for (const file of staticGraphOf(join(runtimeDist, "owner-attach.mjs"))) {
      const text = readFileSync(file, "utf8");
      const loaded = importedBy(text).filter((specifier) => specifier === "better-sqlite3" || specifier.startsWith("@tavi/runtime"));
      expect(loaded, `what ${file} loads`).toEqual([]);
      expect(text, `${file} defines the database client`).not.toMatch(/\bDatabaseClient = class\b|\bclass DatabaseClient\b/u);
      expect(text, `${file} defines the SQLite loader`).not.toMatch(/\bfunction loadBetterSqlite3\b/u);
    }
  });

  // A spoken device's sensors: the ingress and the world state are loaded when a device or a sensor source first
  // needs them, never by an owner with neither.
  it("loads @tavi/sensors only by import(), never statically", () => {
    const chunks = readdirSync(dist).filter((file) => file.endsWith(".mjs"));
    const statically = chunks.filter((file) => staticallyImportedBy(readFileSync(join(dist, file), "utf8")).includes("@tavi/sensors"));
    expect(statically).toEqual([]);
    expect(chunks.some((file) => importedBy(readFileSync(join(dist, file), "utf8")).includes("@tavi/sensors"))).toBe(true);
  });

  // The home systems' sources: loaded once one is configured (`sensor.sources`), never by an owner with none.
  it("loads @tavi/plugin-sensors only by import(), never statically", () => {
    const chunks = readdirSync(dist).filter((file) => file.endsWith(".mjs"));
    const statically = chunks.filter((file) =>
      staticallyImportedBy(readFileSync(join(dist, file), "utf8")).includes("@tavi/plugin-sensors"),
    );
    expect(statically).toEqual([]);
    expect(chunks.some((file) => importedBy(readFileSync(join(dist, file), "utf8")).includes("@tavi/plugin-sensors"))).toBe(true);
  });

  // Model routing's pack: the provider is loaded when `tavi.router` starts, and its manifest, which the catalog reads
  // as data, is built in, so an install without the pack still lists the plugin and reads its settings' schema.
  it("loads @tavi/plugin-router only by import(), and never its manifest, which is built in", () => {
    const chunks = readdirSync(dist).filter((file) => file.endsWith(".mjs"));
    const statically = chunks.filter((file) =>
      staticallyImportedBy(readFileSync(join(dist, file), "utf8")).some((specifier) => specifier.startsWith("@tavi/plugin-router")),
    );
    expect(statically).toEqual([]);
    const loaded = chunks.flatMap((file) =>
      importedBy(readFileSync(join(dist, file), "utf8")).filter((specifier) => specifier.startsWith("@tavi/plugin-router")),
    );
    expect(loaded.length).toBeGreaterThan(0);
    expect(new Set(loaded)).toEqual(new Set(["@tavi/plugin-router"]));
  });

  // The guard mod's pack: its check is loaded when `tavi.guard` starts, and its manifest (its id and hooks' disclosure)
  // is built in, so an install without the pack still lists the plugin and says what its hook would do.
  it("loads @tavi/plugin-guard only by import(), and never its manifest, which is built in", () => {
    const chunks = readdirSync(dist).filter((file) => file.endsWith(".mjs"));
    const statically = chunks.filter((file) =>
      staticallyImportedBy(readFileSync(join(dist, file), "utf8")).some((specifier) => specifier.startsWith("@tavi/plugin-guard")),
    );
    expect(statically).toEqual([]);
    const loaded = chunks.flatMap((file) =>
      importedBy(readFileSync(join(dist, file), "utf8")).filter((specifier) => specifier.startsWith("@tavi/plugin-guard")),
    );
    expect(loaded.length).toBeGreaterThan(0);
    expect(new Set(loaded)).toEqual(new Set(["@tavi/plugin-guard"]));
  });

  // A channel's pack: its code is loaded when its plugin (`tavi.<channel>`) starts, and its descriptor, which the catalog
  // lists the channel by, is built in as data, so an install without the pack still knows the channel's saved connections.
  it.each(["telegram", "gmail", "mailgun"])("loads @tavi/plugin-%s's channel only by import(), its descriptor built in", (channel) => {
    const name = `@tavi/plugin-${channel}`;
    const chunks = readdirSync(dist).filter((file) => file.endsWith(".mjs"));
    const statically = chunks.filter((file) =>
      staticallyImportedBy(readFileSync(join(dist, file), "utf8")).some(
        (specifier) => specifier === name || specifier.startsWith(`${name}/`),
      ),
    );
    expect(statically).toEqual([]);
    const loaded = chunks.flatMap((file) =>
      importedBy(readFileSync(join(dist, file), "utf8")).filter((specifier) => specifier === name || specifier.startsWith(`${name}/`)),
    );
    expect(new Set(loaded)).toEqual(new Set([`${name}/channel`]));
    // Of the package, only the descriptor is inlined, in the catalog's chunk (a chunk with no map only re-exports). The
    // map follows the package's own map back to its source, so it names src/descriptor.ts, not the built file.
    const inlined = chunks
      .filter((file) => existsSync(join(dist, `${file}.map`)))
      .flatMap((file) =>
        sourcesOf(join(dist, file))
          .filter((source) => source.includes(`/packages/builtin/${channel}/`))
          .map((source) => `${file}: ${source}`),
      );
    expect(inlined).toEqual([
      `${chunkOf("features/plugins/catalog.ts").slice(dist.length + 1)}: ../../../packages/builtin/${channel}/src/descriptor.ts`,
    ]);
  });

  // The `mcp` pack (the MCP SDK, AJV, undici) and flight search's: each is imported statically only by the chunk an
  // optionalImport loads (the MCP client's, the schemas', flight search's host), or by import() itself, so an install
  // without them starts, serves chats and says how to add them. The owner's start reaches none of those chunks.
  it("imports the mcp pack and @tavi/plugin-flights only from the chunks loaded through optionalImport", () => {
    const chunks = readdirSync(dist).filter((file) => file.endsWith(".mjs"));
    const named = (specifier: string, names: readonly string[]): boolean =>
      names.some((name) => specifier === name || specifier.startsWith(`${name}/`));
    const importing = (names: readonly string[]): string[] =>
      chunks.filter((file) => staticallyImportedBy(readFileSync(join(dist, file), "utf8")).some((specifier) => named(specifier, names)));
    const relative = (source: string): string => chunkOf(source).slice(dist.length + 1);
    expect(importing(["@modelcontextprotocol/client", "@modelcontextprotocol/core"])).toEqual([relative("features/mcp/client.ts")]);
    expect(importing(["ajv"])).toEqual([relative("features/mcp/schemas.ts")]);
    expect(importing(["undici"])).toEqual([]);
    expect(importing(["@tavi/plugin-flights"])).toEqual([relative("features/flights/host.ts")]);
    // Loaded by import() where that is caught, the package's root alone (the catalog names flight search by its ids).
    const loaded = chunks.flatMap((file) =>
      importedBy(readFileSync(join(dist, file), "utf8")).filter((specifier) =>
        named(specifier, ["@modelcontextprotocol/client", "undici", "@tavi/plugin-flights"]),
      ),
    );
    expect(new Set(loaded)).toEqual(new Set(["@modelcontextprotocol/client", "undici", "@tavi/plugin-flights"]));
    const owner = staticGraphOf(chunkOf("server/serve.ts"));
    for (const source of ["features/mcp/client.ts", "features/mcp/schemas.ts", "features/flights/host.ts"])
      expect(owner, `the owner's start reaches src/${source}`).not.toContain(chunkOf(source));
  });

  // Desktop control's pack: imported statically only by its host's chunk, which the owner loads through optionalImport
  // while `tavi.desktop` is on, so an install without the pack starts and lists the plugin as not installed.
  it("imports @tavi/plugin-desktop only from its host's chunk, loaded through optionalImport", () => {
    const chunks = readdirSync(dist).filter((file) => file.endsWith(".mjs"));
    const named = (specifier: string): boolean => specifier === "@tavi/plugin-desktop" || specifier.startsWith("@tavi/plugin-desktop/");
    const importing = chunks.filter((file) => staticallyImportedBy(readFileSync(join(dist, file), "utf8")).some(named));
    expect(importing).toEqual([chunkOf("features/desktop/host.ts").slice(dist.length + 1)]);
    expect(staticGraphOf(chunkOf("server/serve.ts"))).not.toContain(chunkOf("features/desktop/host.ts"));
  });

  // The daily brief's pack: imported statically only by its host's chunk, which the owner loads through optionalImport
  // while `tavi.collectors` is on, so an install without the pack starts and lists the plugin as not installed.
  it("imports @tavi/plugin-collectors only from its host's chunk, loaded through optionalImport", () => {
    const chunks = readdirSync(dist).filter((file) => file.endsWith(".mjs"));
    const named = (specifier: string): boolean =>
      specifier === "@tavi/plugin-collectors" || specifier.startsWith("@tavi/plugin-collectors/");
    const importing = chunks.filter((file) => staticallyImportedBy(readFileSync(join(dist, file), "utf8")).some(named));
    expect(importing).toEqual([chunkOf("features/collectors/host.ts").slice(dist.length + 1)]);
    expect(staticGraphOf(chunkOf("server/serve.ts"))).not.toContain(chunkOf("features/collectors/host.ts"));
  });

  // The video engine's pack: imported statically only by its host's chunk, which the owner loads through optionalImport
  // while `tavi.video` is on (and the decoder's probe and doctor when asked), so an install without the pack starts
  // and lists the plugin as not installed.
  it("imports @tavi/plugin-video only from its host's chunk, loaded through optionalImport", () => {
    const chunks = readdirSync(dist).filter((file) => file.endsWith(".mjs"));
    const named = (specifier: string): boolean => specifier === "@tavi/plugin-video" || specifier.startsWith("@tavi/plugin-video/");
    const importing = chunks.filter((file) => staticallyImportedBy(readFileSync(join(dist, file), "utf8")).some(named));
    expect(importing).toEqual([chunkOf("features/video/host.ts").slice(dist.length + 1)]);
    expect(staticGraphOf(chunkOf("server/serve.ts"))).not.toContain(chunkOf("features/video/host.ts"));
  });

  // The PDF engine's pack: imported statically only by its host's chunk, which the owner loads through optionalImport
  // while `tavi.pdf` or `tavi.video` is on (and a picture's text, and doctor, when asked), so an install without the
  // pack starts and lists the plugin as not installed.
  it("imports @tavi/plugin-pdf only from its host's chunk, loaded through optionalImport", () => {
    const chunks = readdirSync(dist).filter((file) => file.endsWith(".mjs"));
    const named = (specifier: string): boolean => specifier === "@tavi/plugin-pdf" || specifier.startsWith("@tavi/plugin-pdf/");
    const importing = chunks.filter((file) => staticallyImportedBy(readFileSync(join(dist, file), "utf8")).some(named));
    expect(importing).toEqual([chunkOf("features/pdf/host.ts").slice(dist.length + 1)]);
    expect(staticGraphOf(chunkOf("server/serve.ts"))).not.toContain(chunkOf("features/pdf/host.ts"));
  });

  // The browser pack: its engine's package is imported statically only by the engine's host chunk, which the owner
  // loads at the browser's first use, and its site skills' only by theirs; the light modules (the Chromium check, the
  // renderer, the request signer's identity) by import() through optionalImport. The browser view's manifest is
  // inlined. So an install without the pack starts and lists its plugins as not installed.
  it("imports the browser pack's packages only from their hosts' chunks, the rest by import() through optionalImport", () => {
    const chunks = readdirSync(dist).filter((file) => file.endsWith(".mjs"));
    const named = (specifier: string, name: string): boolean => specifier === name || specifier.startsWith(`${name}/`);
    const importing = (name: string): string[] =>
      chunks.filter((file) => staticallyImportedBy(readFileSync(join(dist, file), "utf8")).some((specifier) => named(specifier, name)));
    const relative = (source: string): string => chunkOf(source).slice(dist.length + 1);
    expect(importing("@tavi/plugin-browser")).toEqual([relative("features/browser/host.ts")]);
    expect(importing("@tavi/plugin-site-skills")).toEqual([relative("features/browser/site-skills-host.ts")]);
    expect(importing("@tavi/plugin-browser-view")).toEqual([]);
    const loaded = chunks.flatMap((file) =>
      importedBy(readFileSync(join(dist, file), "utf8")).filter((specifier) => named(specifier, "@tavi/plugin-browser")),
    );
    expect([...new Set(loaded)].sort()).toEqual([
      "@tavi/plugin-browser/chromium",
      "@tavi/plugin-browser/identity",
      "@tavi/plugin-browser/live",
      "@tavi/plugin-browser/playwright",
      "@tavi/plugin-browser/render",
    ]);
    const owner = staticGraphOf(chunkOf("server/serve.ts"));
    for (const source of ["features/browser/host.ts", "features/browser/site-skills-host.ts"])
      expect(owner, `the owner's start reaches src/${source}`).not.toContain(chunkOf(source));
  });
});
