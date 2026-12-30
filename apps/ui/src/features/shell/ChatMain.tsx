import { imageBudgetOf, memorySeenCount, type TaskListRow } from "@tavi/contracts";
import { Suspense, useCallback, useMemo, useRef, useState } from "react";

import { HeartbeatItemCard } from "../center/HeartbeatItem.js";
import { HeartbeatOffer } from "../center/HeartbeatOffer.js";
import type { waitingOf } from "../chat-panel/Activity.js";
import { CHAT_CONTEXT_FEATURE } from "../chat-panel/api.js";
import { BROWSE_FEATURE, FOLDER_FEATURE } from "../chat-panel/folder-api.js";
import { DraftFolderChip, draftAttachments, type DraftFolder } from "../chat-panel/Folder.js";
import type { uploadFile, UploadAttachment } from "../chat/attachments.js";
import { Canvas } from "../chat/Canvas.js";
import { MemoryCard } from "../chat/MemoryCard.js";
import { proposesSkill, SkillOfferCard } from "../chat/SkillOffer.js";
import { isOwnChat, isShared } from "../chat/shared-chat.js";
import { ShareChat } from "../chat/ShareChat.js";
import { PrivateChatMark } from "../chat/MemoryMode.js";
import { MemoryUsed } from "../chat/MemoryUsed.js";
import { ModelPicker } from "../chat/ModelPicker.js";
import type { NewChat } from "../chat/new-chat.js";
import type { CanvasStore } from "../chat/store/types.js";
import { TaintChip } from "../chat/TaintChip.js";
import type { useChatModel } from "../chat/use-chat-model.js";
import { IdeaChips } from "../ideas/IdeaChips.js";
import { RowMenu } from "../sessions/RowMenu.js";
import { RowName } from "../sessions/RowName.js";
import { listedOf } from "../sessions/sidebar-layout.js";
import type { RowActions } from "../sessions/SidebarRow.js";
import { useRenaming } from "../sessions/use-renaming.js";
import type { RowDeeds } from "../sessions/use-row-deeds.js";
import { targetNotice } from "../settings/models-api.js";
import type { usePageRoute } from "./route.js";
import { settingsPage } from "./route.js";
import type { shellState } from "./shell.js";
import type { useChatNavigation } from "./use-chat-navigation.js";
import type { useOwnerFeatures } from "./use-owner-features.js";
import type { WorkerRoundDecide } from "../workers/WorkerNeeds.js";
import { useAgentTree, workerWorking, workersByTurn } from "../workers/use-agent-tree.js";
import { WorkerCards } from "../workers/WorkerCards.js";
import { workerLabel } from "../workers/WorkerView.js";
import { Failure } from "../../ui/Parts.js";
import { useT } from "../../lib/i18n.js";
import { AddNext } from "../center/AddNext.js";
import { lazyModule } from "../../ui/lazy-module.js";
import { usePhone } from "../../hooks/page.js";
import { useResetOnChange } from "../../hooks/use-reset-on-change.js";
import { ViewBoundary } from "../../ui/ViewBoundary.js";

import { useAdmin, usePerson, useTimeZone, useWorkspace } from "./Workspace.js";

// "Repeat this" (its schedule and routine forms) is its own chunk, fetched the first time it opens.
const repeatForms = lazyModule(() => import("../chat/RepeatThis.js").then((module) => module.RepeatForms));
const RepeatForms = repeatForms.Route;

// Setup's checklist, which shows only until setup is done, is its own chunk, fetched the first time it is shown.
const onboardingChecklist = lazyModule(() => import("../center/OnboardingChecklist.js").then((module) => module.OnboardingChecklist));
const OnboardingChecklist = onboardingChecklist.Route;
const parts = [repeatForms, onboardingChecklist];

/**
 * Settles once every part the chat fetches on first use ("Repeat this",
 * setup's checklist) is in, so a test reads it synchronously.
 */
export function chatPartsReady(): Promise<void> {
  return Promise.all(parts.map((part) => part.ready())).then(() => undefined);
}

/** Forgets every chat part chunk whose fetch failed, so the next render fetches it again. */
function retryChatParts(): void {
  for (const part of parts) part.retry();
}

