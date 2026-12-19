import { statSync } from "node:fs";
import { join } from "node:path";

import {
  AnalyzerConfigSchema,
  VIDEO_LIMITS,
  type AnalyzerConfig,
  type AnalyzerEntry,
  type ResourceLimitPort,
  type SandboxHostPort,
  type VideoAnalyzerRegistry,
  type VideoCapability,
  type VideoDecoderFacts,
} from "@tavi/contracts";
import { errorMessage } from "@tavi/contracts/util";
import { NoFollowReadError, readNoFollowSync } from "@tavi/node-kit";

/**
 * What the owner knows of video without loading `@tavi/plugin-video`: the
 * host's options, how runs are confined, what `doctor` says, the analyser
 * configuration in `<data>/video/analyzers.json` and the MCP servers it names.
 * `tavi plugins`, the lifecycle and the model commands read these; the decoder
 * and the analysers themselves are put together in `host.ts`. This module
 * imports no plugin package: `host.ts` is reached only through `load-host.ts`,
 * since `@tavi/plugin-video` is the `video` pack's and an install may leave it out.
 */

export interface VideoHostOptions {
  /** `serve --video-ffmpeg` / `--video-ffprobe`: the person's binaries, when not on `PATH`. */
  readonly ffmpeg?: string;
  readonly ffprobe?: string;
  /** `serve --video-allow-unconfined`: on a Linux host whose sandbox is unavailable, run FFmpeg bare rather than refuse. */
  readonly allowUnconfined?: boolean;
  readonly platform?: NodeJS.Platform;
  readonly host?: SandboxHostPort;
  readonly limits?: ResourceLimitPort;
  /** What the owner's confinement denies every child (`ownerDenyRead`); by default what `serve` recorded for this data directory. */
  readonly ownerDenyRead?: readonly string[];
}

/** How video runs go on this host now (`doctor`): confined by srt, refused, or bare by the owner's choice. */
export function videoConfinement(options: VideoHostOptions = {}): "srt" | "refused" | "unconfined" {
  const platform = options.platform ?? process.platform;
  if (platform === "darwin") return "srt";
  if (platform === "linux" && options.host !== undefined && options.host.current().tier !== "unavailable") return "srt";
  return options.allowUnconfined === true ? "unconfined" : "refused";
}

/**
 * What `doctor` says of video: the FFmpeg found and its build, or why there
 * is none, and how runs are confined, with the sandbox's live check: srt
 * that does not work here fails every video call, which is said with its fix.
 */
export function videoDoctorFacts(
  facts: VideoDecoderFacts | { readonly missing: string },
  options: VideoHostOptions = {},
  sandbox?: { readonly works: boolean; readonly cause?: string | undefined; readonly fix?: string | undefined },
): Record<string, unknown> {
  const confinement = videoConfinement(options);
  const how =
    confinement === "srt"
      ? "each video is read in its own srt sandbox: no network, only its run directory writable"
      : confinement === "refused"
        ? "the sandbox is unavailable on this host, so video calls are refused: fix the sandbox (tavi sandbox setup), or start serve with --video-allow-unconfined"
        : "the sandbox is unavailable and serve was started with --video-allow-unconfined: videos are read unconfined, within their memory and time caps";
  const broken =
    confinement === "srt" && sandbox !== undefined && !sandbox.works
      ? {
          works: false,
          ...(sandbox.cause === undefined ? {} : { cause: sandbox.cause }),
          note: `the video tools fail until srt works here${sandbox.fix === undefined ? "" : ` (${sandbox.fix})`}; \`tavi config set video.enabled off\` turns them off meanwhile`,
        }
      : {};
  if ("missing" in facts) return { ffmpeg: "missing", fix: facts.missing, confinement, detail: how, ...broken };
  return {
    ffmpeg: facts.version,
    decoders: facts.decoders,
    features: facts.features,
    confinement,
    detail: how,
    limits: `${String(VIDEO_LIMITS.childMemoryMb)} MiB, ${String(VIDEO_LIMITS.processes)} pids; ${String(VIDEO_LIMITS.maxInputBytes / 1024 / 1024)} MiB and ${String(VIDEO_LIMITS.maxDurationSec / 60)} min a video`,
    ...(facts.warnings.length === 0 ? {} : { warnings: facts.warnings }),
    ...broken,
  };
}

