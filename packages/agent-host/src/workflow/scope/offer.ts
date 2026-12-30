import type { RunnableConfig } from "@langchain/core/runnables";
import {
  DEFAULT_VOICE_CORE,
  isDeviceChat,
  isReadAloud,
  isOwnersHardwareTool,
  OWN_BODY_TOOLS,
  deviceOfChat,
  MAX_MODEL_TOOLS,
  type FailoverCode,
  type ModelError,
  type ModelTarget,
  type ToolDefinition,
  type ToolOfferContext,
  ruleAppliesToTurn,
  toolPatternMatches,
  BROWSER_REQUEST_HANDOFF_TOOL_ID,
  type InvocationContext,
  type PromptLayout,
  STEERS_PER_TURN,
  type ChatSteer,
  type ModelPort,
  policyAllowsTool,
  readerSessionAllows,
  TaviError,
  type WorkflowInvokeOptions,
  type parseAgentState,
  SESSIONS_SEARCH_TOOL_ID,
  isAttendedOrigin,
  answersNoChannelConversation,
  type EffectiveMemorySettings,
  type TaskExecutionPolicy,
  type ToolRule,
} from "@tavi/contracts";
import { definedOnly, errorMessage } from "@tavi/contracts/util";
import {
  TOOL_SEARCH_ID,
  deferAttendedFamilies,
  deferForCompactProfile,
  deferredFamilyLines,
  toolRevision,
  toolSearchDefinition,
  toolSearchDefinitionFor,
} from "../../tools/tool-routing.js";
import { validateToolInput } from "../dispatch.js";
import { threadIdOf, executionLeaseOf, assertLeaseCurrent } from "../run-config.js";
import { AGENTS_WAIT_TOOL_ID, ASK_USER_TOOL_ID, handoffAllowed } from "../waits.js";
import type { ChatMemoryState, DeviceSpeech } from "../options.js";
import type { TaskRow } from "./core.js";
import type { HookScope } from "./hooks.js";
import { CHANNEL_REPLY_TOOL } from "./gate.js";

/** The longest input schema an undisclosed call's refusal carries whole. */
const DISCLOSURE_SCHEMA_MAX_CHARS = 2_000;

/**
 * The tools a named device goes without: the owner's own hardware, in its chat and in a worker of that chat, but for
 * those that mean its own body in its chat (`OWN_BODY_TOOLS`, offered while it has the part); and in the chat the
 * question that waits for an answer, since the next thing said to a device is a message of its own and closes the
 * wait. It asks in its reply.
 */
async function deviceWithholding(facts: Pick<StepFacts, "deviceChat" | "forDevice">): Promise<(toolId: string) => boolean> {
  const [deviceChat, forDevice] = [await facts.deviceChat(), await facts.forDevice()];
  return (toolId) =>
    (forDevice && isOwnersHardwareTool(toolId) && !(deviceChat && OWN_BODY_TOOLS.has(toolId))) ||
    (deviceChat && toolId === ASK_USER_TOOL_ID);
}

