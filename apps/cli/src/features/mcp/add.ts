import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, isAbsolute, join, normalize } from "node:path";
import { randomUUID } from "node:crypto";

import type { FetchLike } from "@modelcontextprotocol/client";

import { bundleManifest, mcpbServer, readMcpbFile, type McpbArchive, type McpbManifest, type McpbServer } from "./mcpb.js";
import { serverLine } from "./results.js";
import { mcpAddManifest, type McpAddForm, type McpAddOptions } from "./manifest.js";
import { EXACT_VERSION, downloadBundle, registryEntry, registryForms, registryServer } from "./registry.js";
import { fetchNpmServer, parsePackageSpec, type NpmFetchOptions, type NpmFetchResult } from "./npm.js";
import {
  fetchPypiServer,
  findUv,
  managedInterpreter,
  parsePypiSpec,
  uvEnvironment,
  type PypiFetchOptions,
  type PypiFetchResult,
} from "./pypi.js";
import { challengedMetadataUrl } from "./oauth-provider.js";

import { PLUGIN_MANIFEST_FILE, TaviError, mcpFilesystemProblems, mcpFolderProblem, type PluginManifest } from "@tavi/contracts";
import { writeJsonAtomic } from "@tavi/node-kit";

/**
 * `tavi mcp add`: writes an MCP server's
 * plugin directory from the operator's flags, for the registry to install as
 * a **proposed** version. No server code runs here, and nothing is approved:
 * the probe and the review come after. Only the operator's own CLI
 * reaches this module.
 */

/** Where the plugin directory is written before the registry installs it. */
export interface McpAddPlacement {
  readonly dataDirectory: string;
  readonly home?: string;
  /** The MCP Registry a `registry` form is read from, and the guarded fetch that reaches it. */
  readonly registry?: { readonly fetch: FetchLike; readonly base: string };
}

/**
 * Writes the plugin directory under `<data>/mcp/.add/<uuid>` and returns it,
 * for the registry to install; the caller removes it afterwards. A `--dir`
 * server's files are copied to `server/` (the plugin limits apply when the
 * registry reads them).
 */
