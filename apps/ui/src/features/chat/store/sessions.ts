import { translateNow } from "../../../lib/i18n.js";
import { errorWords } from "../../../lib/ipc.js";
import { isOwnChat, listedChat } from "../shared-chat.js";
import { conversationOfRecorded, turnEnded } from "@tavi/client/browser";
import {
  isHousehold,
  SIDEBAR_MARK_LIMIT,
  TASK_LIST_DEFAULT_LIMIT,
  type SidebarChange,
  type SidebarDevice,
  type SidebarPlace,
  TaskListResultSchema,
  type TaskListRow,
  TaskSidebarResultSchema,
} from "@tavi/contracts";

import { said, SaidError, saidOf } from "./said.js";
import { readTaskRecord } from "../tasks-api.js";
import type { StoreContext } from "./context.js";
import { cancelReasonOf, messagesOf, promptsOf, RECORD_READ } from "./record.js";
import { without } from "./runs.js";
import type { CanvasState, CanvasStore } from "./types.js";

type Directory = NonNullable<CanvasState["directory"]>;

const taskKey = (row: TaskListRow): string => row.taskId;

/** The list as it was last read, with nothing said of a read that failed. */
function held(previous: Directory | undefined): Directory {
  const { error: _error, ...kept } = previous ?? { rows: [], needs: [], needsTruncated: false, loading: false };
  return kept;
}

/** A row as it is once its place is marked. */
export function markedRow(row: TaskListRow, { pinned, archived, read }: SidebarChange): TaskListRow {
  const flags = {
    pinned: pinned ?? (archived === true ? false : row.pinned === true),
    archived: archived ?? (pinned === true ? false : row.archived === true),
    unread: read === undefined ? row.unread === true : !read,
  };
  const { pinned: _pinned, archived: _archived, unread: _unread, ...rest } = row;
  return {
    ...rest,
    ...(flags.pinned ? { pinned: true as const } : {}),
    ...(flags.archived ? { archived: true as const } : {}),
    ...(flags.unread ? { unread: true as const } : {}),
  };
}

/** A device's row as it is once it is marked. */
function markedDevice(device: SidebarDevice, { pinned, archived }: SidebarChange): SidebarDevice {
  const flags = {
    pinned: pinned ?? (archived === true ? false : device.pinned === true),
    archived: archived ?? (pinned === true ? false : device.archived === true),
  };
  const { pinned: _pinned, archived: _archived, ...rest } = device;
  return { ...rest, ...(flags.pinned ? { pinned: true as const } : {}), ...(flags.archived ? { archived: true as const } : {}) };
}

export const isAmong = (places: readonly SidebarPlace[], place: SidebarPlace | undefined): boolean =>
  places.some((one) => one.kind === place?.kind && one.id === place.id);

