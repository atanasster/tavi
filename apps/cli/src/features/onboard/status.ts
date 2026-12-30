import {
  MODEL_PROVIDER_PRESETS,
  ONBOARDING_ENV_KEYS,
  type CredentialsPayload,
  type ModelsPayload,
  type OnboardingDetectAnswer,
  type AsyncPersistenceRepositories,
  type IdeaCapability,
  type OnboardingFlow,
  type OnboardingServiceHost,
  type OnboardingStatus,
  type OnboardingStepKind,
  type OnboardingSurface,
  type ToolProfile,
} from "@tavi/contracts";
import { DEFAULT_LOCALE, type Locale } from "@tavi/contracts/i18n";
import { coreIn } from "@tavi/contracts/locales/core-server";
import {
  BUILTIN_ONBOARDING_PROVIDER_ID,
  deriveStatus,
  placesOn,
  hostFallbackFlow,
  resolveFlow,
  type FlowContext,
  type OnboardingLiveFacts,
  type OnboardingProviderRegistry,
  type ResolvedFlow,
} from "@tavi/agent-host/onboarding-host";
import type { IpcAnswer } from "../../shared/ipc-decisions.js";
import type { LocalModelSetup } from "./local-model.js";
import type { OpenRouterSignIns } from "./openrouter.js";
import type { ChatGptCredential, ChatGptSignIns } from "./chatgpt.js";

/**
 * Where setup stands: the flow in use and each step's state, for `onboarding`, for Home and for `tavi doctor`. The
 * commands that change something are in `owner.ts`, which an owner loads when the first one is asked for.
 */

export interface OnboardingCommandDependencies {
  readonly repositories: Pick<AsyncPersistenceRepositories, "onboarding">;
  readonly principalOf: (workspaceId: string) => string | undefined;
  readonly providers: OnboardingProviderRegistry;
  /** Every family's live facts for a workspace (`liveOnboardingFacts`). */
  readonly facts: (workspaceId: string) => Promise<OnboardingLiveFacts>;
  /** What Tavi can do in the workspace now: the Ideas census, read, never built here (invariant 15). */
  readonly census: (workspaceId: string) => Promise<readonly IdeaCapability[]>;
  /** The channel kinds and connectable app ids available now, for `featured`. */
  readonly channelKinds: () => readonly string[];
  readonly appIds: (workspaceId: string) => Promise<readonly string[]>;
  readonly now: () => Date;
  /** The workspace's language: the host's own flow and a plugin's flow are asked in it. Absent: English. */
  readonly locale?: (workspaceId: string) => Promise<Locale>;
  /** Through the `tavi ui` bridge: `reset` and `provider` are the terminal's. */
  readonly fromBridge?: boolean;
  /** Detection in the process the flow runs in: its own environment and a fetch for the loopback probes. */
  readonly detection?: {
    readonly env: Readonly<Record<string, string | undefined>>;
    readonly fetch: typeof globalThis.fetch;
    readonly service?: boolean;
  };
  /** A model on this computer: the owner's one job that installs Ollama and downloads a model, made when first asked for. Absent offline. */
  readonly localModel?: () => Promise<LocalModelSetup>;
  /** The tools a chat on a local model is offered in the workspace: how much room a model needs. Absent, `compact`. */
  readonly localToolProfile?: (workspaceId: string) => Promise<ToolProfile>;
  /** The `credentials` and `models` commands, as a client would send them: every write goes through them (invariant 4). */
  readonly config?: {
    credentials(payload: CredentialsPayload): Promise<IpcAnswer<unknown>>;
    models(payload: ModelsPayload): Promise<IpcAnswer<unknown>>;
  };
  /** A connection and model as verify checks them, for a verify of a target that is not a role yet. */
  readonly target?: (connectionId: string, model: string) => Promise<NonNullable<OnboardingLiveFacts["model"]["main"]> | undefined>;
  /** Where this owner runs, for the keep-running step's command (SER8 UI-12); absent offline. */
  readonly serviceHost?: () => OnboardingServiceHost;
  /** One verify in flight per workspace and role, none again within 5 s; one gate per owner. */
  readonly verifyGate?: OnboardingVerifyGate;
  /** The owner's OpenRouter sign-ins, in its callback router; absent, `sign-in` is refused. */
  readonly signIns?: OpenRouterSignIns;
  /**
   * Sign in with ChatGPT: the owner's loopback sign-ins for the canvas,
   * and whether the credential store is encrypted at rest — a sign-in's token
   * record is kept only then. Absent, ChatGPT is not offered here.
   */
  readonly chatGpt?: {
    readonly signIns?: ChatGptSignIns;
    readonly encrypted: () => boolean;
    readonly kept?: () => Promise<ChatGptCredential | undefined>;
  };
}

