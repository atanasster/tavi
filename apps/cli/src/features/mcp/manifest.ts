import { isAbsolute, normalize } from "node:path";

import {
  MCP_ABI,
  MCP_PLUGIN_PREFIX,
  McpSlugSchema,
  PROVIDER_ABI,
  PluginManifestSchema,
  TaviError,
  secretLookingName,
  type McpBlock,
  type McpPresetId,
  type PluginConfigField,
  type PluginManifest,
} from "@tavi/contracts";
import { zodIssues } from "@tavi/contracts/zod-util";

import { taviDescription } from "./descriptions.js";
import type { McpbManifest, McpbServer } from "./mcpb.js";
import type { NpmFetchResult } from "./npm.js";
import { PYTHON_BOOTSTRAP, type PypiFetchResult } from "./pypi.js";
import { presetOf } from "./presets/index.js";
import { serverLine } from "./results.js";
import { parseEnv, parseHeader } from "./specs.js";

/** An MCP server's plugin manifest, from the form it is added by: worked out, and written nowhere (`add.ts` writes it). */

/** An OAuth server's optional pre-registered client: CIMD or registration otherwise. */
const OWN_CLIENT_FIELDS: Readonly<Record<string, PluginConfigField>> = {
  clientId: {
    type: "string",
    required: false,
    description: "A client registered at the server's authorization server (optional: CIMD or registration otherwise)",
  },
  clientSecret: { type: "credential", required: false, description: "That client's secret, if it has one" },
};
/** The install forms: a remote url, an npm package, a local directory, or an external binary. */

export type McpAddForm =
  | { readonly kind: "url"; readonly url: string; readonly headers: readonly string[]; readonly lan: boolean; readonly oauth?: boolean }
  | { readonly kind: "npm"; readonly spec: string; readonly args: readonly string[] }
  /** A Python server from PyPI: wheels only, hash-pinned with uv, a pinned interpreter. */
  | { readonly kind: "pypi"; readonly spec: string; readonly args: readonly string[] }
  | { readonly kind: "dir"; readonly path: string; readonly argv: readonly string[] }
  | { readonly kind: "command"; readonly path: string; readonly args: readonly string[] }
  /** A `.mcpb` bundle: its files copied with the server, its manifest mapped; `args` follow its own. */
  | { readonly kind: "mcpb"; readonly path: string; readonly args: readonly string[] }
  /** A reviewed template: its settings are set after, with `tavi plugins config`. */
  | { readonly kind: "preset"; readonly preset: McpPresetId }
  /** An MCP Registry entry: one of its packages or remotes, as `option` names it, read from the registry again. */
  | { readonly kind: "registry"; readonly name: string; readonly version: string; readonly option: string };

export interface McpAddOptions {
  readonly slug: string;
  readonly form: McpAddForm;
  readonly version?: string;
  readonly name?: string;
  readonly description?: string;
  /** stdio: `KEY=value` literals, or `KEY=@setting` from a setting (a credential when the name looks secret). */
  readonly env?: readonly string[];
  /** stdio: domains the server may reach. */
  readonly domains?: readonly string[];
  readonly read?: readonly string[];
  readonly write?: readonly string[];
  readonly exposure?: McpBlock["exposure"];
  /** Settings declared as credentials whatever their names look like (a registry entry's secret inputs). */
  readonly credentials?: readonly string[];
}

/**
 * The manifest `add` writes. Every setting a header or variable names is
 * declared: a header's, and a secret-looking variable's, as a credential.
 * For `--dir`, argv elements naming a file in the directory become
 * `${package}/<path>` (the copied directory).
 */
