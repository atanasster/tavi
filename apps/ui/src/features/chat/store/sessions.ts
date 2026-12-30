import { translateNow } from "../../../lib/i18n.js";
import { errorWords } from "../../../lib/ipc.js";
import { isOwnChat, listedChat } from "../shared-chat.js";
import { conversationOfRecorded, turnEnded } from "@tavi/client/browser";
import {
  isHousehold,
  TASK_LIST_DEFAULT_LIMIT,
  TASK_NEEDS,
  type SidebarChange,
  type TaskListFilters,
  TaskListResultSchema,
  type TaskListRow,
} from "@tavi/contracts";

import { refusedAs, said, SaidError, saidOf } from "./said.js";
import { mergeBy } from "../../../lib/paging.js";
import { readTaskRecord } from "../tasks-api.js";
import type { StoreContext } from "./context.js";
import { cancelReasonOf, messagesOf, promptsOf, RECORD_READ } from "./record.js";
import { without } from "./runs.js";
import type { CanvasStore } from "./types.js";

const taskKey = (row: TaskListRow): string => row.taskId;

/** A row as it is once its place is marked. */
function markedRow(row: TaskListRow, { pinned, archived, read }: SidebarChange): TaskListRow {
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

/** The chat list, and opening a chat. */
export function installSessions(ctx: StoreContext): void {
  const { client, options, conversations, workers, reopening } = ctx;
  let listGeneration = 0;
  let loadedPages = 1;
  let activeSessionFilters: TaskListFilters = { archived: "no" };
  let listedRows: readonly TaskListRow[] = [];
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
  /** Whether the whole list, with nothing in it, leaves out chats that are archived. */
  const hasArchived = async ({ archived, ...narrowed }: TaskListFilters): Promise<boolean> => {
    if (archived !== "no" || Object.keys(narrowed).length > 0) return false;
    const answer = await client
      .request("tasks", { action: "list", workspaceId: options.workspaceId, archived: "only", limit: 1 })
      .catch(() => undefined);
    const read = answer?.ok === true ? TaskListResultSchema.safeParse(answer.result) : undefined;
    return read?.success === true && read.data.rows.length > 0;
  };
  const loadSessions: CanvasStore["loadSessions"] = async (filters, more = false, refresh = false) => {
    if (filters !== undefined) activeSessionFilters = filters;
    const query = activeSessionFilters;
    const observedNeeds = Object.fromEntries(
      ctx.state.runs.flatMap((run) => (run.run.taskId && run.needsRevision ? [[run.run.taskId, run.needsRevision]] : [])),
    );
    const generation = ++listGeneration;
    const previous = ctx.state.directory;
    const pages = refresh ? loadedPages : 1;
    const cursor = more ? previous?.nextCursor : undefined;
    ctx.publish({
      ...ctx.state,
      directory: {
        ...previous,
        rows: previous?.rows ?? [],
        needs: previous?.needs ?? [],
        open: previous?.open ?? [],
        needsTruncated: previous?.needsTruncated ?? false,
        loading: true,
      },
    });
    try {
      const [page, inbox, homeAnswer] = await Promise.all([
        client.request("tasks", { ...query, action: "list", workspaceId: options.workspaceId, ...(cursor ? { cursor } : {}) }),
        client.request("tasks", { action: "list", workspaceId: options.workspaceId, needs: [...TASK_NEEDS] }),
        // The reader's Home, read apart: pinned in the sidebar
        // whatever the search, and however many newer chats push it off the page.
        // An owner that cannot answer costs only the pin.
        client
          .request("tasks", {
            action: "list",
            workspaceId: options.workspaceId,
            chatKinds: ["home"],
            principalId: options.principal,
            limit: 1,
          })
          .catch(() => undefined),
      ]);
      if (ctx.disposed || generation !== listGeneration) return;
      if (!page.ok || !inbox.ok) {
        const refused = page.error ?? inbox.error;
        throw new SaidError(
          said("chat.files.restartHint", { message: refused === undefined ? said("chat.store.listRefused") : errorWords(refused) }),
        );
      }
      const list = TaskListResultSchema.safeParse(page.result);
      const needs = TaskListResultSchema.safeParse(inbox.result);
      if (!list.success || !needs.success) throw new SaidError(said("chat.store.listUnsupported"));
      const inWorkspace = (row: TaskListRow) => row.workspaceId === options.workspaceId;
      // A worker is no chat: its need is its root's, which counts it (`descendantNeeds`)
      // and shows it in the root's transcript, so its own inbox row is never listed.
      const needsRows = needs.data.rows
        .filter((row) => inWorkspace(row) && row.rootTaskId === undefined && row.chatKind !== "worker")
        .map(seen);
      const pageRows = list.data.rows.filter(inWorkspace).map(seen);
      let nextCursor = list.data.nextCursor;
      for (let pageIndex = 1; pageIndex < pages && nextCursor; pageIndex++) {
        const answer = await client.request("tasks", { ...query, action: "list", workspaceId: options.workspaceId, cursor: nextCursor });
        if (ctx.disposed || generation !== listGeneration) return;
        if (!answer.ok) {
          const why = refusedAs(answer, said("chat.store.listRefused"));
          throw typeof why === "string" ? new Error(why) : new SaidError(why);
        }
        const next = TaskListResultSchema.parse(answer.result);
        pageRows.push(...next.rows.filter(inWorkspace).map(seen));
        nextCursor = next.nextCursor;
      }
      loadedPages = more ? loadedPages + 1 : pages;
      const homeList = homeAnswer?.ok === true ? TaskListResultSchema.safeParse(homeAnswer.result) : undefined;
      const homeRows =
        homeList?.success === true
          ? homeList.data.rows.filter((row) => inWorkspace(row) && row.chatKind === "home" && !isHousehold(row.principalId)).map(seen)
          : [];
      listedRows = mergeBy([homeRows, more ? listedRows : [], pageRows], taskKey);
      const inboxRows = new Map(needsRows.map((row) => [row.taskId, row]));
      const rows = mergeBy(
        [
          listedRows.map((row) => ({ ...row, needs: inboxRows.get(row.taskId)?.needs ?? (needs.data.truncated ? row.needs : []) })),
          needsRows,
        ],
        taskKey,
      );
      const allArchived = rows.length === 0 && (await hasArchived(query));
      const { open, gone } = await readOpen(rows);
      if (ctx.disposed || generation !== listGeneration) return;
      ctx.publish({
        ...ctx.state,
        directory: {
          observedNeeds,
          rows,
          needs: needsRows,
          open,
          needsTruncated: needs.data.truncated,
          loading: false,
          ...(allArchived ? { allArchived } : {}),
          ...(nextCursor ? { nextCursor } : {}),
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
        ctx.publish({
          ...ctx.state,
          directory: {
            ...previous,
            rows: previous?.rows ?? [],
            needs: previous?.needs ?? [],
            open: previous?.open ?? [],
            needsTruncated: previous?.needsTruncated ?? false,
            loading: false,
            error: saidOf(error),
          },
        });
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
    if (ctx.state.directory !== undefined && listedChat(ctx.state, taskId) === undefined) void loadSessions(undefined, false, true);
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
    listedRows = listedRows.filter(stays);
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
  const mark: CanvasStore["mark"] = async (rows, change) => {
    const places = rows.flatMap(({ place }) => (place === undefined ? [] : [place]));
    if (places.length === 0) return true;
    const isMarked = ({ place }: TaskListRow): boolean => places.some((one) => one.kind === place?.kind && one.id === place.id);
    const shown = ctx.state.directory;
    // Shown at once; the list read after it is what holds, whether it was let or not.
    if (shown !== undefined) {
      const markedIn = (list: readonly TaskListRow[]) => list.map((row) => (isMarked(row) ? markedRow(row, change) : row));
      ctx.publish({ ...ctx.state, directory: { ...shown, rows: markedIn(shown.rows), needs: markedIn(shown.needs) } });
    }
    const answer = await client
      .request("ui-preferences", { action: "mark", workspaceId: options.workspaceId, places, change })
      .catch(() => undefined);
    if (!ctx.disposed && (answer?.ok !== true || change.archived !== undefined)) await loadSessions(undefined, false, true);
    return answer?.ok === true;
  };
  Object.assign(ctx, { mark, loadSessions, openTask, forget } satisfies Partial<StoreContext>);
}