/** How soon a verify of the same workspace and role may run again: each one spends a real completion. */
const VERIFY_REPEAT_MS = 5_000;

export interface OnboardingVerifyGate {
  /** A release when the verify may run, or undefined when one runs or ran within `VERIFY_REPEAT_MS`. */
  begin(key: string, now: number): (() => void) | undefined;
}

export function createVerifyGate(): OnboardingVerifyGate {
  const running = new Set<string>();
  const started = new Map<string, number>();
  return {
    begin: (key, now) => {
      if (running.has(key) || now - (started.get(key) ?? Number.NEGATIVE_INFINITY) < VERIFY_REPEAT_MS) return undefined;
      running.add(key);
      started.set(key, now);
      return () => running.delete(key);
    },
  };
}

/** The host's own flow's prompts, in `locale`: what an ideas step without its own falls back to, whichever provider's flow it is. */
const fallbackPrompts = (locale: Locale): FlowContext["fallbackPrompts"] =>
  hostFallbackFlow(coreIn(locale)).steps.find((step) => step.kind === "ideas")?.prompts ?? [];

/** The workspace's language, English when the owner cannot say. */
export const localeFor = async (deps: OnboardingCommandDependencies, workspaceId: string): Promise<Locale> =>
  (await deps.locale?.(workspaceId).catch(() => undefined)) ?? DEFAULT_LOCALE;

/** Onboarding's own rows for a workspace: read once per answer. */
export interface OnboardingRecords {
  readonly install: Awaited<ReturnType<OnboardingCommandDependencies["repositories"]["onboarding"]["install"]>>;
  readonly marks: Awaited<ReturnType<OnboardingCommandDependencies["repositories"]["onboarding"]["steps"]>>;
  readonly verifications: Awaited<ReturnType<OnboardingCommandDependencies["repositories"]["onboarding"]["verifications"]>>;
}

export async function recordsOf(deps: OnboardingCommandDependencies, workspaceId: string): Promise<OnboardingRecords> {
  const [install, marks, verifications] = await Promise.all([
    deps.repositories.onboarding.install(),
    deps.repositories.onboarding.steps(workspaceId),
    deps.repositories.onboarding.verifications(workspaceId),
  ]);
  return { install, marks, verifications };
}

/** The flow that answers: the selected one when installed, else the built-in, else none (null). */
export function flowInUse(deps: OnboardingCommandDependencies, selected: string | null): string | null {
  const wanted = selected ?? BUILTIN_ONBOARDING_PROVIDER_ID;
  if (deps.providers.get(wanted) !== undefined) return wanted;
  return deps.providers.get(BUILTIN_ONBOARDING_PROVIDER_ID) === undefined ? null : BUILTIN_ONBOARDING_PROVIDER_ID;
}

export function statusOf(
  deps: OnboardingCommandDependencies,
  workspaceId: string,
  facts: OnboardingLiveFacts,
  records: OnboardingRecords,
  flow: OnboardingFlow,
  surface: OnboardingSurface,
  flowFallback?: string,
): OnboardingStatus {
  return deriveStatus({
    ...facts,
    ...records,
    workspaceId,
    // With the built-in flow disabled and no plugin's installed, status still answers.
    providerId: flowInUse(deps, records.install.providerId),
    order: flowKinds(flow),
    places: placesOn(flow, surface),
    ...(flowFallback === undefined ? {} : { flowFallback }),
    flow: { version: flow.version, kinds: flowKinds(flow) },
  });
}

/** Every step kind the flow has, whatever the surface walks. */
export const flowKinds = (flow: OnboardingFlow): readonly OnboardingStepKind[] => [...new Set(flow.steps.map((step) => step.kind))];

