import { TOOL_PROFILES, type ToolProfile } from "@tavi/contracts";
import { MAX_BACKGROUND_MODEL_IDLE_SECONDS } from "../server/parse.js";
import { admitMemoryOverride } from "../server/workspace-settings-commands.js";
import { OLLAMA_KEEP_ALIVE_PATTERN } from "@tavi/agent-host/models";
import { isNewDataDirectory, provisionCredentialKey } from "../features/credentials/store.js";
import { prefixedId } from "@tavi/node-kit";
import {
  acquireDataDirectoryOwnership,
  type DataDirectoryOwner,
  DatabaseClient,
  DEFAULT_SQLITE_CACHE_KB,
  DEFAULT_SQLITE_MMAP_BYTES,
  LOW_MEMORY_SQLITE_CACHE_KB,
  LOW_MEMORY_SQLITE_MMAP_BYTES,
  type OpenDatabaseOptions,
} from "@tavi/runtime";
import type { RuntimeMemoryProfile, TaviRuntime, TaviRuntimeOptions, TaviRuntimeOverrides } from "./types.js";
import type { CompositionBase, LateBindings } from "./context.js";
import { composeCore } from "./core.js";
import { composeDevices } from "./devices.js";
import { composeMemory } from "./memory.js";
import { composeSandbox } from "./sandbox.js";
import { composeBrowser } from "./browser.js";
import { composeAccess } from "./access.js";
import { composePlugins } from "./plugins.js";
import { composeModels } from "./models.js";
import { composeOauth } from "./oauth.js";
import { composeChannels } from "./channels.js";
import { composeTools } from "./tools.js";
import { composeFolders } from "./folders.js";
import { composeHosts } from "./hosts.js";
import { composeResearchTools } from "./research-tools.js";
import { composeRunEvents } from "./run-events.js";
import { composeApprovals } from "./approvals.js";
import { composeAsking } from "./asking.js";
import { composeWorkflow } from "./workflow.js";
import { composeRoutines } from "./routines.js";
import { composeSchedules } from "./schedules.js";
import { composeConversations } from "./conversations.js";
import { composeBuiltinPlugins } from "./builtin-plugins.js";
import { composeExternalPlugins } from "./external-plugins.js";
import { composeLifecycle, StartupCleanupIncomplete } from "./lifecycle.js";

export async function composeTaviRuntime(options: TaviRuntimeOptions, overrides: TaviRuntimeOverrides = {}): Promise<TaviRuntime> {
  // An in-memory run has no data directory, so owning one would create a
  // directory the caller never asked for and refuse runs while any owner exists.
  const needsOwnership = options.inMemory !== true;
  // Refused before anything is owned or opened: an undeclared memory service never starts.
  admitMemoryOverride(overrides.memoryOverride);
  // Unique per process, not just per pid: the session is the event stream's
  // epoch and the owner of execution leases, and a restarted daemon that reuses
  // its pid (PID 1 in a container, every time) would otherwise accept a cursor
  // from before the restart and read a dead session's leases as its own.
  const sessionId = options.ownerSession ?? prefixedId(`session-${process.pid}`);

  // Ownership is taken before the store opens, and every fallible step lives
  // inside the region that releases it: a store or migration failure must not
  // leak the lock for the lifetime of the process.
  let ownership: DataDirectoryOwner | undefined;
  let store: DatabaseClient | undefined;
  // Read before the store opens, which creates the database: whether this is the directory's first open.
  let fresh = false;
  const memoryProfile = resolveMemoryProfile(options);
  try {
    if (needsOwnership) {
      ownership =
        overrides.ownership ??
        (await acquireDataDirectoryOwnership({
          dataDirectory: options.dataDirectory,
          sessionId,
          mode: memoryProfile.persistenceMode,
          ...(options.allowPublicDirectory === undefined ? {} : { allowPublicDirectory: options.allowPublicDirectory }),
        }));
    }
    fresh = needsOwnership && overrides.store === undefined && isNewDataDirectory(options.dataDirectory);
    store =
      overrides.store ??
      (await DatabaseClient.open({
        ...buildStoreOptions(options, memoryProfile),
        ...(overrides.inspectCheckpoints === true ? { checkpointMode: "inspect" as const } : {}),
      }));
    // A new data directory's credential store is encrypted from the start: the key in the OS keychain where it
    // can keep it, else in credentials.key. Every directory that existed before stays as it was.
    if (fresh) await provisionCredentialKey(options.dataDirectory, overrides.credentialKeychain);
    return await buildRuntime(store, options, memoryProfile, overrides, ownership, sessionId);
  } catch (error) {
    if (error instanceof StartupCleanupIncomplete) throw error;
    await store?.close();
    await ownership?.release();
    throw error;
  }
}