export async function writeMcpPluginDirectory(
  options: McpAddOptions,
  placement: McpAddPlacement & { readonly npm?: NpmFetchOptions; readonly pypi?: PypiFetchOptions },
): Promise<{ readonly directory: string; readonly manifest: PluginManifest; readonly notes: readonly string[] }> {
  const form = options.form;
  if (form.kind === "registry") return await fromRegistry(options, form, placement);
  if (form.kind === "dir") {
    if (!isAbsolute(form.path) || !existsSync(form.path) || !lstatSync(form.path).isDirectory())
      throw new TaviError("NOT_FOUND", `no server directory at ${form.path}`);
    // Checked before anything is copied: a server's files are never $HOME, Tavi's data or another tool's credentials.
    const refused = mcpFolderProblem(normalize(form.path), { home: placement.home ?? homedir(), dataDirectory: placement.dataDirectory });
    if (refused !== undefined) throw new TaviError("INVALID_INPUT", `the server cannot be added from there: ${refused}`);
  }
  if (form.kind === "command") {
    if (!isAbsolute(form.path)) throw new TaviError("INVALID_INPUT", "--command takes the binary's absolute path");
    if (!existsSync(form.path) || !statSync(form.path).isFile()) throw new TaviError("NOT_FOUND", `no file at ${form.path}`);
  }
  // A bundle is read whole — and its manifest mapped — before anything is written.
  let bundle: { readonly archive: McpbArchive; readonly manifest: McpbManifest; readonly server: McpbServer } | undefined;
  if (form.kind === "mcpb") {
    if (!isAbsolute(form.path) || !existsSync(form.path)) throw new TaviError("NOT_FOUND", `no bundle at ${form.path}`);
    const archive = readMcpbFile(form.path);
    const manifest = bundleManifest(archive.files);
    bundle = { archive, manifest, server: mcpbServer(manifest, archive.files) };
  }
  const files =
    form.kind === "dir"
      ? (relative: string): boolean => !relative.startsWith("..") && !isAbsolute(relative) && existsSync(join(form.path, relative))
      : undefined;
  if (form.kind === "pypi") parsePypiSpec(form.spec);
  // A local Python server runs on the uv-managed interpreter, pinned now.
  let interpreter: PypiFetchResult["interpreter"] | undefined;
  if ((form.kind === "dir" && form.argv[0] === "python") || bundle?.server.runtime === "python") {
    const uv = placement.pypi?.uv ?? findUv();
    if (uv === undefined)
      throw new TaviError(
        "CAPABILITY_MISSING",
        "uv was not found on PATH; a Python server runs on an interpreter uv manages (`tavi doctor` checks it)",
      );
    // Asked from an empty directory: nothing in the server's own folder chooses the interpreter.
    const neutral = mkdtempSync(join(tmpdir(), "tavi-uv-"));
    try {
      interpreter = await managedInterpreter(uv, uvEnvironment(placement.pypi?.uvEnv), neutral);
    } finally {
      rmSync(neutral, { recursive: true, force: true });
    }
  }
  // Checked before anything is fetched: the manifest's own rules, with a placeholder package.
  const mapped =
    bundle === undefined ? undefined : { manifest: bundle.manifest, server: bundle.server, integrity: bundle.archive.integrity };
  if (form.kind !== "npm" && form.kind !== "pypi")
    checkedManifest(mcpAddManifest(options, files, undefined, interpreter, mapped), placement);
  const directory = join(placement.dataDirectory, "mcp", ".add", randomUUID());
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  try {
    let fetched: NpmFetchResult | PypiFetchResult | undefined;
    if (form.kind === "npm" || form.kind === "pypi") {
      const packageDirectory = join(directory, "package");
      mkdirSync(packageDirectory, { mode: 0o700 });
      fetched =
        form.kind === "npm"
          ? await fetchNpmServer(parsePackageSpec(form.spec), packageDirectory, placement.npm ?? {})
          : await fetchPypiServer(parsePypiSpec(form.spec), packageDirectory, placement.pypi ?? {});
    }
    const manifest = checkedManifest(mcpAddManifest(options, files, fetched, interpreter, mapped), placement);
    if (form.kind === "dir") cpSync(form.path, join(directory, "server"), { recursive: true, verbatimSymlinks: true });
    for (const file of bundle?.archive.files ?? []) {
      const target = join(directory, "server", file.path);
      mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
      writeFileSync(target, file.data, { mode: file.executable ? 0o755 : 0o644 });
    }
    writeJsonAtomic(join(directory, PLUGIN_MANIFEST_FILE), manifest, { indent: 2, trailingNewline: true });
    const notes =
      bundle !== undefined
        ? [
            `${String(bundle.archive.files.length)} files from the bundle ${serverLine(bundle.manifest.name, 120)} ${bundle.manifest.version} (${bundle.archive.integrity.slice(0, 31)}…); nothing in it ran`,
            bundle.archive.signature === undefined
              ? "unsigned"
              : `signed (${bundle.archive.signature.scheme}, ${String(bundle.archive.signature.bytes)} bytes): shown only — the signature is not checked, and it is not a reason to trust the bundle`,
            ...(interpreter === undefined ? [] : [`runs on Python ${interpreter.version} (${interpreter.path})`]),
            ...bundle.server.notes,
          ]
        : fetched === undefined
          ? []
          : "interpreter" in fetched
            ? [
                `${String(fetched.files)} packages from PyPI, wheels only, every one pinned by its hash; nothing was built`,
                `runs on Python ${fetched.interpreter.version} (${fetched.interpreter.path})`,
                `license: ${serverLine(fetched.license, 128)}`,
                ...fetched.native.map((file) => `prebuilt native code: ${file}`),
              ]
            : [
                `${String(fetched.files)} packages from npm, every one with its integrity; no install script ran`,
                ...fetched.native.map((file) => `prebuilt native code: ${file}`),
                ...fetched.deprecated.map((line) => `deprecated: ${line}`),
              ];
    return { directory, manifest, notes };
  } catch (error) {
    rmSync(directory, { recursive: true, force: true });
    throw error;
  }
}