/** Where the owner's analyser configuration lives: host configuration, never a workspace setting. */
export function analyzerConfigPath(dataDirectory: string): string {
  return join(dataDirectory, "video", "analyzers.json");
}

/** `analyzers.json`'s modification time and size, as one exact stamp; undefined while there is none. */
export function analyzerConfigStamp(dataDirectory: string): string | undefined {
  const stat = statSync(analyzerConfigPath(dataDirectory), { throwIfNoEntry: false });
  return stat === undefined ? undefined : `${String(stat.mtimeMs)}:${String(stat.size)}`;
}

/** The most an `analyzers.json` may hold. */
const ANALYZER_CONFIG_MAX_BYTES = 64 * 1024;

/**
 * The owner's `<data>/video/analyzers.json`, validated: absent means
 * the built-in chains; one that cannot be read or does not parse is an error
 * `doctor` shows, and the video tools then run with no analysers rather than
 * on a guess. Read without following a link, within a size cap.
 */
export function loadAnalyzerConfig(
  dataDirectory: string,
): { readonly config: AnalyzerConfig; readonly present: boolean } | { readonly error: string } {
  const path = analyzerConfigPath(dataDirectory);
  let bytes: Buffer | undefined;
  try {
    bytes = readNoFollowSync(path, { maxBytes: ANALYZER_CONFIG_MAX_BYTES });
  } catch (error) {
    if (error instanceof NoFollowReadError)
      return {
        error:
          error.reason === "too-large"
            ? `${path} is over ${String(ANALYZER_CONFIG_MAX_BYTES / 1024)} KiB`
            : `${path} is not a regular file`,
      };
    return { error: `${path} could not be read: ${errorMessage(error)}` };
  }
  // Only a file that is not there means the built-in chains; one that cannot be read is an error.
  if (bytes === undefined) return { config: AnalyzerConfigSchema.parse({}), present: false };
  const text = bytes.toString("utf8");
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return { error: `${path} is not JSON` };
  }
  const parsed = AnalyzerConfigSchema.safeParse(json);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return { error: `${path}: ${issue === undefined ? "invalid" : `${issue.path.join(".") || "(top)"}: ${issue.message}`}` };
  }
  return { config: parsed.data, present: true };
}

export type McpEntry = Extract<AnalyzerEntry, { readonly type: "mcp" }>;

/** An MCP entry's server as a plugin id: `mcp.<name>`, written either way in `analyzers.json`. */
export function mcpAnalyzerServer(entry: Pick<McpEntry, "server">): string {
  return entry.server.startsWith("mcp.") ? entry.server : `mcp.${entry.server}`;
}

/** Where the owner puts an MCP analyser's media for its server to read: the one such place inside the data directory. */
export function videoMcpExchange(dataDirectory: string, pluginId: string): string {
  return join(dataDirectory, "video", "mcp", pluginId);
}

/**
 * The MCP servers `analyzers.json` names: each one's stdio launch may
 * read its exchange directory. Read when the MCP host is made; a change takes
 * effect at the next `serve`, when every server starts afresh.
 */
export function videoMcpServers(dataDirectory: string): ReadonlySet<string> {
  const loaded = loadAnalyzerConfig(dataDirectory);
  if ("error" in loaded) return new Set();
  return new Set(
    CONFIGURED.flatMap((capability) =>
      loaded.config[capability].flatMap((entry) => (entry.type === "mcp" ? [mcpAnalyzerServer(entry)] : [])),
    ),
  );
}

/** One entry of a capability's chain as `doctor` shows it: who, where it runs, and whether it is in use. */
export interface AnalyzerChainEntry {
  readonly id: string;
  readonly type: AnalyzerEntry["type"];
  readonly local?: boolean;
  readonly status: "ready" | "not-installed" | "refused";
  readonly note?: string;
}

/** The capabilities `analyzers.json` configures; `describe` is the model's own. */
export const CONFIGURED: readonly Exclude<VideoCapability, "describe">[] = ["pose", "transcribe", "ocr"];

/** Each capability's chain as configured, and why `analyzers.json` was not used: what `doctor` and the setup notes read. */
export interface AnalyzerChains {
  readonly chains: Readonly<Partial<Record<VideoCapability, readonly AnalyzerChainEntry[]>>>;
  /** Why `analyzers.json` was not used, when it was not. */
  readonly configError?: string | undefined;
}

