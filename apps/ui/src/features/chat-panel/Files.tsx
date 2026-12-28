import { useEffect, useMemo, useRef, useState } from "react";
import type { ArtifactListRow } from "@tavi/contracts";

import { fileKind, fileTitle, HeldFilePicture, ReviewBadge, showsImage } from "../chat/held-file.js";
import { spoken } from "../chat/store/said.js";
import type { CanvasStore } from "../chat/store/types.js";
import { ARTIFACTS_UNREADABLE, loadArtifacts } from "../chat/tasks-api.js";
import { loadAgentTree, workerLabel } from "../workers/WorkerView.js";
import { formatBytes } from "../../lib/format.js";
import { useT } from "../../lib/i18n.js";
import { errorMessage } from "@tavi/contracts/util";
import { refusal } from "../../lib/ipc.js";
import { mergeBy } from "../../lib/paging.js";
import { Button } from "../../ui/Button.js";
import { Failure, Pending } from "../../ui/Parts.js";
import type { Session } from "../shell/shell.js";
import { useWorkspace } from "../shell/Workspace.js";
import { ChatFolder } from "./Folder.js";

/** How many of the chat's agents have their files listed with the chat's own: the newest ones. */
export const WORKER_FILES_MAX = 12;

/** A file with the agent that saved it, when the chat itself did not. */
interface FileRow {
  readonly row: ArtifactListRow;
  readonly worker?: string | undefined;
}

/**
 * The chat's files, in the panel: what its tools and its agents saved —
 * screenshots, downloads, outputs — and the folder it works in. A saved file
 * opens to its facts in place; one still waiting for review is kept or
 * rejected here, whether or not the turn that made it still waits on it. A
 * file the turn waits on is decided through the chat's own review round, so
 * deciding the last one lets the turn go on; any other is decided by itself.
 */
