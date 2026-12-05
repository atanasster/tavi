import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { PACK_KINDS } from "@tavi/contracts";

import { BUILTIN_PLUGINS } from "../apps/cli/src/features/plugins/catalog.js";
import {
  ADD_ONS,
  EXTERNAL_PLUGIN_SOURCES,
  NOT_YET_WIRED,
  TEST_SUPPORT,
  headlessPackageDirectories,
  installedClosure,
  readManifest,
  workspacePackageDirectories,
  type DependencyManifest,
} from "./support/dependency-rules.js";

/**
 * The capability packs (`scripts/packs.config.json`) against the code: the
 * built-in catalog, the workspace and the CLI's install. The config is the one
 * list of what a pack is made of; these checks keep it the list the code has.
 */

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** Node's `process.platform` values a pack may be limited to. */
const PLATFORMS = ["aix", "android", "darwin", "freebsd", "linux", "openbsd", "sunos", "win32"] as const;

/** The package every channel pack lists: it stays while any installed channel pack does. */
const CHANNEL_KIT = "@tavi/channel-kit";

interface Pack {
  readonly id: string;
  readonly title: string;
  readonly kind: (typeof PACK_KINDS)[number];
  readonly plugins: readonly string[];
  readonly packages: readonly string[];
  readonly external: readonly string[];
  readonly needs: readonly string[];
  readonly uses: readonly string[];
  readonly platforms: readonly string[] | null;
  readonly inFull: boolean;
}

interface PacksConfig {
  readonly schema: number;
  readonly profiles: Readonly<Record<string, readonly string[]>>;
  readonly packs: readonly Pack[];
}

const config = JSON.parse(readFileSync(join(repositoryRoot, "scripts", "packs.config.json"), "utf8")) as PacksConfig;
const packs = new Map(config.packs.map((pack) => [pack.id, pack]));
const core = packs.get("core");

/**
 * Workspace packages no pack holds, each deliberately: the external plugins'
 * sources (a person installs their bundle by path, `tavi plugins install`),
 * test support (never packed), and packages nothing wires in yet.
 */
const OUTSIDE_PACKS: readonly string[] = [...EXTERNAL_PLUGIN_SOURCES, ...TEST_SUPPORT, ...NOT_YET_WIRED];

const WORKSPACE = workspacePackageDirectories(repositoryRoot);
const manifestByName = new Map(
  WORKSPACE.map((directory) => {
    const manifest = readManifest(repositoryRoot, directory);
    return [String(manifest.name), { directory, manifest }] as const;
  }),
);
const nameOf = (directory: string): string => String(readManifest(repositoryRoot, directory).name);

/** The packs a pack's `needs` reach, itself included. */
function needed(id: string, seen = new Set<string>()): Set<string> {
  if (seen.has(id)) return seen;
  seen.add(id);
  for (const next of packs.get(id)?.needs ?? []) needed(next, seen);
  return seen;
}

/** The packs that list `name` among their packages. */
const holdersOf = (name: string): string[] => config.packs.filter((pack) => pack.packages.includes(name)).map((pack) => pack.id);

