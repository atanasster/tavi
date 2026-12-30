import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { EmbeddedPackManifestSchema, type EmbeddedPackManifest } from "@tavi/contracts";

/**
 * The capability packs this Tavi's release has, and which of its built-in plugins run on which system. The owner asks
 * this at its start; what changes an install's packs is in `packs-install.ts`, which only the commands that do it load.
 */

/** The CLI's own package folder: the nearest `package.json` named `@tavi/cli` above `from` (`src/` or `dist/` alike). */
export function cliPackageDirectory(from: string = fileURLToPath(import.meta.url)): string {
  for (let directory = dirname(from); ; directory = dirname(directory)) {
    try {
      const manifest = JSON.parse(readFileSync(join(directory, "package.json"), "utf8")) as { readonly name?: unknown };
      if (manifest.name === "@tavi/cli") return directory;
    } catch {
      // No manifest here, or one that is not JSON: keep going up.
    }
    if (dirname(directory) === directory) throw new Error(`no @tavi/cli package above ${from}`);
  }
}

/** The CLI's own copy of its release's pack manifest (`dist/packs.json`), or `undefined` when this build has none. */
export function embeddedManifest(cliPackage: string): EmbeddedPackManifest | undefined {
  const path = join(cliPackage, "dist", "packs.json");
  if (!existsSync(path)) return undefined;
  return EmbeddedPackManifestSchema.parse(JSON.parse(readFileSync(path, "utf8")));
}

/**
 * In a checkout, which has no `dist/packs.json` until a release is packed, the packs as `scripts/packs.config.json`
 * names them (their ids and plugins); `undefined` when it cannot be read.
 */
export function checkoutPacks(
  cliPackage: string,
): readonly { readonly id: string; readonly plugins: readonly string[]; readonly platforms: readonly string[] | null }[] | undefined {
  try {
    const config = JSON.parse(readFileSync(join(cliPackage, "..", "..", "scripts", "packs.config.json"), "utf8")) as {
      readonly packs?: readonly { readonly id?: unknown; readonly plugins?: unknown; readonly platforms?: unknown }[];
    };
    const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : []);
    return (config.packs ?? []).flatMap((pack) =>
      typeof pack.id === "string"
        ? [{ id: pack.id, plugins: strings(pack.plugins), platforms: Array.isArray(pack.platforms) ? strings(pack.platforms) : null }]
        : [],
    );
  } catch {
    return undefined;
  }
}

/** The packs this Tavi knows, with their platforms: its release's `dist/packs.json`, else a checkout's config. */
let knownPacks:
  | readonly { readonly id: string; readonly plugins: readonly string[]; readonly platforms: readonly string[] | null }[]
  | undefined;
function packsKnownHere(): typeof knownPacks {
  if (knownPacks !== undefined) return knownPacks;
  try {
    const cliPackage = cliPackageDirectory();
    knownPacks = embeddedManifest(cliPackage)?.packs ?? checkoutPacks(cliPackage) ?? [];
  } catch {
    knownPacks = [];
  }
  return knownPacks;
}

/**
 * The platforms a built-in plugin's pack runs on when that is not every one (`tavi.desktop`'s `darwin`), or
 * `undefined` when it runs anywhere or no pack brings it. Advice to install it is given only where it runs (SER8 INST-8).
 */
export function builtinPlatforms(
  pluginId: string,
  packs: readonly {
    readonly id: string;
    readonly plugins: readonly string[];
    readonly platforms: readonly string[] | null;
  }[] = packsKnownHere() ?? [],
): readonly string[] | undefined {
  const pack = packs.find((candidate) => candidate.plugins.includes(pluginId));
  return pack?.platforms ?? undefined;
}

/** Whether a built-in plugin's pack runs on `platform` (one no pack brings runs everywhere). */
export function builtinRunsOn(
  pluginId: string,
  platform: string = process.platform,
  packs?: Parameters<typeof builtinPlatforms>[1],
): boolean {
  const platforms = builtinPlatforms(pluginId, packs);
  return platforms === undefined || platforms.includes(platform);
}