export async function flowFor(
  deps: OnboardingCommandDependencies,
  workspaceId: string,
  surface: OnboardingSurface,
  facts: OnboardingLiveFacts,
  records: OnboardingRecords,
  detected?: OnboardingDetectAnswer,
): Promise<ResolvedFlow> {
  const [census, apps, locale] = await Promise.all([
    deps.census(workspaceId).catch(() => []),
    deps.appIds(workspaceId).catch(() => []),
    localeFor(deps, workspaceId),
  ]);
  // The status a provider sees is the host's, in the host fallback's order: it chooses an order of its own.
  const status = statusOf(deps, workspaceId, facts, records, hostFallbackFlow(), surface);
  const context: FlowContext = {
    surface,
    modelOpen: status.steps.find((step) => step.kind === "model")?.state !== "done",
    presets: MODEL_PROVIDER_PRESETS.map((preset) => preset.id),
    channels: deps.channelKinds(),
    apps,
    // Only the flow a person walks probes local servers; a status read never waits on them.
    ollamaReady: detected?.local.some((server) => server.preset === "ollama" && server.toolCapableModels > 0) === true,
    fallbackPrompts: fallbackPrompts(locale),
    census,
  };
  // Preset ids only, never a value: a running local server, or a preset whose key is set.
  const presetsDetected =
    detected === undefined
      ? []
      : [
          ...new Set([
            ...detected.local.filter((server) => server.models > 0).map((server) => server.preset),
            ...Object.entries(ONBOARDING_ENV_KEYS)
              .filter(([, names]) => names.some((name) => (detected.env as readonly string[]).includes(name)))
              .map(([preset]) => preset),
          ]),
        ];
  return await resolveFlow(
    deps.providers,
    records.install.providerId,
    { surface, status, census, presets: context.presets, channels: context.channels, apps, detected: presetsDetected, locale },
    context,
  );
}

/**
 * The resolved flow a status read orders by, kept a few seconds per registry,
 * workspace and surface (CORE-14): Home and the canvas read status often, and a
 * slow plugin flow must not hold every read for its deadline. A change to the
 * facts or records a flow is shown resolves it again; a walk always resolves afresh.
 */
const STATUS_FLOW_TTL_MS = 15_000;
interface KeptFlow {
  readonly at: number;
  readonly seen: string;
  readonly resolved: ResolvedFlow;
}
const statusFlows = new WeakMap<object, Map<string, KeptFlow>>();

/** The status in the order the flow walks on `surface` (the web's when not named). */
export async function onboardingStatus(
  deps: OnboardingCommandDependencies,
  workspaceId: string,
  surface: OnboardingSurface = "web",
): Promise<OnboardingStatus> {
  const [facts, records] = await Promise.all([deps.facts(workspaceId), recordsOf(deps, workspaceId)]);
  const cache = statusFlows.get(deps.providers) ?? new Map<string, KeptFlow>();
  statusFlows.set(deps.providers, cache);
  const key = `${workspaceId}\u0000${surface}`;
  // The language too: a flow resolved in one says its fallback in it.
  const seen = JSON.stringify([facts, records, await localeFor(deps, workspaceId)]);
  const now = deps.now().getTime();
  const kept = cache.get(key);
  const resolved =
    kept !== undefined && kept.seen === seen && now - kept.at < STATUS_FLOW_TTL_MS
      ? kept.resolved
      : await flowFor(deps, workspaceId, surface, facts, records);
  if (resolved !== kept?.resolved) cache.set(key, { at: now, seen, resolved });
  // Every step the flow has, on every surface, so each counts the same; one done elsewhere says where.
  const status = statusOf(deps, workspaceId, facts, records, resolved.flow, surface, resolved.fallback);
  // The funnel is this machine's own record, beside what live state says.
  const funnel = await deps.repositories.onboarding.funnel(workspaceId);
  const offered = {
    ...status,
    ...(deps.chatGpt === undefined ? {} : { chatGptSignIn: true }),
    ...(deps.serviceHost === undefined ? {} : { serviceHost: deps.serviceHost() }),
  };
  return Object.keys(funnel).length === 0 ? offered : { ...offered, funnel };
}