export function mcpAddManifest(
  options: McpAddOptions,
  files?: (relative: string) => boolean,
  fetched?: NpmFetchResult | PypiFetchResult,
  interpreter?: PypiFetchResult["interpreter"],
  bundle?: { readonly manifest: McpbManifest; readonly server: McpbServer; readonly integrity: string },
): PluginManifest {
  const slug = McpSlugSchema.safeParse(options.slug);
  if (!slug.success)
    throw new TaviError(
      "INVALID_INPUT",
      `${JSON.stringify(options.slug)} is not a server name: lowercase letters and digits, starting with a letter, at most 19 characters`,
    );
  const config: Record<string, PluginConfigField> = {};
  const declare = (setting: string, type: PluginConfigField["type"], description: string): void => {
    if (config[setting] === undefined) config[setting] = { type, required: true, description };
  };
  // A bundle's own settings and environment first; the operator's --env wins over the bundle's.
  if (bundle !== undefined) Object.assign(config, bundle.server.config);
  const env = Object.fromEntries([
    ...Object.entries(bundle?.server.env ?? {}),
    ...(options.env ?? []).map(parseEnv).map(({ name, source }) => {
      if ("setting" in source)
        declare(
          source.setting,
          secretLookingName(name) || options.credentials?.includes(source.setting) === true ? "credential" : "string",
          `The server's ${name}`,
        );
      return [name, source] as const;
    }),
  ]);
  let block: Record<string, unknown>;
  let format: PluginManifest["provenance"]["format"];
  const form = options.form;
  const preset = form.kind === "preset" ? presetOf(form.preset) : undefined;
  if (form.kind === "registry") throw new TaviError("INTERNAL", "a registry entry is read into its own form first");
  if (form.kind === "preset") {
    if (preset === undefined) throw new TaviError("UNSUPPORTED", `no preset ${form.preset} in this build`);
    Object.assign(config, preset.config);
    // A server that registers no clients itself is given one of the person's own.
    if (preset.block.auth === "oauth") Object.assign(config, OWN_CLIENT_FIELDS);
    block = { abi: MCP_ABI, ...preset.block, preset: preset.id };
    format = "mcp-remote";
  } else if (form.kind === "url") {
    const headers = Object.fromEntries(
      form.headers.map(parseHeader).map(({ name, source }) => {
        if ("setting" in source) declare(source.setting, "credential", `The ${name} header's secret`);
        return [name, source];
      }),
    );
    const authenticated = Object.values(headers).some((source) => "setting" in source);
    // OAuth: an optional pre-registered client, else CIMD or DCR at login.
    if (form.oauth === true) Object.assign(config, OWN_CLIENT_FIELDS);
    block = {
      abi: MCP_ABI,
      transport: "http",
      url: { value: form.url },
      ...(Object.keys(headers).length === 0 ? {} : { headers }),
      ...(form.lan ? { network: { lan: true } } : {}),
      auth: form.oauth === true ? "oauth" : authenticated ? "headers" : "none",
    };
    format = "mcp-remote";
  } else {
    const stdio = {
      ...(Object.keys(env).length === 0 ? {} : { env }),
      ...((options.domains ?? []).length === 0 ? {} : { network: { domains: [...(options.domains ?? [])] } }),
      ...((options.read ?? []).length + (options.write ?? []).length === 0
        ? {}
        : { filesystem: { read: [...(options.read ?? [])], write: [...(options.write ?? [])] } }),
    };
    if (form.kind === "command") {
      block = { abi: MCP_ABI, transport: "stdio", command: [form.path, ...form.args], external: true, ...stdio };
      format = "mcp-command";
    } else if (form.kind === "mcpb") {
      if (bundle === undefined) throw new TaviError("INTERNAL", "a bundle's manifest needs its bundle");
      // A Python bundle runs on the uv-managed interpreter, pinned now.
      if (bundle.server.runtime === "python" && interpreter === undefined)
        throw new TaviError("INTERNAL", "a Python bundle needs its pinned interpreter");
      block = {
        abi: MCP_ABI,
        transport: "stdio",
        command: [...bundle.server.command, ...form.args],
        ...(bundle.server.runtime === "python" ? { interpreter } : {}),
        ...stdio,
      };
      format = "mcp-mcpb";
    } else if (form.kind === "npm") {
      if (fetched === undefined || "interpreter" in fetched)
        throw new TaviError("INTERNAL", "an npm server's manifest needs its fetched package");
      block = {
        abi: MCP_ABI,
        transport: "stdio",
        package: { registry: "npm", name: fetched.name, version: fetched.version, integrity: fetched.integrity },
        command: ["node", `\${package}/${fetched.entry}`, ...form.args],
        ...stdio,
      };
      format = "mcp-npm";
    } else if (form.kind === "pypi") {
      if (fetched === undefined || !("interpreter" in fetched))
        throw new TaviError("INTERNAL", "a Python server's manifest needs its fetched package");
      // The pinned interpreter, isolated (-I: no user site, no PYTHON* variables; -B: no bytecode written), runs the
      // package's console script from the installed tree.
      block = {
        abi: MCP_ABI,
        transport: "stdio",
        package: { registry: "pypi", name: fetched.name, version: fetched.version, integrity: fetched.integrity },
        interpreter: fetched.interpreter,
        command: ["python", "-I", "-B", "-c", PYTHON_BOOTSTRAP, "${package}/site", fetched.entry, ...form.args],
        ...stdio,
      };
      format = "mcp-pypi";
    } else {
      // Paths into the copied directory become `${package}/…`; `node` and `python` stay as they are.
      const argv = form.argv.map((arg, index) =>
        (index === 0 && (arg === "node" || arg === "python")) || isAbsolute(arg) || files?.(normalize(arg)) !== true
          ? arg
          : `\${package}/${normalize(arg)}`,
      );
      // `python` is the uv-managed interpreter, pinned now.
      block = {
        abi: MCP_ABI,
        transport: "stdio",
        command: argv,
        ...(argv[0] === "python" && interpreter !== undefined ? { interpreter } : {}),
        ...stdio,
      };
      format = "mcp-dir";
    }
  }
  if (options.exposure !== undefined) block = { ...block, exposure: options.exposure };
  const parsed = PluginManifestSchema.safeParse({
    schemaVersion: 2,
    abi: PROVIDER_ABI,
    // npm's closure is listed by its SRI integrity; a Python server's pins are `mcp.package` and its tree's requirements.txt.
    // A bundle is listed by its own file's integrity.
    provenance: {
      format,
      packages:
        bundle !== undefined
          ? [
              {
                name: bundlePackageName(bundle.manifest.name),
                version: bundle.manifest.version,
                integrity: bundle.integrity,
                license: serverLine(bundle.manifest.license ?? "", 128) || "UNLICENSED",
              },
            ]
          : fetched === undefined || "interpreter" in fetched
            ? []
            : [
                {
                  name: fetched.name,
                  version: fetched.version,
                  integrity: fetched.integrity,
                  license: serverLine(fetched.license, 128) || "UNLICENSED",
                },
              ],
    },
    id: `${MCP_PLUGIN_PREFIX}${slug.data}`,
    version: options.version ?? bundle?.manifest.version ?? "1.0.0",
    // A server's name is the operator's (its slug unless given) or a reviewed preset's — never a bundle's or a
    // listing's, which reach the model in `tools.search`'s description. Its description may be the
    // publisher's, cleaned: a person reads it, never the model.
    name: options.name ?? preset?.name ?? slug.data,
    description:
      options.description ??
      preset?.description ??
      (bundle?.manifest.description === undefined ? undefined : serverLine(bundle.manifest.description, 500) || undefined) ??
      taviDescription(form, slug.data),
    config,
    mcp: block,
  });
  if (!parsed.success)
    throw new TaviError("INVALID_INPUT", `the server cannot be added: ${zodIssues(parsed.error, "manifest").join("; ")}`);
  return parsed.data;
}

/** A bundle's name as a package name: lower case, other characters as `-`. */
function bundlePackageName(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9_.-]+/g, "-")
      .replace(/^[-.]+/, "")
      .slice(0, 214) || "bundle"
  );
}