/** A turn's models and tools: its baseline chain and failover, the tools it is offered and the steers it takes. */
export function createOfferScope(scope: HookScope) {
  const { channelOf, chatMemoryOf, executionPolicyOf, memorySettingsOf, memoryToolWithheld, now, options, originOf, rulesFor } = scope;
  const saver = options.checkpointSaver;
  /**
   * Per-admission observers, keyed by thread id.
   *
   * A single mutable field would let two concurrent admissions on the same
   * adapter deliver their events to each other's caller.
   */
  const observers = new Map<string, WorkflowInvokeOptions>();
  /**
   * The folder each running admission's tools act in, by thread:
   * the one this admission resolved, a resume's too. A resumed
   * turn keeps the folder its facts state, so the prompt stays byte-identical
   *, but its tools never act on a folder revoked since — a root the
   * owner restarted without, a `/folder reset` — and a folder changed
   * meanwhile is the one they use.
   */
  const admittedFolders = new Map<string, Pick<InvocationContext, "folder" | "folderUnavailable">>();
  /** `invocation` as a tool reads it: with this admission's folder when it resolved one. */
  const toolContextOf = (invocation: InvocationContext, config: RunnableConfig | undefined): InvocationContext => {
    const admitted = admittedFolders.get(threadIdOf(config));
    if (admitted === undefined) return invocation;
    const { folder: _folder, folderUnavailable: _folderUnavailable, ...rest } = invocation;
    return { ...rest, ...admitted };
  };
  /**
   * Stage 2's circuit breaker: consecutive failures per thread, reset at
   * the start of every admission (`invoke`, alongside `observers.set`) —
   * "per admission," not per run, so a thread that starts failing does not
   * stay degraded across a later, separate admission.
   */
  const compactionFailures = new Map<string, number>();
  /**
   * When each target may be called again, after a `Retry-After` it answered:
   * per adapter, so every task of this process honours it. A call
   * starts on the first target of its chain not waiting, and fails over to
   * none that is.
   */
  const coolingUntil = new Map<string, number>();
  const targetKey = (target: ModelTarget): string => `${target.connectionId}\u0000${target.model}`;
  const baselineChain: readonly ModelTarget[] = [{ connectionId: options.connectionId, model: options.model }, ...(options.fallback ?? [])];
  /**
   * Per admission, by thread id: `chain`, the default a turn with no
   * saved route runs — resolved as configured now at its first use — and
   * `held`, the chain the turn's first model step ran, which every later step
   * of the turn runs too. A default changed, or a chat's model chosen, while a
   * turn runs reaches the next turn rather than switching provider inside one.
   * Opened at the start of `invoke`, removed at its end.
   */
  const turnBaselines = new Map<
    string,
    { chain?: Promise<readonly ModelTarget[]>; held?: readonly ModelTarget[]; memoryUnavailableLogged?: boolean }
  >();
  const turnBaseline = (threadId: string, invocation: InvocationContext): Promise<readonly ModelTarget[]> => {
    const scope = { workspaceId: invocation.workspaceId, principalId: invocation.principalId };
    const resolve = async (): Promise<readonly ModelTarget[]> => {
      // A worker runs its chat's own model, when the chat has one: delegating never moves work to another model.
      const chatTaskId = invocation.chatTaskId;
      const chat =
        chatTaskId === undefined || chatTaskId === invocation.runId
          ? undefined
          : await (async () => {
              try {
                return await options.taskRouting?.effectiveTarget?.(scope, chatTaskId);
              } catch (error) {
                // A chat the router keeps no route for in this scope — not a task of this principal's — has no model of its
                // own to pass on; one whose chosen model is gone refuses the worker as it refuses the chat.
                if (error instanceof TaviError && error.code === "NOT_AUTHORIZED") return undefined;
                throw error;
              }
            })();
      if (chat !== undefined) return [chat];
      return (await options.taskRouting?.baseline?.(scope)) ?? baselineChain;
    };
    const turn = turnBaselines.get(threadId);
    if (turn === undefined) return resolve();
    turn.chain ??= resolve();
    return turn.chain;
  };
  /** What fails over: a rate limit or a provider fault. A quota, auth, a bad request or an abort does not. */
  const FAILOVER_CODES: ReadonlySet<ModelError["code"]> = new Set<FailoverCode>([
    "rate_limit",
    "provider",
    ...(options.routineAvailabilityFailover === true ? (["model_retired", "model_unavailable"] as const) : []),
  ]);
  const isFailoverCode = (code: ModelError["code"]): code is FailoverCode => FAILOVER_CODES.has(code);
  /** The workflow's clock in milliseconds; the real one when an injected clock gives no instant. */
  const nowMs = (): number => {
    const at = Date.parse(now());
    return Number.isNaN(at) ? Date.now() : at;
  };
  /** Who a turn's tools are offered to: the person, and whether they are the workspace's operator (MCP's people rule). */
  const offerContextOf = (invocation: InvocationContext): ToolOfferContext => ({
    workspaceId: invocation.workspaceId,
    principalId: invocation.principalId,
    operator: options.access.resolveWorkspace(invocation.workspaceId)?.principalId === invocation.principalId,
    ...(invocation.memoryReach === undefined ? {} : { memoryReach: invocation.memoryReach }),
    ...(invocation.messagingReplyTo === undefined
      ? {}
      : {
          messagingConnectionId: invocation.messagingReplyTo.connectionId,
          messagingConversationKind: invocation.messagingReplyTo.audience === "one-to-one" ? ("one-to-one" as const) : ("group" as const),
        }),
    ...(answersNoChannelConversation(invocation.messagingReplyTo) ? { outsideConversation: true as const } : {}),
  });
  /**
   * What one model step reads of its task, each read once, on first use (`StepFacts`): the step's own
   * listings, its `authorizedTools` and its facts all see the same row, policy, rules and offered list,
   * rather than each re-reading them. A re-check that guards a race (a fingerprint compared before
   * dispatch) takes a fresh one.
   */
  const stepFactsOf = (invocation: InvocationContext, taskId: string): StepFacts => {
    const once = <T>(read: () => Promise<T>): (() => Promise<T>) => {
      let held: Promise<T> | undefined;
      return () => {
        held ??= read();
        return held;
      };
    };
    const task = once(async () => await options.tasks.get(taskId));
    const policy = once(() => executionPolicyOf(taskId, task()));
    const origin = once(() => originOf(taskId, task()));
    const deviceChat = once(async () => {
      const row = await task();
      return row !== undefined && isDeviceChat(row);
    });
    const deviceSpeech = once(async () => {
      const row = await task();
      const deviceId = row === undefined ? undefined : deviceOfChat(row);
      return deviceId === undefined ? undefined : options.deviceSpeech?.(deviceId);
    });
    /** The chat the turn is for: its own, or the one a worker works for. */
    const chatWorkedFor = once(async () => {
      const chatId = invocation.chatTaskId;
      return chatId === undefined || chatId === taskId ? await task() : await options.tasks.get(chatId);
    });
    const forDevice = once(async () => {
      if (await deviceChat()) return true;
      const chat = await chatWorkedFor();
      return chat !== undefined && isDeviceChat(chat);
    });
    // A named device's chat can do what a typed one can, its everyday tools up front and the rest behind `tools.search`:
    // the whole list is tens of seconds of reading for a local model. It is held to its own list, or to `tools.voiceCore`,
    // where the person set one, to keep something out of the room, and, read aloud, on an owner whose every chat is.
    const runsLocal = once(async () => (await options.runsLocal?.(invocation.workspaceId, taskId)) === true);
    const chosenProfile = once(async () => await options.toolProfile?.(invocation.workspaceId, runsLocal));
    const toolProfile = once(async () => {
      const profile = await chosenProfile();
      if (!(await deviceChat()) || (profile === "voice" && isReadAloud(invocation.turnDevice))) return profile;
      return (await deviceSpeech())?.voiceCore !== undefined || (await options.voiceCoreSet?.(invocation.workspaceId)) === true
        ? "voice"
        : "compact";
    });
    const attended = once(async () => isAttendedOrigin(await origin()) && (await policy()).mode === "attended");
    // Whatever started the task: a message from a channel or a schedule's run is read by the same small model.
    const compactSet = once(async () => (await toolProfile()) === "compact");
    const voiceCore = once(async () => {
      // An attended chat under `tools.profile: "voice"` only; any other task keeps its tools.
      if ((await toolProfile()) !== "voice" || !((await deviceChat()) || (await attended()))) return undefined;
      const own = (await deviceSpeech())?.voiceCore;
      const listed = own ?? (await options.voiceCore?.(invocation.workspaceId)) ?? DEFAULT_VOICE_CORE;
      // A list the person set is never widened.
      const widened = own === undefined && (await deviceChat()) && (await options.voiceCoreSet?.(invocation.workspaceId)) !== true;
      const core = widened ? [...listed, ...OWN_BODY_TOOLS] : listed;
      const withheld = await deviceWithholding({ deviceChat, forDevice });
      return new Set(core.filter((id) => !withheld(id)));
    });
    const readAloud = once(async () => ((await deviceChat()) ? isReadAloud(invocation.turnDevice) : (await voiceCore()) !== undefined));
    return {
      task,
      policy,
      origin,
      attended,
      channel: once(() => channelOf(invocation)),
      rules: once(() => rulesFor(invocation.workspaceId, invocation)),
      narrowed: once(async () => await options.toolsForTask?.(taskId)),
      memorySettings: once(() => memorySettingsOf(invocation.workspaceId)),
      // The chat's memory mode starts from the step's own row: its parents are read afresh.
      chatMemory: once(async () => chatMemoryOf(taskId, invocation.chatMemoryMode, await task().catch(() => undefined))),
      layout: once(async () => await options.promptLayout?.(invocation.workspaceId)),
      toolDeferral: once(async () => await options.toolDeferral?.(invocation.workspaceId, runsLocal)),
      toolProfile,
      compactSet,
      // Fewer words only where the profile itself says so: a device's chat on a larger model keeps the whole of them.
      compact: once(async () => (await compactSet()) && (await chosenProfile()) === "compact"),
      deviceChat,
      deviceSpeech,
      forDevice,
      voiceCore,
      readAloud,
      spoken: once(async () => (await voiceCore()) !== undefined && (await readAloud())),
      // A spoken turn's list is its voice core alone: no other tool's offer check runs (the browser's loads Playwright).
      offered: once(async () => {
        const core = await voiceCore();
        const chat = await task();
        const workedFor = await chatWorkedFor();
        return await options.tools.listOffered({
          ...offerContextOf(invocation),
          taskId,
          ...definedOnly({
            task: chat,
            deviceId: chat === undefined ? undefined : deviceOfChat(chat),
            forDeviceId: workedFor === undefined ? undefined : deviceOfChat(workedFor),
          }),
          ...(core === undefined ? {} : { only: core }),
        });
      }),
    };
  };
  /**
   * A tool-wide deny rule hides the tool from the model and from
   * `tools.search`. The rules are read once per listing, not once per
   * tool: they are a query.
   */
  const hiddenByRule = async (
    invocation: InvocationContext,
    taskId: string,
    facts: StepFacts = stepFactsOf(invocation, taskId),
  ): Promise<(toolId: string) => boolean> => {
    // A profile's deny for this task's origin — or this turn's channel — hides the tool too.
    // A task narrowed to some tools (an agent definition's) is offered only those.
    // A policy's allowlist (a heartbeat tick's) narrows further, `tools.search` included.
    // Paused memory offers no memory tool and no past-chat search; capture off, no `memory.propose`.
    // A chat with memory off, or a private one, none of them either.
    // What a named device goes without is hidden too, from a worker of its chat as from the chat.
    const [origin, channel, rules, narrowed, policy, memorySettings, chatMemory, withheldFromDevice] = await Promise.all([
      facts.origin(),
      facts.channel(),
      facts.rules(),
      facts.narrowed(),
      facts.policy(),
      facts.memorySettings(),
      facts.chatMemory(),
      deviceWithholding(facts),
    ]);
    const denied = rules.filter(
      (rule) => rule.decision === "deny" && rule.argMatcher === undefined && ruleAppliesToTurn(rule, origin, channel, invocation.frontEnd),
    );
    // A delegated worker reads only the memory it was given, so not the person's other chats.
    const worker = invocation.memoryScopeRestricted === true;
    return (toolId) =>
      denied.some((rule) => toolPatternMatches(rule.toolPattern, toolId)) ||
      (narrowed !== undefined && toolId !== TOOL_SEARCH_ID && !narrowed(toolId)) ||
      !policyAllowsTool(policy, toolId) ||
      // A reader session is offered only what reads and reaches nothing outside, and its delivery tool when it has a
      // destination.
      !readerSessionAllows(
        policy,
        toolId === TOOL_SEARCH_ID
          ? { id: toolId, effect: "read-only", sink: "none" }
          : { id: toolId, effect: options.tools.get(toolId)?.effect ?? "external", sink: options.tools.get(toolId)?.sink },
        { hasDelivery: invocation.scheduleDelivery !== undefined },
      ) ||
      (worker && toolId === SESSIONS_SEARCH_TOOL_ID) ||
      withheldFromDevice(toolId) ||
      memoryToolWithheld(memorySettings, toolId, chatMemory, origin) !== undefined;
  };
  /**
   * Whether a task's built-in families wait behind `tools.search`: any task's with the compact tool set, and an
   * attended chat's under `models.promptLayout` `v2` (`ATTENDED_DEFERRED_FAMILIES`).
   */
  const defersBuiltins = async (
    invocation: InvocationContext,
    taskId: string,
    facts: StepFacts = stepFactsOf(invocation, taskId),
  ): Promise<boolean> =>
    (await facts.compactSet()) ||
    ((await facts.attended()) &&
      (await facts.layout()) === "v2" &&
      // `models.toolDeferral`: a local model keeps the whole list under `auto`, which it may search badly — unless
      // the list it would keep is past what one request may carry, where only MCP tools can give way: then it defers.
      ((await facts.toolDeferral()) !== false || builtinsPastModelLimit()));
  /** `builtinsPastModelLimit`'s answer for the registry listing it was last computed from. */
  let pastLimitOf: { readonly listed: readonly ToolDefinition[]; readonly past: boolean } | undefined;
  /**
   * Whether the tools that are not a server's, `tools.search` with them, are more than one request may list:
   * counted once per registry listing (the registry hands back the same array until a tool is added or removed).
   */
  const builtinsPastModelLimit = (): boolean => {
    const listed = options.tools.list();
    if (pastLimitOf?.listed !== listed) pastLimitOf = { listed, past: pastModelLimit(listed) };
    return pastLimitOf.past;
  };
  /**
   * A task's offered tools as it is offered them: its deferred built-in families marked when it defers them.
   * `facts`: the step's, so one step never sees two layouts.
   */
  const deferredFor = async (
    invocation: InvocationContext,
    taskId: string,
    tools: readonly ToolDefinition[],
    facts: StepFacts = stepFactsOf(invocation, taskId),
  ) => {
    // `tools.profile: "voice"` offers only `tools.voiceCore`: the rest are neither listed nor searchable.
    const voiceCore = await facts.voiceCore();
    // A core tool is listed even when it would wait behind `tools.search` (an MCP server's in search mode): a
    // spoken turn has no search to find it with.
    if (voiceCore !== undefined) {
      return tools.filter((tool) => voiceCore.has(tool.id)).map((tool) => (tool.deferred === true ? { ...tool, deferred: false } : tool));
    }
    // A spoken form of tools offered here in full is for a voice core only.
    const unspoken = tools.filter((tool) => tool.voiceOnly !== true);
    // `tools.profile: "compact"` keeps only the small everyday core up front, putting every other authorized tool
    // behind `tools.search`.
    if (await facts.compactSet()) {
      const narrowed = await facts.narrowed();
      return deferForCompactProfile(
        unspoken,
        new Set([
          ...((await facts.deviceChat()) ? OWN_BODY_TOOLS : []),
          // The person on a channel reads only what this sends there: found first, a small model often answered nobody.
          ...(invocation.messagingReplyTo === undefined ? [] : [CHANNEL_REPLY_TOOL]),
          // A schedule that sends its result somewhere has this one way to do it.
          ...(invocation.scheduleDelivery === undefined ? [] : ["messaging.send_to"]),
          // An agent given tools of its own has them for this very work.
          ...(narrowed === undefined ? [] : unspoken.filter((tool) => narrowed(tool.id)).map((tool) => tool.id)),
        ]),
      );
    }
    // On any surface — a channel's turn, a worker's, an unattended run's — a list whose tools that are not a server's
    // are past one request's limit defers the families too: only MCP tools give way when a list is fitted.
    return (await defersBuiltins(invocation, taskId, facts)) || pastModelLimit(unspoken) ? deferAttendedFamilies(unspoken) : unspoken;
  };
  /** Whether `tools`' own tools that are not a server's, `tools.search` with them, are more than one request may list. */
  const pastModelLimit = (tools: readonly ToolDefinition[]): boolean =>
    tools.filter((tool) => !tool.id.startsWith("mcp.")).length + 1 > MAX_MODEL_TOOLS;
  /**
   * `tools.search` as this person's turn offers it: its description per workspace and principal, with a line
   * for each deferred built-in family `tools` holds, ahead of the servers'.
   */
  const toolSearchFor = async (invocation: InvocationContext, tools: readonly ToolDefinition[] = []): Promise<ToolDefinition> =>
    toolSearchDefinitionFor([
      ...deferredFamilyLines(tools.filter((tool) => tool.deferred === true)),
      ...((await options.toolSearchLines?.(offerContextOf(invocation))) ?? []),
    ]);
  /**
   * The tools `current`'s step may call. `facts`: the step's reads, when it already holds them; a re-check
   * that guards a race leaves them out, and reads afresh.
   */
  const authorizedTools = async (
    current: ReturnType<typeof parseAgentState>,
    facts: StepFacts = stepFactsOf(current.invocation, current.runId),
  ): Promise<readonly ToolDefinition[]> => {
    const [policy, hidden, listed] = await Promise.all([
      facts.policy(),
      hiddenByRule(current.invocation, current.runId, facts),
      facts.offered(),
    ]);
    const offered = await deferredFor(current.invocation, current.runId, listed, facts);
    const usable = offered
      .filter((tool) => tool.id !== ASK_USER_TOOL_ID || policy.humanQuestionsAllowed)
      .filter((tool) => tool.id !== BROWSER_REQUEST_HANDOFF_TOOL_ID || (handoffAllowed(policy) && options.browserHandoff?.() !== undefined))
      .filter((tool) => tool.id !== AGENTS_WAIT_TOOL_ID || policy.workerWaitsAllowed)
      .filter((tool) => options.access.missingPermissions(current.invocation, tool.requiredPermissions).length === 0)
      .filter((tool) => !hidden(tool.id));
    // A spoken turn never searches: a found tool would cost it another model step.
    const searchable =
      (await facts.voiceCore()) === undefined &&
      options.access.missingPermissions(current.invocation, toolSearchDefinition.requiredPermissions).length === 0 &&
      !hidden(TOOL_SEARCH_ID);
    return searchable
      ? [...usable.filter((tool) => tool.id !== TOOL_SEARCH_ID), await toolSearchFor(current.invocation, usable)]
      : usable.filter((tool) => tool.id !== TOOL_SEARCH_ID);
  };
  const toolDisclosureRefusal = async (
    current: ReturnType<typeof parseAgentState>,
    name: string,
    /** The call's input: a tool called by its exact name without being disclosed runs when it validates. */
    input?: unknown,
  ): Promise<string | undefined> => {
    // Not offered, so never dispatched: a call by a name the model was not given is refused here too.
    const narrowed = await options.toolsForTask?.(current.runId);
    if (narrowed !== undefined && name !== TOOL_SEARCH_ID && !narrowed(name)) return "This agent does not use this tool";
    if (!policyAllowsTool(await executionPolicyOf(current.runId), name)) return "This task cannot use this tool";
    // A spoken chat's tools are its voice core: any other is refused, called by name or not.
    const facts = stepFactsOf(current.invocation, current.runId);
    const voiceCore = await facts.voiceCore();
    if (voiceCore !== undefined && !voiceCore.has(name)) return "A spoken chat can use only its voice tools (tools.voiceCore)";
    if (voiceCore === undefined && options.tools.get(name)?.voiceOnly === true) return "Only a spoken chat uses this tool";
    if ((await deviceWithholding(facts))(name)) return "A device's chat cannot use this tool";
    // A memory tool withheld by the workspace's settings is refused too, not only left unoffered.
    const withheld = memoryToolWithheld(
      await memorySettingsOf(current.invocation.workspaceId),
      name,
      await chatMemoryOf(current.runId, current.invocation.chatMemoryMode),
      await originOf(current.runId),
    );
    if (withheld !== undefined) return withheld;
    if (!current.toolDisclosureRequired) return undefined;
    const offered =
      current.pendingToolAttemptId === undefined
        ? undefined
        : await options.routing?.repository.disclosure(
            { workspaceId: current.invocation.workspaceId, principalId: current.invocation.principalId },
            current.runId,
            current.pendingToolAttemptId,
          );
    const tool = (await authorizedTools(current)).find((entry) => entry.id === name);
    if (tool === undefined) return "Tool is unknown or no longer authorized";
    if (offered?.tools.some((entry) => entry.id === name && entry.revision === toolRevision(options.tools, tool)) === true)
      return undefined;
    // Called by its exact name though not disclosed: a discovery, as a search would be. It runs when its input fits the
    // whole schema; otherwise the refusal carries that schema, so one retry succeeds.
    const checked = input === undefined ? undefined : validateToolInput(options.tools, name, input);
    if (checked?.ok === true) return undefined;
    const wrong = checked === undefined ? "" : ` (${checked.detail.slice(0, 500)})`;
    const schema = JSON.stringify(options.tools.inputJsonSchemaOf(name) ?? {});
    // A schema too long to send whole is never cut mid-JSON: `tools.search` discloses it.
    return schema.length <= DISCLOSURE_SCHEMA_MAX_CHARS
      ? `${name} was not listed on this model attempt and its input does not fit its schema${wrong}; call it again with input matching: ${schema}`
      : `${name} was not listed on this model attempt and its input does not fit its schema${wrong}; call tools.search with query "select:${name}" for its schema, then call it again.`;
  };

  /**
   * The model port a run's calls go through: the lease, cancellation and
   * `models.invoke` are checked again at dispatch, and the binding resolved for
   * the call is the one it must still match. The model node's calls and an
   * admission's epoch flush alike.
   */
  const authorizeModels = (invocation: InvocationContext, config: RunnableConfig | undefined): ModelPort =>
    checkedModels(invocation, () => assertLeaseCurrent(options, config));
  /**
   * `authorizeModels` for a call no turn holds — a fold prepared while the chat is idle — so there is no
   * execution lease to check: every other check runs, and it writes nothing to the thread.
   */
  const authorizeModelsOffTurn = (invocation: InvocationContext): ModelPort => checkedModels(invocation, async () => {});
  const checkedModels = (invocation: InvocationContext, leaseCheck: () => Promise<void>): ModelPort => ({
    async stream(request, streamOptions) {
      const binding = await options.models.resolveBinding?.(request, invocation);
      await leaseCheck();
      streamOptions.signal.throwIfAborted();
      if ((await options.cancellations.get(invocation.runId)) !== undefined)
        throw new TaviError("CANCELLED", "Task was cancelled before model dispatch");
      if (options.access.missingPermissions(invocation, ["models.invoke"]).length > 0)
        throw new TaviError("NOT_AUTHORIZED", "Model invocation permission was revoked before dispatch");
      return options.models.stream(request, {
        ...streamOptions,
        context: invocation,
        ...(binding === undefined ? {} : { expectedBindingHash: binding.bindingHash }),
      });
    },
  });
  /** Whether a target waits out a cooldown or is marked unavailable. */
  const targetWaiting = async (target: ModelTarget): Promise<boolean> =>
    (await options.isModelUnavailable?.(target)) === true || (coolingUntil.get(targetKey(target)) ?? 0) > nowMs();

  /**
   * The open steers of the turn's own person this model call takes: at most what is left
   * of the admission's `STEERS_PER_TURN`, none the turn already holds, each
   * claimed for the admission. A failure to read or claim them takes none —
   * they wait, and are the chat's next turn at worst; it never fails the call.
   */
  const takeSteers = async (
    current: ReturnType<typeof parseAgentState>,
    config: RunnableConfig | undefined,
  ): Promise<readonly ChatSteer[]> => {
    const lease = executionLeaseOf(config);
    const room = STEERS_PER_TURN - current.turnSteers.length;
    if (options.steers === undefined || lease === undefined || room <= 0) return [];
    try {
      const held = new Set([...current.turnSteers, ...current.conversation.map((message) => message.id)]);
      const open = (await options.steers.open(current.runId, current.invocation.principalId))
        .filter((steer) => !held.has(steer.steerId))
        .slice(0, room);
      if (open.length === 0) return [];
      const claimed = new Set(
        await options.steers.claim(
          current.runId,
          lease.admissionId,
          open.map((steer) => steer.steerId),
        ),
      );
      return open.filter((steer) => claimed.has(steer.steerId));
    } catch (error) {
      options.onDiagnostic?.("a chat's steers could not be read; the turn goes on without them", {
        taskId: current.runId,
        reason: errorMessage(error),
      });
      return [];
    }
  };
  return {
    ...scope,
    saver,
    observers,
    admittedFolders,
    toolContextOf,
    compactionFailures,
    coolingUntil,
    targetKey,
    turnBaselines,
    turnBaseline,
    isFailoverCode,
    nowMs,
    hiddenByRule,
    offerContextOf,
    stepFactsOf,
    defersBuiltins,
    deferredFor,
    toolSearchFor,
    authorizedTools,
    toolDisclosureRefusal,
    authorizeModels,
    authorizeModelsOffTurn,
    targetWaiting,
    takeSteers,
  };
}

