import { useEffect, useRef, useState } from "react";
import type { AgentTreeNode, AgentTreeResult } from "@tavi/contracts";
import { errorMessage } from "@tavi/contracts/util";

import { useSerialRead } from "../../hooks/use-loaded.js";
import { usePoll } from "../../hooks/use-poll.js";
import { useWorkspace } from "../shell/Workspace.js";
import { loadAgentTree, useSettledRevision } from "./WorkerView.js";

/** How often the tree is read when the owner offers no change feed (`center watch`) to follow. */
export const AGENT_TREE_FALLBACK_POLL_MS = 30_000;

/** A task that will do no more. */
export const workerEnded = (status: string): boolean => ["completed", "failed", "stopped", "cancelled"].includes(status);

/** A worker that is at work now: not ended, and not standing still for a person's answer. */
export const workerWorking = (node: AgentTreeNode): boolean => !workerEnded(node.status) && !node.needs?.length;

/** The owner bounds breadth-first; the page groups each parent's subtree. */
export function orderedTree(nodes: readonly AgentTreeNode[]): readonly AgentTreeNode[] {
  const children = new Map<string | undefined, AgentTreeNode[]>();
  const ids = new Set(nodes.map((node) => node.taskId));
  for (const node of nodes) {
    const parent = node.parentTaskId && ids.has(node.parentTaskId) ? node.parentTaskId : undefined;
    const siblings = children.get(parent) ?? [];
    siblings.push(node);
    children.set(parent, siblings);
  }
  const ordered: AgentTreeNode[] = [];
  const seen = new Set<string>();
  const visit = (node: AgentTreeNode) => {
    if (seen.has(node.taskId)) return;
    seen.add(node.taskId);
    ordered.push(node);
    for (const child of children.get(node.taskId) ?? []) visit(child);
  };
  for (const node of children.get(undefined) ?? []) visit(node);
  for (const node of nodes) visit(node); // Preserve malformed/cyclic historical rows once.
  return ordered;
}

/** A turn as the workers are placed by it: its id and when it began, when the page knows. */
export interface TurnSpan {
  readonly id: string;
  readonly startedAt?: string | undefined;
}

/**
 * The chat's workers by the turn that started them, each turn's in tree order
 * (a worker, then the workers under it). A worker the chat started belongs to
 * the last turn that began before it did; the workers under it go where it
 * goes. One older than every turn on the page (its own turn is not loaded)
 * stays under the earliest, so it does not move as turns are added; only when
 * no turn's start is known does a worker go to the last turn. None is ever
 * left out.
 */
export function workersByTurn(
  nodes: readonly AgentTreeNode[],
  taskId: string,
  turns: readonly TurnSpan[],
): ReadonlyMap<string, readonly AgentTreeNode[]> {
  const placed = new Map<string, AgentTreeNode[]>();
  const last = turns.at(-1);
  if (last === undefined) return placed;
  const starts = turns.flatMap((turn) => {
    const at = turn.startedAt === undefined ? Number.NaN : Date.parse(turn.startedAt);
    return Number.isFinite(at) ? [{ id: turn.id, at }] : [];
  });
  const turnOf = (node: AgentTreeNode): string => {
    const created = Date.parse(node.createdAt);
    return (starts.findLast((turn) => turn.at <= created) ?? starts[0])?.id ?? last.id;
  };
  const parents = new Map(nodes.map((node) => [node.taskId, node.parentTaskId]));
  const turnByTop = new Map<string, string>();
  for (const node of orderedTree(nodes)) {
    if (node.taskId === taskId) continue;
    // Its topmost ancestor under the chat: where that one goes, this one goes.
    let top = node.taskId;
    const seen = new Set<string>([top]);
    for (let parent = parents.get(top); parent !== undefined && parent !== taskId && parents.has(parent) && !seen.has(parent); ) {
      top = parent;
      seen.add(top);
      parent = parents.get(top);
    }
    let turn = turnByTop.get(top);
    if (turn === undefined) {
      turn = turnOf(nodes.find((candidate) => candidate.taskId === top) ?? node);
      turnByTop.set(top, turn);
    }
    const list = placed.get(turn) ?? [];
    list.push(node);
    placed.set(turn, list);
  }
  return placed;
}

/**
 * The chat's agent tree, read once when the chat opens and again when
 * `version` moves (the chat started a worker). While a worker of it has not
 * ended it is read again when `watch` moves — the Command Center's change
 * feed, a second's moves gathered into one read, one read in flight at a time
 * — and, with no feed, every `AGENT_TREE_FALLBACK_POLL_MS`. A chat with no
 * workers, or whose workers have all ended, is not read again for the feed's
 * sake. `error` is the last read's failure, with or without a tree held.
 */
export function useAgentTree(
  taskId: string | undefined,
  version: string,
  watch: number | undefined,
): { readonly tree: AgentTreeResult | undefined; readonly error: string | undefined; readonly reload: () => void } {
  const { client, workspaceId } = useWorkspace();
  const [held, setHeld] = useState<{ readonly taskId: string; readonly tree: AgentTreeResult }>();
  const [failed, setFailed] = useState<{ readonly taskId: string; readonly message: string }>();
  const [revision, setRevision] = useState(0);
  const tree = held !== undefined && held.taskId === taskId ? held.tree : undefined;
  const live = tree?.nodes.some((node) => node.taskId !== taskId && !workerEnded(node.status)) === true;
  const settled = useSettledRevision(watch);
  const serial = useSerialRead();
  const latestRead = useRef<() => void>(() => undefined);
  usePoll(
    (alive) => {
      const read = async (): Promise<void> => {
        if (taskId === undefined || !alive() || document.hidden) return;
        // One read at a time, across effects: one asked meanwhile runs once it is answered.
        if (!serial.begin()) return;
        try {
          const result = await loadAgentTree(client, workspaceId, taskId);
          if (alive()) {
            setHeld({ taskId, tree: result });
            setFailed(undefined);
          }
        } catch (failure) {
          if (alive()) setFailed({ taskId, message: errorMessage(failure) });
        } finally {
          serial.end(() => latestRead.current());
        }
      };
      latestRead.current = () => void read();
      void read();
    },
    undefined,
    { immediate: true, visibility: true },
    [client, workspaceId, taskId, revision, version, serial],
  );
  // The feed moved, or the slow poll came round: read again, but only for workers still going.
  const isLive = useRef(live);
  isLive.current = live;
  const settledBefore = useRef(settled);
  useEffect(() => {
    if (settledBefore.current === settled) return;
    settledBefore.current = settled;
    if (isLive.current) latestRead.current();
  }, [settled]);
  usePoll(() => latestRead.current(), AGENT_TREE_FALLBACK_POLL_MS, { enabled: live && watch === undefined });
  return {
    tree,
    error: failed !== undefined && failed.taskId === taskId ? failed.message : undefined,
    reload: () => setRevision((before) => before + 1),
  };
}
