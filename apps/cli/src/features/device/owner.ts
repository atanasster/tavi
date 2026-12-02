import type {
  DeviceInterruptResult,
  DevicePayload,
  DeviceUtteranceResult,
  TranscriptPage,
  TranscriptRepositoryPort,
} from "@tavi/contracts";
import type { Locale } from "@tavi/contracts/i18n";

import { bargeInRefusal } from "./barge-in.js";
import { answerFastIntent, matchFastIntent, recordFastIntentTurn } from "./intents.js";

/**
 * A spoken device's `device` command, on the owner: an utterance is a fast
 * intent, answered at once (`intents.ts`), or a turn in the person's Home,
 * spoken back as it streams (`speech-stream.ts`). The device acts as the
 * workspace's owner, in Home only.
 */

/** What a turn's admission answers, as the `run` handler does: its result, or a refusal. */
export type DeviceTurnAnswer =
  | {
      readonly ok: true;
      readonly result: { readonly taskId: string; readonly subscriptionId?: string; readonly created: boolean; readonly replay: boolean };
    }
  | { readonly ok: false; readonly error: { readonly code: string; readonly message: string } };

export interface DeviceCommandDependencies {
  readonly workspaceId: string;
  /** The workspace's owner: who the device speaks for. Undefined when the workspace has none. */
  readonly principalId: string | undefined;
  readonly localeOf: (workspaceId: string) => Promise<Locale>;
  readonly zoneOf: (workspaceId: string) => Promise<string>;
  readonly now: () => Date;
  readonly homeOf: (workspaceId: string, principalId: string) => Promise<string | undefined>;
  readonly transcripts: Pick<TranscriptRepositoryPort, "append"> & {
    readonly page: (taskId: string, options: { readonly limit: number }) => TranscriptPage | Promise<TranscriptPage>;
  };
  /** Admits `prompt` as a turn in Home, its subscription spoken in `locale`. */
  readonly startTurn: (input: {
    readonly prompt: string;
    readonly workspaceId: string;
    readonly principalId: string;
    readonly operationKey: string;
    readonly locale: Locale;
  }) => Promise<DeviceTurnAnswer>;
  /**
   * A retried utterance's turn, which Home already holds under `operationKey`:
   * followed from here on while it is queued or running, with no subscription
   * once it is over. Undefined when Home holds no such turn.
   */
  readonly followTurn: (input: {
    readonly home: string;
    readonly operationKey: string;
    readonly locale: Locale;
  }) => Promise<DeviceTurnAnswer | undefined>;
  /**
   * Stops Home's running turn as a barge-in (`bargeInStop`): a side-effecting
   * tool already running finishes. False when none is running.
   */
  readonly stopTurn: (home: string) => Promise<boolean>;
}

export type DeviceAnswer =
  | { readonly ok: true; readonly result: DeviceUtteranceResult | DeviceInterruptResult }
  | { readonly ok: false; readonly error: { readonly code: string; readonly message: string } };

/** The operation key, and an intent turn's admission id, of an utterance: one per utterance, whatever the retries. */
export const deviceOperationKey = (utteranceId: string): string => `device:${utteranceId}`;

export async function deviceCommand(deps: DeviceCommandDependencies, input: DevicePayload): Promise<DeviceAnswer> {
  const { workspaceId, principalId } = deps;
  if (principalId === undefined) {
    return { ok: false, error: { code: "NOT_CONFIGURED", message: "the workspace has no owner for the device to speak for" } };
  }
  const locale = await deps.localeOf(workspaceId);
  if (input.action === "interrupt") {
    const reason = bargeInRefusal(input, locale);
    if (reason !== undefined) return { ok: true, result: { interrupted: false, reason } };
    const home = await deps.homeOf(workspaceId, principalId);
    const stopped = home !== undefined && (await deps.stopTurn(home));
    return { ok: true, result: stopped ? { interrupted: true } : { interrupted: false, reason: "idle" } };
  }
  const operationKey = deviceOperationKey(input.utteranceId);
  const intent = matchFastIntent(input.text, locale);
  if (intent === undefined) {
    let answer = await deps.startTurn({ prompt: input.text, workspaceId, principalId, operationKey, locale });
    // A retry after a dropped connection: Home refuses the key again, and the turn it already holds is followed.
    if (!answer.ok && answer.error.code === "CONFLICT") {
      const home = await deps.homeOf(workspaceId, principalId);
      answer = (home === undefined ? undefined : await deps.followTurn({ home, operationKey, locale })) ?? answer;
    }
    if (!answer.ok) return answer;
    const { taskId, subscriptionId, created, replay } = answer.result;
    return { ok: true, result: { kind: "turn", taskId, ...(subscriptionId === undefined ? {} : { subscriptionId }), created, replay } };
  }
  const home = await deps.homeOf(workspaceId, principalId);
  // "Stop" ends the turn the device is saying, on the owner: the sidecar flushes its speech and stops any motion.
  if (intent.kind === "stop" && home !== undefined) await deps.stopTurn(home);
  const now = deps.now();
  const answer = answerFastIntent(intent, {
    locale,
    now,
    timeZone: await deps.zoneOf(workspaceId),
    ...(intent.kind === "repeat" && home !== undefined ? definedReply(await lastReply(deps, home)) : {}),
  });
  // Saved in Home's history when there is a Home; before the first turn there is none to save it in.
  if (home !== undefined) {
    await recordFastIntentTurn(deps.transcripts, {
      taskId: home,
      admissionId: operationKey,
      prompt: input.text,
      answer,
      createdAt: now.toISOString(),
    });
  }
  return { ok: true, result: { kind: "intent", intent: intent.kind, text: answer.text, effects: answer.effects } };
}

const definedReply = (reply: string | undefined): { lastReply?: string } => (reply === undefined ? {} : { lastReply: reply });

/** What Home said last: the newest saved turn's final text, a model's or an intent's. */
async function lastReply(deps: DeviceCommandDependencies, home: string): Promise<string | undefined> {
  const page = await deps.transcripts.page(home, { limit: 1 });
  const text = page.entries.at(-1)?.turn.outcome.finalText;
  return text === undefined || text.trim() === "" ? undefined : text;
}
