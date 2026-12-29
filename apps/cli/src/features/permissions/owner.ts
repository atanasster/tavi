import {
  TaviError,
  type NamedTools,
  type PermissionsGrantsResult,
  type PermissionsPayload,
  type PermissionsRulesResult,
  type PersistencePort,
  type ToolRule,
} from "@tavi/contracts";
import { errorMessage } from "@tavi/contracts/util";
import { prefixedId } from "@tavi/node-kit";

import type { ChatGrants } from "./chat-grants.js";
import { refusalFrom, refuseKeyed, type IpcAnswer } from "../../shared/ipc-decisions.js";

/**
 * `permissions`: the tool rules in force and the session grants, over
 * IPC and offline alike. A page (the `tavi ui` bridge) may list, revoke, and
 * remove an allow rule — each only narrows what runs unasked — but never add a
 * rule or remove a deny or ask one: its standing rules come from approvals a
 * person made on it, each matching exactly what was shown (a
 * page cannot widen what the owner holds).
 */
export interface PermissionsDependencies {
  readonly repositories: Pick<PersistencePort["repositories"], "toolPolicy" | "tasks">;
  /** Every rule the gate evaluates in a workspace, or in one person's chats there, shipped and flag rules included. */
  readonly rulesInForce: (workspaceId: string, principalId?: string) => Promise<readonly ToolRule[]>;
  readonly now: () => string;
  /**
   * The grants in force, each with when it ends: a grant made before
   * ends existed in a chat that never ends shows — and lapses at — a day after
   * it was made, read on the owner's clock.
   */
  readonly chatGrants: Pick<ChatGrants, "listInForce">;
  /** What connected apps call their tools among `patterns`; absent offline. */
  readonly appTools?: (patterns: readonly string[]) => Promise<NamedTools>;
  /** The person whose chats' rules and grants are reached; absent, everybody's in the workspace. */
  readonly principalId?: string | undefined;
  /** Whoever asks may remove their own rules alone, never one that holds for everybody. */
  readonly removesOwnOnly?: boolean;
  /** The request came through the `tavi ui` bridge. */
  readonly fromBridge: boolean;
  /** How the change is recorded: `cli` offline, `ipc` or `bridge` on an owner. */
  readonly via: ToolRule["createdVia"];
}

export type PermissionsAnswer = IpcAnswer<
  | PermissionsRulesResult
  | PermissionsGrantsResult
  | { readonly rule: ToolRule }
  | { readonly removed: boolean; readonly rule?: ToolRule }
  | { readonly revoked: boolean }
>;

const refuse = (code: string, message: string): PermissionsAnswer => ({ ok: false, error: { code, message } });

/** Whether a pattern can be a connected app's: one has its app's own id before the tool, Tavi's tools at most a group. */
const mayBeAnApps = (pattern: string): boolean => pattern.split(".").length > 2;

/** What the apps among `patterns` call their tools, when there is anybody to ask. */
async function appNames(deps: PermissionsDependencies, patterns: readonly string[]): Promise<{ readonly tools?: NamedTools }> {
  const ofApps = [...new Set(patterns)].filter(mayBeAnApps);
  return deps.appTools === undefined || ofApps.length === 0 ? {} : { tools: await deps.appTools(ofApps) };
}