export type OfferScope = ReturnType<typeof createOfferScope>;

/**
 * What one model step reads of its task, each read once (`stepFactsOf`): the row, its execution policy and
 * origin, the turn's channel and rules, the agent's narrowing, the memory settings, the chat's memory, the
 * prompt layout, the tool deferral and the offered tool list.
 */
export interface StepFacts {
  readonly task: () => Promise<TaskRow>;
  readonly policy: () => Promise<TaskExecutionPolicy>;
  readonly origin: () => Promise<string | null | undefined>;
  readonly channel: () => Promise<string | undefined>;
  readonly rules: () => Promise<readonly ToolRule[]>;
  readonly narrowed: () => Promise<((toolId: string) => boolean) | undefined>;
  readonly memorySettings: () => Promise<EffectiveMemorySettings>;
  readonly chatMemory: () => Promise<ChatMemoryState>;
  readonly layout: () => Promise<PromptLayout | undefined>;
  readonly toolDeferral: () => Promise<boolean | undefined>;
  readonly toolProfile: () => Promise<import("@tavi/contracts").ToolProfile | undefined>;
  /** Whether the step is offered the compact tool set, the rest of its tools behind `tools.search`: under `toolProfile` `compact`. */
  readonly compactSet: () => Promise<boolean>;
  /** Whether that set's tools and facts are also said in fewer words: where `tools.profile` chose it, not only a device's chat. */
  readonly compact: () => Promise<boolean>;
  /** Whether the step is an attended chat's: an attended origin under an attended policy. */
  readonly attended: () => Promise<boolean>;
  /** Whether the task is a named device's own chat (`isDeviceChat`). */
  readonly deviceChat: () => Promise<boolean>;
  /** What the household set for the device whose chat this is (`deviceSpeech`). */
  readonly deviceSpeech: () => Promise<DeviceSpeech | undefined>;
  /** Whether the step works for a named device: in its chat, or in a worker of that chat at any depth. */
  readonly forDevice: () => Promise<boolean>;
  /** Whether the step's reply is read aloud: a named device's chat, unless it was approved as answering another way; any other, held to a voice core. */
  readonly readAloud: () => Promise<boolean>;
  /** Read aloud and held to a voice core: few steps, few words and few facts. */
  readonly spoken: () => Promise<boolean>;
  /** `tools.voiceCore` as a set, for a chat held to it (`toolProfile` `voice`); undefined for any other task. */
  readonly voiceCore: () => Promise<ReadonlySet<string> | undefined>;
  readonly offered: () => Promise<readonly ToolDefinition[]>;
}