/** The chat list, and opening a chat. */
export function installSessions(ctx: StoreContext): void {
  const { client, options, conversations, workers, reopening } = ctx;
  let listGeneration = 0;
  /** The shown chat's listed `updatedAt` when the page first saw it settled: a later one is a turn the page missed. */
  const settledSince = new Map<string, string>();
  /** A row as this page goes by it: who is in a chat only while somebody is signed in (`CanvasOptions.signedIn`). */
  const seen = (row: TaskListRow): TaskListRow => (options.signedIn === true ? row : without(without(row, "members"), "waitsFor"));
  /**
   * The chats on the page that `rows` leaves out, as the owner lists them now; as the page knew them, when it cannot say.
   * `gone`: the ones the owner lists no more, being deleted, or somebody else's that the reader is not in any more.
   */
  const readOpen = async (
    rows: readonly TaskListRow[],
  ): Promise<{ readonly open: readonly TaskListRow[]; readonly gone: readonly { readonly taskId: string; readonly deleted?: true }[] }> => {
    const listed = new Set(rows.map(taskKey));
    const taskIds = [...new Set(ctx.state.runs.flatMap((run) => ctx.chatOf(run) ?? []))]
      .filter((id) => !listed.has(id))
      .slice(-TASK_LIST_DEFAULT_LIMIT);
    if (taskIds.length === 0) return { open: [], gone: [] };
    const known = taskIds.flatMap((id) => listedChat(ctx.state, id) ?? []);
    const answer = await client
      .request("tasks", {
        action: "list",
        workspaceId: options.workspaceId,
        includeDelegated: true,
        taskIds,
      })
      .catch(() => undefined);
    const read = answer?.ok === true ? TaskListResultSchema.safeParse(answer.result) : undefined;
    if (read?.success !== true) return { open: known, gone: [] };
    const open = read.data.rows.map(seen);
    return {
      open,
      gone: known
        .filter((row) => !open.some((one) => one.taskId === row.taskId))
        .map((row) => ({ taskId: row.taskId, ...(isOwnChat(row, options.principal) ? { deleted: true as const } : {}) })),
    };
  };
  const loadSessions: CanvasStore["loadSessions"] = async () => {
    const observedNeeds = Object.fromEntries(
      ctx.state.runs.flatMap((run) => (run.run.taskId && run.needsRevision ? [[run.run.taskId, run.needsRevision]] : [])),
    );
    const generation = ++listGeneration;
    const previous = ctx.state.directory;
    ctx.publish({ ...ctx.state, directory: { ...held(previous), loading: true } });
    try {
      const answer = await client.request("tasks", { action: "sidebar", workspaceId: options.workspaceId });
      if (ctx.disposed || generation !== listGeneration) return;
      if (!answer.ok)
        throw new SaidError(
          said("chat.files.restartHint", {
            message: answer.error === undefined ? said("chat.store.listRefused") : errorWords(answer.error),
          }),
        );
      const read = TaskSidebarResultSchema.safeParse(answer.result);
      if (!read.success) throw new SaidError(said("chat.store.listUnsupported"));
      const { action: _action, rows: listed, ...sidebar } = read.data;
      const rows = listed.map(seen);
      const { open, gone } = await readOpen(rows);
      if (ctx.disposed || generation !== listGeneration) return;
      const waiting = new Set(sidebar.needs);
      ctx.publish({
        ...ctx.state,
        directory: {
          observedNeeds,
          rows,
          needs: rows.filter((row) => waiting.has(row.taskId)),
          open,
          sidebar,
          needsTruncated: sidebar.needsTotal > sidebar.needs.length,
          loading: false,
        },
      });
      for (const { taskId, ...how } of gone) {
        // Left meanwhile by the reader's own hand: it is off the page already.
        if (!ctx.state.runs.some((run) => ctx.chatOf(run) === taskId)) continue;
        // Said first, while it is still the one on screen.
        ctx.publish({ ...ctx.state, takenOut: { taskId, ...how } });
        ctx.forget(taskId);
      }
      // The chat shown here waits on its person — a channel's turn raised a round — or took a turn this page did not
      // start (Home reading a worker's answer), while the page holds it settled: taken up again, so it shows live.
      // One of the reader's that the owner keeps in line after it says nothing of where the chat stands.
      const shown = ctx.state.runs.findLast((run) => run.steering !== "held");
      const shownRow = shown === undefined ? undefined : [...rows, ...open].find((row) => row.taskId === ctx.chatOf(shown));
      const settledHere = shown !== undefined && turnEnded(shown.run.status);
      // A turn can also start and end between two polls: the list then shows the settled chat only updated since.
      const since = shownRow === undefined ? undefined : settledSince.get(shownRow.taskId);
      if (shownRow !== undefined) {
        if (settledHere) {
          if (since === undefined) settledSince.set(shownRow.taskId, shownRow.updatedAt);
        } else settledSince.delete(shownRow.taskId);
      }
      const changedSince = settledHere && since !== undefined && shownRow !== undefined && since !== shownRow.updatedAt;
      if (
        shownRow !== undefined &&
        (shownRow.status === "input-required" ||
          (settledHere && (shownRow.status === "working" || shownRow.status === "submitted")) ||
          changedSince)
      ) {
        if (changedSince) settledSince.set(shownRow.taskId, shownRow.updatedAt);
        // Nothing new but what the history tells (a device's quick answers): the last turn is not read again.
        const only = changedSince && turnEnded(shown.run.status) && (await ctx.takeSaved(shownRow.taskId));
        if (!only) ctx.catchUp(shownRow.taskId, { at: shownRow.updatedAt });
      }
      // The workers' needs of each root read, again while the list says its workers wait or the page still shows one.
      for (const [root, held] of Object.entries(ctx.state.workers ?? {})) {
        const waits =
          rows
            .find((row) => row.taskId === root)
            ?.descendantNeeds?.some((need) => need === "question" || need === "handoff" || need === "approval") === true;
        if (waits || held.questions.length > 0 || held.handoffs.length > 0 || (held.approvals?.length ?? 0) > 0)
          void ctx.loadWorkerNeeds(root);
      }
    } catch (error) {
      if (!ctx.disposed && generation === listGeneration)
        ctx.publish({ ...ctx.state, directory: { ...held(previous), loading: false, error: saidOf(error) } });
    }
  };
  const openTask: CanvasStore["openTask"] = async (taskId) => {
    const existing = ctx.state.runs.filter((run) => run.run.taskId === taskId);
    const last = existing.at(-1);
    if (last !== undefined) {
      ctx.fresh = false;
      ctx.homeDraft = false;
      ctx.settled = turnEnded(last.run.status) ? taskId : undefined;
      ctx.publish({ ...ctx.state, runs: [...ctx.state.runs.filter((run) => run.run.taskId !== taskId), ...existing] });
      if (turnEnded(last.run.status) && !reopening.has(taskId)) {
        reopening.add(taskId);
        // A quick answer has no place on the stream: taken up from the turn before it.
        const place = existing.findLast((run) => run.quick !== true) ?? last;
        ctx.restore({ taskId, conversationId: conversations.get(taskId) ?? "" }, [], place);
      }
      return;
    }
    const answer = await readTaskRecord(client, options.workspaceId, taskId, {
      ...RECORD_READ,
      refused: translateNow("chat.store.openFailed"),
    });
    if (ctx.disposed) return;
    if (!answer.ok && answer.code !== "NOT_FOUND") throw new Error(answer.message);
    if (ctx.state.runs.some((run) => run.run.taskId === taskId)) return;
    if (!answer.ok) throw new Error(answer.message);
    const record = answer.value;
    // A Home's conversation is the person's, not its first message's key.
    const conversationId = conversationOfRecorded(record);
    ctx.fresh = false;
    ctx.homeDraft = false;
    ctx.settled = undefined;
    // The household's, which an admin may read, is not the page's own.
    if (record.task?.chatKind === "home" && !isHousehold(record.task.principalId) && ctx.state.home !== taskId)
      ctx.publish({ ...ctx.state, home: taskId });
    if (record.task?.chatKind === "worker") workers.add(taskId);
    const cancelled = cancelReasonOf(record);
    ctx.restore(
      {
        taskId,
        conversationId: conversationId ?? "",
        ...(cancelled === undefined ? {} : { cancelled }),
        messages: messagesOf(record),
      },
      promptsOf(record),
    );
    if (!conversationId) conversations.delete(taskId);
    // Whose it is and who is in it, for one the chat list leaves out.
    if (ctx.state.directory !== undefined && listedChat(ctx.state, taskId) === undefined) void loadSessions();
  };
  const forget: CanvasStore["forget"] = (taskId) => {
    const gone = ctx.state.runs.filter((run) => ctx.chatOf(run) === taskId);
    for (const run of gone) {
      ctx.unfollow(run.id);
      ctx.attachmentsOf.delete(run.id);
    }
    ctx.queuedPrompts.delete(taskId);
    conversations.delete(taskId);
    settledSince.delete(taskId);
    if (ctx.settled === taskId) ctx.settled = undefined;
    // A side chat not yet begun has no chat to come from any more.
    if (ctx.sideParent === taskId) ctx.sideParent = undefined;
    if (ctx.sideNotice?.taskId === taskId) ctx.sideNotice = undefined;
    try {
      if (options.memory?.load()?.taskId === taskId) options.memory.clear();
    } catch {
      // Storage refused: nothing was kept.
    }
    const stays = (row: TaskListRow): boolean => row.taskId !== taskId;
    const { directory } = ctx.state;
    ctx.publish({
      ...ctx.state,
      runs: ctx.state.runs.filter((run) => !gone.includes(run)),
      ...(directory === undefined
        ? {}
        : {
            directory: {
              ...directory,
              rows: directory.rows.filter(stays),
              needs: directory.needs.filter(stays),
              open: directory.open?.filter(stays) ?? [],
            },
          }),
    });
  };
  /** A read on its way was asked before what the reader has just changed: what it answers is not shown over that. */
  const dropRead = (): void => {
    listGeneration += 1;
  };
  /** The marks on their way. Each waits for the one before it: undoing one would else overtake it. */
  let marking: Promise<unknown> = Promise.resolve();
  const sendMarks = async (places: readonly SidebarPlace[], change: SidebarChange): Promise<number> => {
    for (let at = 0; at < places.length; at += SIDEBAR_MARK_LIMIT) {
      const some = places.slice(at, at + SIDEBAR_MARK_LIMIT);
      const answer = await client
        .request("ui-preferences", { action: "mark", workspaceId: options.workspaceId, places: some, change })
        .catch(() => undefined);
      if (answer?.ok !== true) return at;
    }
    return places.length;
  };
  const mark: CanvasStore["mark"] = async (places, change) => {
    if (places.length === 0) return 0;
    const shown = ctx.state.directory;
    // Shown at once; the list read after it is what holds, whether it was let or not.
    if (shown !== undefined) {
      dropRead();
      const markedIn = (list: readonly TaskListRow[]) => list.map((row) => (isAmong(places, row.place) ? markedRow(row, change) : row));
      const { sidebar } = shown;
      ctx.publish({
        ...ctx.state,
        directory: {
          ...shown,
          loading: false,
          rows: markedIn(shown.rows),
          needs: markedIn(shown.needs),
          open: markedIn(shown.open ?? []),
          ...(sidebar === undefined
            ? {}
            : {
                sidebar: {
                  ...sidebar,
                  devices: sidebar.devices.map((device) =>
                    isAmong(places, { kind: "device", id: device.id }) ? markedDevice(device, change) : device,
                  ),
                },
              }),
        },
      });
    }
    const sent = marking.then(() => sendMarks(places, change));
    marking = sent;
    const saved = await sent;
    // One set meanwhile is not on the owner's list yet: the list is read once that one is.
    if (!ctx.disposed && marking === sent) await loadSessions();
    return saved;
  };
  const arrange: CanvasStore["arrange"] = async (layout) => {
    const shown = ctx.state.directory;
    if (shown?.sidebar !== undefined) {
      dropRead();
      ctx.publish({ ...ctx.state, directory: { ...shown, loading: false, sidebar: { ...shown.sidebar, layout } } });
    }
    const answer = await client
      .request("ui-preferences", { action: "layout", workspaceId: options.workspaceId, layout })
      .catch(() => undefined);
    if (!ctx.disposed) await loadSessions();
    return answer?.ok === true;
  };
  Object.assign(ctx, { mark, arrange, loadSessions, openTask, forget } satisfies Partial<StoreContext>);
}