/**
 * The runtime over an open store: each part composed in turn, from what the
 * parts before it built, and the late bindings for what a part reads from one
 * composed after it.
 */
async function buildRuntime(
  store: DatabaseClient,
  options: TaviRuntimeOptions,
  memoryProfile: RuntimeMemoryProfile,
  overrides: TaviRuntimeOverrides,
  ownership: DataDirectoryOwner | undefined,
  ownershipSessionId: string,
): Promise<TaviRuntime> {
  const late = {} as LateBindings;
  const base: CompositionBase = { store, options, memoryProfile, overrides, ownership, ownershipSessionId, late };
  try {
    const core = { ...base, ...composeCore(base) };
    const memory = { ...core, ...composeMemory(core) };
    const devices = { ...memory, ...(await composeDevices(memory)) };
    const sandbox = { ...devices, ...(await composeSandbox(devices)) };
    const browser = { ...sandbox, ...(await composeBrowser(sandbox)) };
    const access = { ...browser, ...(await composeAccess(browser)) };
    const plugins = { ...access, ...(await composePlugins(access)) };
    const models = { ...plugins, ...(await composeModels(plugins)) };
    const oauth = { ...models, ...composeOauth(models) };
    const channels = { ...oauth, ...(await composeChannels(oauth)) };
    const tools = { ...channels, ...(await composeTools(channels)) };
    const folders = { ...tools, ...composeFolders(tools) };
    const hosts = { ...folders, ...composeHosts(folders) };
    const researchTools = { ...hosts, ...(await composeResearchTools(hosts)) };
    const runEvents = { ...researchTools, ...composeRunEvents(researchTools) };
    const approvals = { ...runEvents, ...composeApprovals(runEvents) };
    const asking = { ...approvals, ...composeAsking(approvals) };
    const workflow = { ...asking, ...composeWorkflow(asking) };
    const routines = { ...workflow, ...composeRoutines(workflow) };
    const schedules = { ...routines, ...composeSchedules(routines) };
    const conversations = { ...schedules, ...composeConversations(schedules) };
    const builtinPlugins = { ...conversations, ...composeBuiltinPlugins(conversations) };
    const externalPlugins = { ...builtinPlugins, ...(await composeExternalPlugins(builtinPlugins)) };
    return await composeLifecycle(externalPlugins);
  } catch (error) {
    // What composition named before it failed: a lifecycle that started releases it on its own close.
    late.releaseBuiltinChannels?.();
    throw error;
  }
}

function parseNonNegativeIntEnv(name: string, min: number): number | undefined {
  const raw = process.env[name]?.trim();
  if (raw === undefined || !/^\d+$/.test(raw)) return undefined;
  const parsed = Number(raw);
  return Number.isSafeInteger(parsed) && parsed >= min ? parsed : undefined;
}

function parseBooleanEnv(name: string): boolean | undefined {
  const raw = process.env[name]?.trim().toLowerCase();
  if (raw === "1" || raw === "true" || raw === "yes" || raw === "on") return true;
  if (raw === "0" || raw === "false" || raw === "no" || raw === "off") return false;
  return undefined;
}

function parsePersistenceModeEnv(): "worker" | "in-process" | undefined {
  const raw = process.env["TAVI_PERSISTENCE_MODE"]?.trim();
  return raw === "worker" || raw === "in-process" ? raw : undefined;
}

/** `TAVI_LOCAL_KEEP_ALIVE`, when it is a value Ollama takes; anything else is ignored, as the other overrides are. */
function parseLocalKeepAliveEnv(): string | undefined {
  const raw = process.env["TAVI_LOCAL_KEEP_ALIVE"]?.trim();
  return raw !== undefined && OLLAMA_KEEP_ALIVE_PATTERN.test(raw) ? raw : undefined;
}