/**
 * A registry entry added: its `server.json` read again from the
 * registry — never taken from the page that showed it — and the chosen
 * package or remote added as its own form would be, its inputs as settings
 * (a secret one a credential). A bundle is downloaded under the guard and
 * checked against its SHA-256 first. The entry's words are the publisher's:
 * the server is proposed, probed and reviewed like any other.
 */
/** How long the add waits for a registry remote to say how it signs in. */
const SIGN_IN_PROBE_MS = 10_000;

async function fromRegistry(
  options: McpAddOptions,
  form: Extract<McpAddForm, { readonly kind: "registry" }>,
  placement: McpAddPlacement & { readonly npm?: NpmFetchOptions; readonly pypi?: PypiFetchOptions },
): Promise<{ readonly directory: string; readonly manifest: PluginManifest; readonly notes: readonly string[] }> {
  const registry = placement.registry;
  if (registry === undefined) throw new TaviError("UNAVAILABLE", "the MCP Registry is not reachable here");
  const server = await registryServer(registry.fetch, registry.base, form.name, form.version);
  const mapped = registryForms(server);
  const entry = mapped.forms.get(form.option);
  const shown = registryEntry(server, mapped);
  if (entry === undefined)
    throw new TaviError(
      "NOT_FOUND",
      `${shown.name} ${shown.version} has no way to add it as ${form.option}${shown.options.length === 0 ? "" : `; it has ${shown.options.map((option) => option.key).join(", ")}`}`,
    );
  let bundle: string | undefined;
  let concrete: McpAddForm;
  let oauth = false;
  if (entry.form.kind === "mcpb") {
    const bytes = await downloadBundle(registry.fetch, entry.form.url, entry.form.sha256);
    const folder = join(placement.dataDirectory, "mcp", ".add");
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    bundle = join(folder, `${randomUUID()}.mcpb`);
    writeFileSync(bundle, bytes, { mode: 0o600 });
    concrete = { kind: "mcpb", path: bundle, args: entry.form.args };
  } else if (entry.form.kind === "url") {
    // A remote the listing gives no headers for is probed once: a 401 naming its
    // protected-resource metadata (RFC 9728 §5.1) means it signs in with OAuth, as `--oauth` says by hand.
    // A server that never answers delays the add by the probe's deadline only, then stays as listed.
    const probe: FetchLike = async (input, init) => await registry.fetch(input, { ...init, signal: AbortSignal.timeout(SIGN_IN_PROBE_MS) });
    oauth = entry.form.headers.length === 0 && (await challengedMetadataUrl(entry.form.url, probe)) !== undefined;
    concrete = { kind: "url", url: entry.form.url, headers: entry.form.headers, lan: false, ...(oauth ? { oauth: true } : {}) };
  } else {
    concrete = { kind: entry.form.kind, spec: entry.form.spec, args: entry.form.args };
  }
  const version = EXACT_VERSION.test(server.version) && entry.form.kind !== "mcpb" ? { version: server.version } : {};
  try {
    const written = await writeMcpPluginDirectory(
      {
        ...version,
        ...options,
        form: concrete,
        env: [...entry.env, ...(options.env ?? [])],
        credentials: [...entry.credentials, ...(options.credentials ?? [])],
        ...(options.description !== undefined || shown.description === "" ? {} : { description: shown.description }),
      },
      placement,
    );
    const signIn = oauth ? ["it answered that it signs in with OAuth: connect it once it is reviewed (`tavi apps connect`)"] : [];
    return {
      ...written,
      notes: [
        `from the MCP Registry: ${shown.name} ${shown.version} (${form.option}) — the listing is its publisher's word, not a reason to trust it`,
        ...entry.notes,
        ...signIn,
        ...written.notes,
      ],
    };
  } finally {
    if (bundle !== undefined) rmSync(bundle, { force: true });
  }
}

/** The manifest with its folder grants checked against this owner's home and data directory. */
function checkedManifest(manifest: PluginManifest, placement: McpAddPlacement): PluginManifest {
  const problems =
    manifest.mcp === undefined
      ? []
      : mcpFilesystemProblems(manifest.mcp, { home: placement.home ?? homedir(), dataDirectory: placement.dataDirectory });
  if (problems.length > 0) throw new TaviError("INVALID_INPUT", `the server cannot be added: ${problems.join("; ")}`);
  return manifest;
}