describe("capability packs (scripts/packs.config.json)", () => {
  it("is schema 1, with unique ids and well-formed entries", () => {
    expect(config.schema).toBe(1);
    expect(packs.size).toBe(config.packs.length);
    expect(core?.kind).toBe("core");
    for (const pack of config.packs) {
      expect(pack.id, pack.id).toMatch(/^[a-z][a-z0-9-]*$/);
      expect(pack.title.trim(), pack.id).not.toBe("");
      // `packs.json`'s reader takes any kind, so an older CLI reads a newer release; the config holds to the known ones.
      expect(PACK_KINDS, pack.id).toContain(pack.kind);
      expect(pack.kind === "core", pack.id).toBe(pack.id === "core");
      expect(typeof pack.inFull, pack.id).toBe("boolean");
      for (const list of [pack.plugins, pack.packages, pack.external, pack.needs, pack.uses]) {
        expect(new Set(list).size, pack.id).toBe(list.length);
      }
      if (pack.platforms !== null) {
        expect(pack.platforms.length, pack.id).toBeGreaterThan(0);
        for (const platform of pack.platforms) expect(PLATFORMS, pack.id).toContain(platform);
      }
    }
  });

  it("puts every core built-in plugin in core, and every other one in exactly one pack", () => {
    const owners = new Map<string, string[]>();
    for (const pack of config.packs) {
      for (const plugin of pack.plugins) owners.set(plugin, [...(owners.get(plugin) ?? []), pack.id]);
    }
    const misplaced = BUILTIN_PLUGINS.flatMap((plugin) => {
      const found = owners.get(plugin.id) ?? [];
      if (plugin.core) return found.length === 1 && found[0] === "core" ? [] : [`${plugin.id} (core) in ${found.join(", ") || "no pack"}`];
      return found.length === 1 ? [] : [`${plugin.id} in ${found.join(", ") || "no pack"}`];
    });
    expect(misplaced).toEqual([]);
  });

  it("gives each built-in that registers tools the pack the config puts it in", () => {
    const wrong = BUILTIN_PLUGINS.flatMap((plugin) => {
      if (plugin.pack === undefined && plugin.tools === undefined) return [];
      const holder = config.packs.find((pack) => pack.plugins.includes(plugin.id));
      return plugin.pack !== undefined &&
        plugin.tools !== undefined &&
        plugin.tools.length > 0 &&
        holder?.id === plugin.pack &&
        holder.kind !== "core"
        ? []
        : [`${plugin.id}: pack ${plugin.pack ?? "none"}, config ${holder?.id ?? "none"}`];
    });
    expect(wrong).toEqual([]);
  });

  it("names only plugins the built-in catalog has", () => {
    const catalog = new Set(BUILTIN_PLUGINS.map((plugin) => plugin.id));
    const unknown = config.packs.flatMap((pack) =>
      pack.plugins.filter((plugin) => !catalog.has(plugin)).map((plugin) => `${pack.id}: ${plugin}`),
    );
    expect(unknown).toEqual([]);
  });

  it("names only workspace packages, each in one pack, the channel kit in every channel pack and no other", () => {
    const problems: string[] = [];
    for (const pack of config.packs) {
      for (const name of pack.packages) if (!manifestByName.has(name)) problems.push(`${pack.id}: ${name} is not a workspace package`);
      if ((pack.kind === "channel") !== pack.packages.includes(CHANNEL_KIT)) problems.push(`${pack.id}: ${CHANNEL_KIT}`);
    }
    for (const name of manifestByName.keys()) {
      const holders = holdersOf(name);
      if (name !== CHANNEL_KIT && holders.length > 1) problems.push(`${name} in ${holders.join(", ")}`);
    }
    expect(problems).toEqual([]);
  });

  it("holds every workspace package in a pack, or lists it as deliberately outside one", () => {
    const outside = new Set(OUTSIDE_PACKS);
    const loose = WORKSPACE.filter((directory) => !outside.has(directory) && holdersOf(nameOf(directory)).length === 0);
    const doubly = OUTSIDE_PACKS.filter((directory) => holdersOf(nameOf(directory)).length > 0);
    expect({ loose, doubly }).toEqual({ loose: [], doubly: [] });
  });

  it("holds every package a release packs and every first-party package the CLI's install reaches", () => {
    const shipped = new Set([
      ...headlessPackageDirectories(repositoryRoot).map(nameOf),
      ...installedClosure(repositoryRoot, ["apps/cli"])
        .map((entry) => entry.manifest.name ?? "")
        .filter((name) => manifestByName.has(name)),
    ]);
    expect([...shipped].filter((name) => holdersOf(name).length === 0)).toEqual([]);
  });

  it("finds each pack's first-party dependencies in the packs it needs", () => {
    // The CLI's own manifest still names every pack's package as a dependency; the
    // dependency gates (`boundaries.test.ts`) rule it until each pack leaves it.
    const outside: string[] = [];
    for (const pack of config.packs) {
      const reach = new Set([...needed(pack.id)].flatMap((id) => packs.get(id)?.packages ?? []));
      for (const name of pack.packages.filter((name) => name !== "@tavi/cli")) {
        const manifest = manifestByName.get(name)?.manifest as DependencyManifest | undefined;
        const required = [
          ...Object.keys(manifest?.dependencies ?? {}),
          ...Object.keys(manifest?.peerDependencies ?? {}).filter((peer) => manifest?.peerDependenciesMeta?.[peer]?.optional !== true),
        ];
        for (const dependency of required.filter((dependency) => manifestByName.has(dependency) && !reach.has(dependency))) {
          outside.push(`${pack.id}: ${name} → ${dependency}`);
        }
      }
    }
    expect(outside).toEqual([]);
  });

  it("names third-party packages it alone brings: declared by the CLI or its own packages, by no other pack's", () => {
    const cli = manifestByName.get("@tavi/cli")?.manifest as DependencyManifest;
    /** What a manifest installs: its dependencies and peers, never its devDependencies. */
    const installs = (manifest: DependencyManifest | undefined): string[] => [
      ...Object.keys(manifest?.dependencies ?? {}),
      ...Object.keys(manifest?.peerDependencies ?? {}),
    ];
    const manifestOf = (name: string) => manifestByName.get(name)?.manifest as DependencyManifest | undefined;
    const wrong = config.packs.flatMap((pack) => {
      const declared = new Set([
        ...Object.keys(cli.dependencies ?? {}),
        ...Object.keys(cli.peerDependencies ?? {}),
        ...pack.packages.flatMap((name) => installs(manifestOf(name))),
      ]);
      // A package another pack holds that installs the name brings it with that pack: it is not this pack's alone.
      const elsewhere = new Set(
        config.packs
          .filter((other) => other.id !== pack.id)
          .flatMap((other) => other.packages.filter((name) => name !== "@tavi/cli").flatMap((name) => installs(manifestOf(name)))),
      );
      return pack.external
        .filter((name) => manifestByName.has(name) || !declared.has(name) || elsewhere.has(name))
        .map((name) => `${pack.id}: ${name}`);
    });
    expect(wrong).toEqual([]);
    const names = config.packs.flatMap((pack) => pack.external);
    expect(names.filter((name, index) => names.indexOf(name) !== index)).toEqual([]);
  });

  it("makes an add-on of an engine: no workspace package depends on its packages, and it needs that engine", () => {
    const addOns = config.packs.filter((pack) => pack.kind === "addon");
    expect(addOns.map((pack) => pack.id)).not.toEqual([]);
    expect([...ADD_ONS].sort()).toEqual(addOns.flatMap((pack) => pack.packages).sort());
    const wrong: string[] = [];
    for (const pack of addOns) {
      if (pack.packages.length === 0) wrong.push(`${pack.id}: no package`);
      if (!pack.needs.some((id) => packs.get(id)?.kind === "engine")) wrong.push(`${pack.id}: needs no engine`);
      for (const [name, { manifest }] of manifestByName) {
        const installs = { ...(manifest as DependencyManifest).dependencies, ...(manifest as DependencyManifest).peerDependencies };
        for (const addOn of pack.packages.filter((addOn) => addOn in installs)) wrong.push(`${name} depends on ${addOn}`);
      }
    }
    expect(wrong).toEqual([]);
  });

  it("names existing packs in needs and uses, never itself", () => {
    const wrong = config.packs.flatMap((pack) =>
      [...pack.needs, ...pack.uses].filter((id) => id === pack.id || !packs.has(id)).map((id) => `${pack.id} → ${id}`),
    );
    expect(wrong).toEqual([]);
  });

  it("has no cycle in needs, and every pack but core reaches core", () => {
    const cycles: string[] = [];
    const state = new Map<string, "visiting" | "done">();
    const visit = (id: string, path: readonly string[]): void => {
      if (state.get(id) === "done") return;
      if (state.get(id) === "visiting") {
        cycles.push([...path.slice(path.indexOf(id)), id].join(" → "));
        return;
      }
      state.set(id, "visiting");
      for (const next of packs.get(id)?.needs ?? []) visit(next, [...path, id]);
      state.set(id, "done");
    };
    for (const id of packs.keys()) visit(id, []);
    expect(cycles).toEqual([]);
    expect(core?.needs).toEqual([]);
    expect(config.packs.filter((pack) => pack.id !== "core" && !needed(pack.id).has("core")).map((pack) => pack.id)).toEqual([]);
  });

  it("has a device profile of core alone, and a full profile of every pack a full install includes", () => {
    expect(Object.keys(config.profiles).sort()).toEqual(["device", "full"]);
    for (const [profile, ids] of Object.entries(config.profiles)) {
      expect(
        ids.filter((id) => !packs.has(id)),
        profile,
      ).toEqual([]);
    }
    expect(config.profiles["device"]).toEqual(["core"]);
    expect(config.profiles["full"]).toEqual(config.packs.filter((pack) => pack.inFull).map((pack) => pack.id));
    // A profile installs what its packs need: each one is closed under `needs`.
    for (const [profile, ids] of Object.entries(config.profiles)) {
      const closed = new Set(ids.flatMap((id) => [...needed(id)]));
      expect(
        [...closed].filter((id) => !ids.includes(id)),
        profile,
      ).toEqual([]);
    }
  });
});