/** `TAVI_BACKGROUND_MODEL_IDLE`, in whole seconds from 0 to 3600; anything else is ignored. */
function parseBackgroundModelIdleEnv(): number | undefined {
  const raw = process.env["TAVI_BACKGROUND_MODEL_IDLE"]?.trim();
  if (raw === undefined || !/^\d{1,4}$/.test(raw)) return undefined;
  const seconds = Number(raw);
  return seconds <= MAX_BACKGROUND_MODEL_IDLE_SECONDS ? seconds : undefined;
}

function parseToolProfileEnv(): ToolProfile | undefined {
  const raw = process.env["TAVI_TOOL_PROFILE"]?.trim();
  return TOOL_PROFILES.find((profile) => profile === raw);
}

/** `--profile device`'s `--background-model-idle`: half a minute without a chat call before background work runs. */
const DEVICE_BACKGROUND_MODEL_IDLE_SECONDS = 30;

export function resolveMemoryProfile(options: Partial<TaviRuntimeOptions>): RuntimeMemoryProfile {
  const deviceProfile = options.deviceProfile === true;
  const lowMemory = options.lowMemory ?? parseBooleanEnv("TAVI_LOW_MEMORY") ?? deviceProfile;
  const persistenceMode = options.persistenceMode ?? parsePersistenceModeEnv() ?? (lowMemory ? "in-process" : "worker");
  const sqliteCacheKb =
    options.sqliteCacheKb ??
    parseNonNegativeIntEnv("TAVI_SQLITE_CACHE_KB", 64) ??
    (lowMemory ? LOW_MEMORY_SQLITE_CACHE_KB : DEFAULT_SQLITE_CACHE_KB);
  const sqliteMmapBytes =
    options.sqliteMmapBytes ??
    parseNonNegativeIntEnv("TAVI_SQLITE_MMAP_BYTES", 0) ??
    (lowMemory ? LOW_MEMORY_SQLITE_MMAP_BYTES : DEFAULT_SQLITE_MMAP_BYTES);
  const toolProfileOverride = options.toolProfile ?? parseToolProfileEnv() ?? (deviceProfile ? "voice" : undefined);
  const localKeepAlive = options.localKeepAlive ?? parseLocalKeepAliveEnv() ?? (deviceProfile ? "-1" : undefined);
  const backgroundModelIdleSeconds =
    options.backgroundModelIdleSeconds ??
    parseBackgroundModelIdleEnv() ??
    (deviceProfile ? DEVICE_BACKGROUND_MODEL_IDLE_SECONDS : undefined);
  // Per-channel checkpoints halve the bytes a turn writes: the device's SD card or eMMC wears less.
  const checkpointBlobs = parseBooleanEnv("TAVI_CHECKPOINT_BLOBS") ?? deviceProfile;
  return {
    deviceProfile,
    checkpointBlobs,
    lowMemory,
    persistenceMode,
    sqliteCacheKb,
    sqliteMmapBytes,
    ...(toolProfileOverride === undefined ? {} : { toolProfileOverride }),
    ...(localKeepAlive === undefined ? {} : { localKeepAlive }),
    ...(backgroundModelIdleSeconds === undefined ? {} : { backgroundModelIdleMs: backgroundModelIdleSeconds * 1000 }),
  };
}

function buildStoreOptions(options: TaviRuntimeOptions, profile: RuntimeMemoryProfile): OpenDatabaseOptions {
  if (options.inMemory === true) {
    return {
      databasePath: ":memory:",
      inMemory: true,
      mode: profile.persistenceMode,
      sqliteCacheKb: profile.sqliteCacheKb,
      sqliteMmapBytes: profile.sqliteMmapBytes,
    };
  }
  return {
    databasePath: `${options.dataDirectory}/tavi.sqlite`,
    artifactsDirectory: `${options.dataDirectory}/artifacts`,
    mode: profile.persistenceMode,
    sqliteCacheKb: profile.sqliteCacheKb,
    sqliteMmapBytes: profile.sqliteMmapBytes,
  };
}