/** What `doctor` says of the analysers: each capability's chain, and why `analyzers.json` was not used. */
export function videoAnalyzerFacts(analyzers: AnalyzerChains, dataDirectory: string): Record<string, unknown> {
  return {
    config: analyzerConfigPath(dataDirectory),
    // Video's speech and voice messages share this one chain: "ready", or why none can run.
    transcription: transcribeSetupNote(analyzers) ?? "ready",
    ...(analyzers.configError === undefined
      ? {}
      : { configError: analyzers.configError, note: "no analyser runs until analyzers.json parses" }),
    chains: Object.fromEntries(
      CONFIGURED.map((capability) => [
        capability,
        (analyzers.chains[capability] ?? []).map(
          (entry) =>
            `${entry.id} (${entry.type}${entry.local === false ? ", remote" : ""}): ${entry.status}${entry.note === undefined ? "" : `, ${entry.note}`}`,
        ),
      ]),
    ),
  };
}

/**
 * Why no transcription analyser can run, in the person's terms: each configured entry that is not ready, with its
 * reason, or that none is configured. Undefined when one is ready.
 */
export function transcribeSetupNote(analyzers: AnalyzerChains): string | undefined {
  if (analyzers.configError !== undefined) return `analyzers.json could not be used (${analyzers.configError})`;
  const chain = analyzers.chains.transcribe ?? [];
  if (chain.some((entry) => entry.status === "ready")) return undefined;
  if (chain.length === 0) return "no transcription analyser (whisper.cpp with a ggml model) is named in analyzers.json";
  return chain.map((entry) => `${entry.id}: ${entry.note ?? entry.status}`).join("; ");
}

export interface VideoAnalyzers extends AnalyzerChains {
  readonly registry: VideoAnalyzerRegistry;
  /** Closes every analyser. */
  close(): Promise<void>;
}

/** No analyser at all: what the owner has while the video host is not loaded (`tavi.video` off or not installed). */
export function noVideoAnalyzers(): VideoAnalyzers {
  return {
    registry: {
      for: () => [],
      first: () => undefined,
      analyze: async (request) => ({
        ok: false,
        error: { code: "unavailable", retryable: false, message: `no analyser does ${request.capability} here` },
        tried: [],
      }),
    },
    chains: {},
    close: async () => undefined,
  };
}

/** The owner's analysers, whose chains can be read again from `analyzers.json` while it runs (voice setup writes it). */
export interface ReloadableAnalyzers extends VideoAnalyzers {
  reload(): Promise<void>;
  /**
   * Reads them again when `analyzers.json` changed since they were read (its stamp differs): a file written by hand
   * under a running owner is used from the next doctor, voice status or transcription, never only after a restart
   * (SER8 AIR-6).
   */
  freshen(): Promise<void>;
}

/** How long a replaced set of analysers lives on: a call already running on one finishes before it is closed. */
const REPLACED_ANALYZERS_CLOSE_MS = 10 * 60_000;

/**
 * `initial`, behind a registry that always asks the latest: `reload` reads them again with `read` (absent: nothing to
 * read again, as for a test's own registry) and closes the ones replaced once a running call has had time to end.
 */
export function reloadableAnalyzers(
  initial: VideoAnalyzers,
  read?: () => Promise<VideoAnalyzers>,
  stamp?: () => string | undefined,
): ReloadableAnalyzers {
  let current = initial;
  let readStamp = stamp?.();
  // One read at a time: calls that find the file changed together wait on the same read.
  let reading: Promise<void> | undefined;
  return {
    registry: {
      for: (capability) => current.registry.for(capability),
      first: (call, options) => current.registry.first(call, options),
      analyze: (request, options) => current.registry.analyze(request, options),
    },
    get chains() {
      return current.chains;
    },
    get configError() {
      return current.configError;
    },
    close: async () => await current.close(),
    reload: async () => await reload(),
    freshen: async () => {
      if (read === undefined || stamp === undefined || stamp() === readStamp) return;
      await reload();
    },
  };
  async function reload(): Promise<void> {
    if (read === undefined) return;
    reading ??= (async () => {
      try {
        const replaced = current;
        // Stamped before the read: a write while it reads is read again next time.
        readStamp = stamp?.();
        current = await read();
        setTimeout(() => void replaced.close().catch(() => undefined), REPLACED_ANALYZERS_CLOSE_MS).unref();
      } finally {
        reading = undefined;
      }
    })();
    await reading;
  }
}