export async function permissionsCommand(deps: PermissionsDependencies, payload: PermissionsPayload): Promise<PermissionsAnswer> {
  const policy = deps.repositories.toolPolicy;
  switch (payload.action) {
    case "rules": {
      const rules = await deps.rulesInForce(payload.workspaceId, deps.principalId);
      // The rules Tavi ships are about its own tools.
      const patterns = rules.filter(({ source }) => source !== "shipped").map(({ toolPattern }) => toolPattern);
      return { ok: true, result: { rules, ...(await appNames(deps, patterns)) } };
    }
    case "add": {
      if (deps.fromBridge) return refuseKeyed("NOT_AUTHORIZED", "error.permissions.pageCannotAdd");
      // As `serve --allow '*'` is: easy to type without meaning it.
      if (payload.decision === "allow" && payload.toolPattern === "*" && payload.argMatcher === undefined) {
        return refuseKeyed("INVALID_INPUT", "error.permissions.allowEverything");
      }
      try {
        const rule = await policy.putRule({
          ruleId: prefixedId("rule"),
          workspaceId: payload.workspaceId,
          toolPattern: payload.toolPattern,
          ...(payload.argMatcher === undefined ? {} : { argMatcher: payload.argMatcher }),
          decision: payload.decision,
          source: "operator",
          createdBy: payload.createdBy,
          createdVia: deps.via,
          createdAt: deps.now(),
          ...(payload.note === undefined ? {} : { note: payload.note }),
          ...(payload.matchUnparsed === true ? { matchUnparsed: true as const } : {}),
        });
        return { ok: true, result: { rule } };
      } catch (error) {
        return error instanceof TaviError ? refusalFrom(error) : refuse("INVALID_INPUT", errorMessage(error));
      }
    }
    case "remove": {
      // A shipped or flag rule is not stored: it is changed where it lives.
      const known = (await deps.rulesInForce(payload.workspaceId, deps.principalId)).find((rule) => rule.ruleId === payload.ruleId);
      // Another person's rule is not this one's to know of.
      if (known === undefined && deps.principalId !== undefined)
        return refuseKeyed("NOT_FOUND", "error.permissions.noRule", { ruleId: payload.ruleId, workspaceId: payload.workspaceId });
      if (deps.removesOwnOnly === true && known?.principalId === undefined) return refuseKeyed("NOT_AUTHORIZED", "error.people.adminOnly");
      // Removing a deny or ask rule widens what runs unasked, so a page may
      // remove only an allow rule — which narrows it.
      if (deps.fromBridge && known?.decision !== "allow") {
        return refuseKeyed("NOT_AUTHORIZED", "error.permissions.pageRemovesAllowOnly");
      }
      if (known !== undefined && known.source !== "operator") {
        return refuseKeyed(
          "INVALID_INPUT",
          known.source === "shipped" ? "error.permissions.ruleShipped" : "error.permissions.ruleFromFlag",
          { ruleId: payload.ruleId },
        );
      }
      const removed = await policy.deleteRule(payload.workspaceId, payload.ruleId);
      // The rule is named in the answer, as `add` names the one it stored.
      return removed
        ? { ok: true, result: { removed, ...(known === undefined ? {} : { rule: known }) } }
        : refuseKeyed("NOT_FOUND", "error.permissions.noRule", { ruleId: payload.ruleId, workspaceId: payload.workspaceId });
    }
    case "grants": {
      // A grant past its time is not listed: it no longer allows anything.
      const grants = await deps.chatGrants.listInForce(payload.workspaceId, payload.taskId, deps.principalId);
      // Each names its chat as the reader knows it: by its title, when it has one.
      const titles = new Map<string, string | undefined>();
      for (const grant of grants) {
        if (!titles.has(grant.taskId)) titles.set(grant.taskId, (await deps.repositories.tasks.get(grant.taskId))?.title ?? undefined);
      }
      return {
        ok: true,
        result: {
          ...(await appNames(
            deps,
            grants.map(({ toolId }) => toolId),
          )),
          grants: grants.map((grant) => {
            const taskTitle = titles.get(grant.taskId);
            return taskTitle === undefined || taskTitle === "" ? grant : { ...grant, taskTitle };
          }),
        },
      };
    }
    case "revoke": {
      // One decision is revoked whole: a browser decision granted every browser
      // tool, and revoking only `browser.navigate` would leave
      // `browser.create_session` opening any site.
      const grants = await policy.listSessionGrantsForWorkspace(payload.workspaceId, deps.principalId);
      const grant = grants.find((entry) => entry.grantId === payload.grantId);
      if (grant === undefined)
        return refuseKeyed("NOT_FOUND", "error.permissions.noGrant", { grantId: payload.grantId, workspaceId: payload.workspaceId });
      const siblings = (await policy.listSessionGrants(grant.taskId)).filter(
        (entry) => entry.workspaceId === payload.workspaceId && entry.approvalId === grant.approvalId,
      );
      for (const sibling of siblings) await policy.revokeSessionGrant(payload.workspaceId, sibling.grantId);
      return { ok: true, result: { revoked: true } };
    }
  }
}