/** What a message carries beside its prompt from the composer, and the folders picked on an empty chat. */
export interface SentExtra {
  readonly asPrompt?: boolean;
  readonly attachments?: readonly string[];
  readonly attachmentNames?: readonly string[];
  readonly folderAttachments?: ReturnType<typeof draftAttachments>;
}

/**
 * The chat route's main column: the conversation over the canvas, with the chips, cards and pickers the
 * canvas draws in its slots. What it acts on comes from the shell.
 */
export function ChatMain({
  state,
  store,
  current,
  acting,
  nav,
  model,
  features,
  sections,
  offersIdeas,
  offersOnboarding,
  homeChat,
  toHome,
  newChat,
  memoryRow,
  chatRow,
  rowDeeds,
  onLeft,
  memoryRevision,
  skillRevision = 0,
  currentWorkers,
  answerWorker,
  decideWorker,
  workerWatch,
  submit,
  uploadAttachment,
  openArchive,
  freshContext,
  setSeededIdea,
  onAddPerson,
  onAddDevice,
  navigate,
}: {
  readonly state: ReturnType<CanvasStore["getSnapshot"]>;
  readonly store: CanvasStore;
  readonly current: ReturnType<typeof shellState>["current"];
  readonly acting: ReturnType<typeof shellState>["acting"];
  readonly nav: ReturnType<typeof useChatNavigation>;
  readonly model: ReturnType<typeof useChatModel>;
  readonly features: readonly string[];
  readonly sections: ReturnType<typeof useOwnerFeatures>["sections"];
  readonly offersIdeas: boolean;
  readonly offersOnboarding: boolean;
  readonly homeChat: boolean;
  readonly toHome: boolean;
  /** What a chat not started yet is given before its first message. */
  readonly newChat: NewChat;
  /** The chat on screen as the chat list reads it, for a private chat's mark in the header. */
  readonly memoryRow: NonNullable<ReturnType<CanvasStore["getSnapshot"]>["directory"]>["rows"][number] | undefined;
  /** The chat on screen as the chat list reads it: whose it is, and who else is in it. */
  readonly chatRow: TaskListRow | undefined;
  /** What a row's menu does, which the header has too. */
  readonly rowDeeds: RowDeeds;
  /** The reader left the chat on screen, which they can read no more. */
  readonly onLeft: (taskId: string) => void;
  /** The workspace's memory revision: a memory card reads again when it moves. */
  readonly memoryRevision: number;
  /** The workspace's skills revision: a skill offer's card reads again when it moves. */
  readonly skillRevision?: number;
  readonly currentWorkers: Parameters<typeof waitingOf>[2];
  readonly answerWorker: (waitId: string, text: string) => void;
  readonly decideWorker: WorkerRoundDecide;
  readonly workerWatch: number | undefined;
  readonly submit: (prompt: string, sent?: SentExtra) => boolean;
  readonly uploadAttachment: (file: UploadAttachment) => ReturnType<typeof uploadFile>;
  readonly openArchive: (artifactId: string) => Promise<void>;
  readonly freshContext: (taskId: string) => Promise<string | undefined>;
  readonly setSeededIdea: (ideaId: string | undefined) => void;
  /** Where somebody else, and a device, is added; absent for who may not. */
  readonly onAddPerson: (() => void) | undefined;
  readonly onAddDevice: (() => void) | undefined;
  readonly navigate: ReturnType<typeof usePageRoute>["navigate"];
}) {
  const t = useT();
  const { workspaceId } = useWorkspace();
  const admin = useAdmin();
  const me = usePerson();
  const timeZone = useTimeZone();
  const {
    newFreshSession,
    follow,
    replyToNotice,
    doHeartbeatItem,
    chatAboutHeartbeatItem,
    worker,
    setWorker,
    openSection,
    composerSeed,
    setComposerSeed,
  } = nav;
  const { shownModel, target, pickModel } = model;
  // *Repeat this…* on a message: the chat and the message it was asked on, and where to say what was created.
  const [repeating, setRepeating] = useState<{
    readonly taskId: string;
    readonly prompt: string;
    readonly report: (note: string) => void;
  }>();
  const chatTaskId = current?.taskId;
  /** In a chat somebody else shared, what it is set up with is theirs to change: the owner refuses it here. */
  const mine = isOwnChat(chatRow, me);
  const listed = chatRow === undefined ? undefined : listedOf(chatRow, state.directory?.sidebar);
  const rowActions: RowActions = {
    openChat: nav.openChat,
    openDevice: nav.openDevice,
    mark: async (places, change) => {
      const saved = await store.mark(places, change);
      if (saved === 0) rowDeeds.say(t("sessions.notSaved"));
      return saved;
    },
    deeds: rowDeeds,
  };
  const adds = onAddPerson === undefined ? null : <AddNext onPerson={onAddPerson} onDevice={onAddDevice} />;
  const menuButton = useRef<HTMLButtonElement>(null);
  const { renaming, start: startRenaming, done: doneRenaming } = useRenaming(menuButton);
  useResetOnChange([chatTaskId], () => doneRenaming(false));
  // A chat not started yet — a new chat, or Home before its first message — has no folder to change:
  // the folders picked on it are held here, and its first message starts it with them attached.
  const next = state.next ?? { kind: "new" as const };
  const unstarted = current === undefined && (next.kind === "new" || (next.kind === "home" && state.home === undefined));
  const phone = usePhone();
  const [draftFolders, setDraftFolders] = useState<readonly DraftFolder[]>([]);
  // Whether the chat's model is on a local server (its picker says): a photo is attached smaller for it.
  const [localModel, setLocalModel] = useState(false);
  // Whether a photo here would go unseen (its picker says): the composer says so when one is attached.
  const [photoUnseen, setPhotoUnseen] = useState(false);
  // Their tokens are this connection's: another connection, or another workspace, cannot redeem them.
  useResetOnChange([workspaceId, state.connection], () => setDraftFolders([]));
  const send = (prompt: string, sent?: SentExtra): boolean => {
    if (!unstarted || draftFolders.length === 0) return submit(prompt, sent);
    const sentOk = submit(prompt, { ...sent, folderAttachments: draftAttachments(draftFolders) });
    if (sentOk) setDraftFolders([]);
    return sentOk;
  };
  // The chat's agents, read once for every turn's cards: when the chat opens, when it starts one, and as they move.
  const agents = useAgentTree(
    chatTaskId,
    current?.runs.map((run) => `${run.id}:${run.run.spawned.at(-1)?.sequence ?? ""}`).join("|") ?? "",
    workerWatch,
  );
  const turnStarts = current?.runs.map((run) => `${run.id}@${run.startedAt ?? ""}`).join("|") ?? "";
  const workersOf = useMemo(
    () =>
      agents.tree === undefined || chatTaskId === undefined || current === undefined
        ? undefined
        : workersByTurn(
            agents.tree.nodes,
            chatTaskId,
            current.runs.map((run) => ({ id: run.id, startedAt: run.startedAt })),
          ),
    // The turns' ids and starts say where a worker goes; a streamed token moves neither.
    [agents.tree, chatTaskId, turnStarts],
  );
  const workersGoing = agents.tree?.nodes.filter((node) => node.taskId !== chatTaskId && workerWorking(node)).length ?? 0;
  // What is said once for the whole tree goes under the last turn that has cards, or the last turn when none has.
  const lastRun = current?.runs.at(-1)?.id;
  const lastWithWorkers = current?.runs.findLast((run) => workersOf?.has(run.id))?.id ?? lastRun;
  const repeat = useCallback(
    (prompt: string, report: (note: string) => void) => {
      if (chatTaskId !== undefined) setRepeating({ taskId: chatTaskId, prompt, report });
    },
    [chatTaskId],
  );
  return (
    <>
      <Canvas
        modelTarget={shownModel}
        photoLongEdge={imageBudgetOf(localModel).longEdge}
        photoUnseen={photoUnseen}
        modelNotice={targetNotice(target)}
        unconfigured={target?.unconfigured === true}
        onModels={admin ? () => navigate((current) => ({ ...current, ...settingsPage("models") })) : undefined}
        folderChip={
          unstarted && !phone && features.includes(FOLDER_FEATURE) && features.includes(BROWSE_FEATURE) ? (
            <DraftFolderChip key={`${workspaceId}:draft:folder`} draft={draftFolders} onChange={setDraftFolders} />
          ) : undefined
        }
        taintChip={
          current?.taskId !== undefined ? (
            <TaintChip
              key={`${workspaceId}:${current.taskId}:taint`}
              taskId={current.taskId}
              version={`${current.runs.length}:${current.runs.at(-1)?.run.status ?? ""}`}
              onFreshChat={newFreshSession}
            />
          ) : undefined
        }
        memoryToggle={
          memoryRow !== undefined && !isShared(chatRow) && features.includes(CHAT_CONTEXT_FEATURE) ? (
            // A private chat says so in its header; turning memory on or off is in the panel's Setup.
            memoryRow.memoryMode === "private" ? (
              <PrivateChatMark worded key={`${workspaceId}:${memoryRow.taskId}:memory`} />
            ) : undefined
          ) : undefined
        }
        shareChat={
          chatRow === undefined ? undefined : (
            <ShareChat
              key={`${workspaceId}:${chatRow.taskId}:share`}
              row={chatRow}
              onChanged={() => void store.loadSessions()}
              onLeft={() => onLeft(chatRow.taskId)}
            />
          )
        }
        chatMenu={
          listed === undefined ? undefined : <RowMenu item={listed} actions={rowActions} button={menuButton} onRename={startRenaming} />
        }
        nameField={
          listed === undefined || !renaming ? undefined : (
            <RowName key={listed.key} item={listed} onSave={(name) => rowDeeds.rename(listed, name)} onDone={doneRenaming} />
          )
        }
        modelPicker={
          <ModelPicker
            key={workspaceId}
            target={shownModel}
            chat={current?.key ?? next.kind}
            onPick={pickModel}
            onManage={() => navigate((current) => ({ ...current, ...settingsPage("models") }))}
            onLocal={setLocalModel}
            onPhotoUnseen={setPhotoUnseen}
          />
        }
        state={state}
        session={current}
        newChat={newChat}
        acting={acting}
        onSubmit={send}
        onUpload={uploadAttachment}
        onLoadArtifacts={store.loadArtifacts}
        onReview={store.reviewArtifacts}
        onAnswer={store.answerQuestion}
        workers={currentWorkers}
        workersGoing={workersGoing}
        workerCards={(run) => {
          const nodes = workersOf?.get(run.id);
          const taskId = current?.taskId;
          const unread =
            agents.error !== undefined && run.id === lastWithWorkers ? (
              <Failure alert={false}>{t("workers.cards.unread", { message: agents.error })}</Failure>
            ) : null;
          return nodes === undefined || taskId === undefined ? (
            unread
          ) : (
            <>
              <WorkerCards
                nodes={nodes}
                baseDepth={agents.tree?.nodes[0]?.depth ?? 0}
                opened={worker?.chatTaskId === taskId ? worker.taskId : undefined}
                onOpenWorker={(node) => setWorker({ taskId: node.taskId, label: workerLabel(node), chatTaskId: taskId })}
                onChanged={agents.reload}
                truncated={agents.tree?.truncated === true && run.id === lastWithWorkers}
              />
              {unread}
            </>
          );
        }}
        onAnswerWorker={answerWorker}
        onDecideWorker={decideWorker}
        notices={current?.taskId === undefined ? undefined : state.notices?.[current.taskId]}
        onOpenNotice={(taskId) => void follow(taskId)}
        onReplyNotice={replyToNotice}
        heartbeatOffer={
          offersOnboarding && homeChat ? (
            // Setup's checklist shares the slot with the heartbeat offer: one proactive card at a time.
            <ViewBoundary resetKey={workspaceId} what="panel" onRetry={retryChatParts}>
              <Suspense fallback={null}>
                <OnboardingChecklist
                  key={workspaceId}
                  offer={sections.includes("heartbeat") ? (onDone) => <HeartbeatOffer key={workspaceId} onDone={onDone} /> : undefined}
                  ideas={offersIdeas}
                  adds={adds}
                  onOpenStep={(stepId) => navigate((current) => ({ ...current, route: "welcome", stepId, welcomeAll: undefined }))}
                />
              </Suspense>
            </ViewBoundary>
          ) : homeChat && sections.includes("heartbeat") ? (
            <HeartbeatOffer key={workspaceId} />
          ) : undefined
        }
        memoryCard={(notice) => (
          <MemoryCard
            noticeId={notice.noticeId}
            version={`${notice.createdAt}|${memoryRevision}`}
            connected={state.connection === "ready"}
            onReview={sections.includes("identity") ? () => openSection("identity") : undefined}
          />
        )}
        firstAnswer={
          nav.welcomed && adds !== null ? (
            <section className="section-card first-answer" aria-label={t("center.adds.title")}>
              <p>{t("center.adds.lead")}</p>
              {adds}
            </section>
          ) : undefined
        }
        skillOffer={
          features.includes("skills")
            ? (run, index, runs) => {
                const taskId = run.run.taskId ?? run.continues;
                return taskId === undefined || !proposesSkill(run) ? null : (
                  <SkillOfferCard
                    taskId={taskId}
                    runs={runs}
                    index={index}
                    revision={skillRevision}
                    connected={state.connection === "ready"}
                    onReview={sections.includes("identity") ? () => openSection("identity") : undefined}
                  />
                );
              }
            : undefined
        }
        memoryUsedChip={(run) => {
          const taskId = run.run.taskId ?? run.continues;
          return taskId === undefined ||
            run.memorySeq === undefined ||
            run.memoryUsed === undefined ||
            memorySeenCount(run.memoryUsed) === 0 ? null : (
            <MemoryUsed
              key={`${taskId}:${run.memorySeq}`}
              taskId={taskId}
              seq={run.memorySeq}
              used={run.memoryUsed}
              connected={state.connection === "ready"}
            />
          );
        }}
        heartbeatCard={(notice) => (
          <HeartbeatItemCard
            itemId={notice.heartbeatItemId}
            timeZone={timeZone}
            connected={state.connection === "ready"}
            onDoIt={doHeartbeatItem}
            onChat={chatAboutHeartbeatItem}
          />
        )}
        onOpenArchive={(artifactId) => void openArchive(artifactId)}
        onFreshContext={current?.taskId === undefined || !mine ? undefined : () => freshContext(current.taskId as string)}
        onDecide={store.decide}
        onAbort={store.abort}
        onExpand={store.setExpanded}
        onCancelQueued={store.cancelQueued}
        onRewind={mine ? store.rewind : undefined}
        onRepeat={sections.includes("schedule") && mine && chatTaskId !== undefined ? repeat : undefined}
        onSteerQueued={store.steerQueued}
        onLoadEarlier={store.loadEarlier}
        composerSeed={composerSeed}
        onComposerSeeded={() => setComposerSeed(undefined)}
        // The idea goes with the words it put in the box: emptied, the next message is the person's own.
        onComposerCleared={() => setSeededIdea(undefined)}
        ideaChips={
          offersIdeas && worker === undefined
            ? (fill, hidden) => (
                <IdeaChips
                  key={workspaceId}
                  ideas={!toHome}
                  hidden={hidden}
                  onFill={(prompt, ideaId) => {
                    setSeededIdea(ideaId);
                    fill(prompt);
                  }}
                  onOpenTask={(taskId) => void follow(taskId)}
                  onMore={() => navigate((current) => ({ ...current, route: "ideas" }))}
                />
              )
            : undefined
        }
      />
      {repeating !== undefined && current !== undefined && repeating.taskId === current.taskId ? (
        <ViewBoundary resetKey={`${repeating.taskId}:${repeating.prompt}`} what="panel" onRetry={retryChatParts}>
          <Suspense fallback={null}>
            <RepeatForms
              key={`${repeating.taskId}:${repeating.prompt}`}
              source={{ taskId: repeating.taskId, prompt: repeating.prompt, runs: current.runs }}
              onClose={() => setRepeating(undefined)}
              onDone={(note) => {
                setRepeating(undefined);
                repeating.report(note);
              }}
            />
          </Suspense>
        </ViewBoundary>
      ) : null}
    </>
  );
}