export function Files({
  session,
  folder,
  canBrowse,
  version,
  shown,
  connected,
  principal,
  onReview,
  onWaiting,
}: {
  readonly session: Session | undefined;
  /** Whether the owner offers chat folders. */
  readonly folder: boolean;
  /** Whether the reader may attach folders here (`browse`, on a chat of their own). */
  readonly canBrowse: boolean;
  /** What changes when a turn of the chat ends: the files are read again. */
  readonly version: string;
  /** A file to show opened that the list may not hold: an epoch's archive. */
  readonly shown?: ArtifactListRow | undefined;
  readonly connected: boolean;
  /** Who decides a file here. */
  readonly principal: string;
  readonly onReview: CanvasStore["reviewArtifacts"];
  /** How many files wait for review, once read: the tab's badge. */
  readonly onWaiting?: ((count: number) => void) | undefined;
}) {
  const t = useT();
  const { client, workspaceId } = useWorkspace();
  const taskId = session?.taskId;
  const [rows, setRows] = useState<readonly FileRow[]>([]);
  const [cursor, setCursor] = useState<string>();
  const [error, setError] = useState<string>();
  const [loading, setLoading] = useState(false);
  // The page asked for past the first, for the chat as it then was: when the chat moves on, the list starts over.
  const [later, setLater] = useState<{ readonly cursor: string; readonly version: string }>();
  const page = later !== undefined && later.version === version ? later.cursor : undefined;
  // What was decided here, by file: a list read that was already on its way says nothing newer.
  const [decided, setDecided] = useState<ReadonlyMap<string, ArtifactListRow["reviewState"]>>(new Map());
  const list = useRef<HTMLUListElement>(null);
  const [revision, setRevision] = useState(0);
  const [open, setOpen] = useState<string | undefined>(shown?.artifactId);
  const [busy, setBusy] = useState<string>();
  const [refused, setRefused] = useState<string>();
  useEffect(() => {
    if (shown !== undefined) setOpen(shown.artifactId);
  }, [shown]);
  useEffect(() => {
    let current = true;
    if (!taskId) return;
    setLoading(true);
    setError(undefined);
    const workerFiles = async (): Promise<readonly FileRow[]> => {
      const tree = await loadAgentTree(client, workspaceId, taskId, false).catch(() => undefined);
      const workers = (tree?.nodes ?? []).filter((node) => node.taskId !== taskId).slice(-WORKER_FILES_MAX);
      const lists = await Promise.all(
        workers.map(async (node) => {
          const answer = await loadArtifacts(client, workspaceId, node.taskId, undefined, { timeoutMs: null });
          if (!answer.ok) return [];
          return answer.value.rows
            .filter((row) => row.workspaceId === workspaceId && row.runId === node.taskId)
            .map((row) => ({ row, worker: workerLabel(node) }));
        }),
      );
      return lists.flat();
    };
    void (async () => {
      const answer = await loadArtifacts(client, workspaceId, taskId, page || undefined, {
        timeoutMs: null,
        refused: t("chat.files.unavailable"),
      });
      // The first page brings the chat's agents' files with it; an owner that cannot list them shows the chat's own.
      const workers = page ? [] : await workerFiles();
      if (!current) return;
      setLoading(false);
      // An unreadable answer already says to restart; a refusal gets the hint once.
      if (!answer.ok) {
        setError(answer.code === ARTIFACTS_UNREADABLE ? answer.message : t("chat.files.restartHint", { message: answer.message }));
        return;
      }
      const own = answer.value.rows.filter((row) => row.workspaceId === workspaceId && row.runId === taskId).map((row) => ({ row }));
      setRows((before) => mergeBy([page ? before : [], own, workers], (file) => file.row.artifactId));
      setCursor(answer.value.nextCursor);
    })();
    return () => {
      current = false;
    };
  }, [client, workspaceId, taskId, page, revision, version]);

  // A file one of the chat's turns waits on: its state is the review round's, as the turn's own card shows it.
  const rounds = useMemo(() => {
    const byFile = new Map<
      string,
      { readonly runId: string; readonly state?: ArtifactListRow["reviewState"]; readonly busy: boolean; readonly ready: boolean }
    >();
    for (const run of session?.runs ?? []) {
      const requests = run.run.review?.requests ?? [];
      // The round takes a decision only once it has read its files, and not while it says why it could not.
      const ready = !run.reviewError && requests.every((request) => run.artifacts?.some((row) => row.artifactId === request.artifactId));
      for (const request of requests) {
        const state = run.artifacts?.find((row) => row.artifactId === request.artifactId)?.reviewState;
        byFile.set(request.artifactId, { runId: run.id, ...(state === undefined ? {} : { state }), busy: run.reviewBusy === true, ready });
      }
    }
    return byFile;
  }, [session?.runs]);
  // A round that began says `""`: only one that failed has words.
  const roundError = session?.runs.findLast((run) => run.reviewError)?.reviewError;
  const files = useMemo(() => {
    const all = shown === undefined || rows.some((file) => file.row.artifactId === shown.artifactId) ? rows : [{ row: shown }, ...rows];
    return all.map((file) => {
      const state = rounds.get(file.row.artifactId)?.state ?? decided.get(file.row.artifactId);
      return state === undefined || state === file.row.reviewState ? file : { ...file, row: { ...file.row, reviewState: state } };
    });
  }, [rows, rounds, shown, decided]);
  const waiting = files.filter((file) => file.row.reviewState === "pending").length;
  const counted = !loading && error === undefined && taskId !== undefined;
  useEffect(() => {
    if (counted) onWaiting?.(waiting);
    // `onWaiting` is the panel's own setter; the count is what moves.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [counted, waiting]);

  const decide = async (file: FileRow, approved: boolean): Promise<void> => {
    const { artifactId } = file.row;
    const round = file.worker === undefined ? rounds.get(artifactId) : undefined;
    setRefused(undefined);
    // The buttons go with the decision: focus stays on the file they belonged to.
    [...(list.current?.querySelectorAll<HTMLElement>(".held-file") ?? [])].find((one) => one.dataset["file"] === artifactId)?.focus();
    if (round !== undefined) {
      // The turn waits on this file: its round records the decision, and resumes the turn on the last one.
      onReview(round.runId, [{ artifactId, approved }]);
      return;
    }
    setBusy(artifactId);
    try {
      const answer = await client.request("review", { workspaceId, decisions: [{ artifactId, approved }], reviewedBy: principal });
      if (!answer.ok) setRefused(refusal(answer, t("chatPanel.files.refused")));
      else setDecided((before) => new Map(before).set(artifactId, approved ? "approved" : "rejected"));
    } catch (failure) {
      // The request never reached the owner (the connection dropped): said, and the file still waits.
      setRefused(`${t("chatPanel.files.refused")}: ${errorMessage(failure)}`);
    } finally {
      setBusy(undefined);
    }
  };

  return (
    <>
      <section aria-label={t("chat.files.label")} className="held-files">
        <h4>{t("chat.files.label")}</h4>
        <p className="held-files-intro">{t("chat.files.intro")}</p>
        {!taskId ? <p>{t("ui.parts.chatNotStarted")}</p> : null}
        {loading ? <Pending label={t("chat.files.loading")} className="notice" status /> : null}
        {error ? <Failure alert={false}>{error}</Failure> : null}
        <Failure message={refused} />
        {roundError === undefined ? null : <Failure alert={false}>{spoken(roundError, t)}</Failure>}
        {files.length > 0 ? (
          <ul className="held-files-list list-reset" ref={list}>
            {files.map((file) => {
              const { row } = file;
              const opened = open === row.artifactId;
              const round = file.worker === undefined ? rounds.get(row.artifactId) : undefined;
              // A round that has not read its files yet, or failed, takes no decision: the buttons wait with it.
              const working = busy !== undefined || round?.busy === true || round?.ready === false;
              return (
                <li key={row.artifactId} className="held-file-row">
                  <Button
                    variant="bare"
                    className="held-file"
                    aria-expanded={opened}
                    onClick={() => setOpen(opened ? undefined : row.artifactId)}
                    title={row.artifactId}
                    data-file={row.artifactId}
                  >
                    <HeldFilePicture row={row} alt="" className="held-file-picture" />
                    <span className="held-file-body">
                      <span className="held-file-title">{fileTitle(row)}</span>
                      <span className="held-file-facts">
                        {formatBytes(row.byteSize)}
                        {file.worker === undefined ? null : ` · ${t("chatPanel.files.by", { agent: file.worker })}`}
                      </span>
                      <ReviewBadge state={row.reviewState} />
                    </span>
                  </Button>
                  {row.reviewState === "pending" ? (
                    <span className="held-file-decide cluster">
                      <Button size="sm" disabled={!connected || working} onClick={() => void decide(file, true)}>
                        {t("chatPanel.files.keep")}
                        <span className="visually-hidden"> ({fileTitle(row)})</span>
                      </Button>
                      <Button size="sm" variant="ghost" disabled={!connected || working} onClick={() => void decide(file, false)}>
                        {t("chatPanel.files.reject")}
                        <span className="visually-hidden"> ({fileTitle(row)})</span>
                      </Button>
                    </span>
                  ) : null}
                  {opened ? (
                    <div className="held-file-open">
                      {showsImage(row) ? <HeldFilePicture row={row} alt={fileTitle(row)} className="held-file-preview" /> : null}
                      <dl className="facts">
                        <dt>{t("chatPanel.details.type")}</dt>
                        <dd>{fileKind(row.contentType)}</dd>
                        <dt>{t("chatPanel.details.size")}</dt>
                        <dd>{formatBytes(row.byteSize)}</dd>
                        <dt>{t("chatPanel.details.id")}</dt>
                        <dd className="held-file-id">{row.artifactId}</dd>
                      </dl>
                      {showsImage(row) ? null : (
                        <p className="muted">
                          {t(row.reviewState === "approved" ? "chatPanel.details.picturesOnly" : "chatPanel.details.afterApproval")}
                        </p>
                      )}
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        ) : null}
        {!loading && !error && taskId && files.length === 0 ? <p>{t("chat.files.empty")}</p> : null}
        <div className="held-files-actions">
          <Button
            size="sm"
            variant="ghost"
            disabled={loading || !taskId}
            onClick={() => {
              setLater(undefined);
              setRevision((value) => value + 1);
            }}
          >
            {t("chat.files.refresh")}
          </Button>
          {cursor ? (
            <Button size="sm" variant="ghost" disabled={loading} onClick={() => setLater({ cursor, version })}>
              {t("chat.files.more")}
            </Button>
          ) : null}
        </div>
      </section>
      {folder && taskId !== undefined ? (
        <ChatFolder key={`${workspaceId}:${taskId}:folder`} taskId={taskId} canBrowse={canBrowse} version={version} />
      ) : null}
    </>
  );
}

/** How many files of the chat's turns wait for review, as the turns themselves know: the badge before the tab is read. */
export function filesWaiting(session: Session | undefined): number {
  let count = 0;
  for (const run of session?.runs ?? [])
    for (const request of run.run.review?.requests ?? []) {
      const state = run.artifacts?.find((row) => row.artifactId === request.artifactId)?.reviewState;
      if (state === undefined || state === "pending") count += 1;
    }
  return count;
}

/** What Files counted waiting when it last read the chat's files, and what the chat's turns said waited then. */
export interface FilesCounted {
  readonly count: number;
  readonly turns: number;
}

/**
 * The Files badge: the tab's own count, moved by what the chat's turns have
 * said since it was taken, so a file held after the tab was left is counted and
 * one decided on the turn's card is not. Before the tab is read, the turns' count.
 */
export function filesBadge(counted: FilesCounted | undefined, turnsNow: number): number {
  return counted === undefined ? turnsNow : Math.max(0, counted.count + turnsNow - counted.turns);
}
