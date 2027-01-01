import { join } from "node:path";

import { answersATurn, EVERYONE_AT_HOME, HOUSEHOLD_PRINCIPAL_ID, openInSharedChat, PAGE_ACCESS_LEVELS } from "@tavi/contracts";
import { nowTimestamp } from "@tavi/contracts/util";
import { temporaryDirectories, waitFor } from "@tavi/test-support";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";

import { dailyRoutine } from "../support/daily-routine.js";
import { SAM } from "../support/household.js";
import { twoPeople, WORDS, type Chats } from "../support/two-people.js";

const directories = temporaryDirectories({ prefix: "tavi-caller-isolation-" });
const running: (() => unknown)[] = [];
afterEach(async () => {
  for (const stop of running.splice(0).reverse()) await stop();
  directories.cleanup();
});

type Payload = Readonly<Record<string, unknown>>;
type Household = Awaited<ReturnType<typeof twoPeople>>;
type Asking = Household["sam"];

const PDF = Buffer.from("%PDF-1.4\n1 0 obj << >> endobj\ntrailer << >>\n%%EOF\n", "latin1");
const TOMORROW = new Date(Date.now() + 86_400_000).toISOString();

/** Everything else somebody has: a record of each kind, each saying their word. */
async function recordsOf(asker: Asking, { repositories }: Household, principalId: keyof typeof WORDS, { approving }: Chats) {
  const word = WORDS[principalId];
  const ask = async <T>(command: string, payload: Payload): Promise<T> => {
    const answer = await asker.ask(command, payload);
    expect(answer, `${command} ${String(payload["action"])}: ${answer.error?.message ?? ""}`).toMatchObject({ ok: true });
    return answer.result as T;
  };
  const remembered = await ask<{ recordId: string }>("memory", {
    action: "remember",
    kind: "fact",
    scope: "personal",
    body: `Likes ${word}`,
  });
  const reminder = await ask<{ reminder: { reminderId: string } }>("reminders", {
    action: "create",
    text: `Buy ${word}`,
    when: { kind: "once", at: TOMORROW },
  });
  const todo = await ask<{ todo: { todoId: string } }>("reminders", { action: "todo-add", text: `Cook ${word}` });
  const schedule = await ask<{ scheduleId: string }>("schedules", {
    action: "add",
    name: `News of ${word}`,
    prompt: `Look for ${word}`,
    at: "07:00",
    timezone: "UTC",
  });
  const { routine } = await ask<{ routine: { routineId: string } }>("routines", {
    action: "create",
    principalId,
    create: dailyRoutine(`Digest of ${word}`, "fixture-conn", `create-${word}`),
  });
  const run = await ask<{ runId: string }>("routines", {
    action: "preview",
    principalId,
    routineId: routine.routineId,
    operationKey: `preview-${word}`,
  });
  await ask("heartbeat", { action: "set-instructions", revision: 0, text: `Tell me about ${word}` });
  const itemId = `item-${principalId}`;
  await repositories.heartbeats.tellItems({
    workspaceId: "default",
    principalId,
    now: new Date().toISOString(),
    items: [
      {
        itemId,
        hash: "h",
        heldBack: false,
        buttonToken: `button-${principalId}-0`,
        item: { key: "bill:1", urgency: "now", title: `A bill for ${word}`, sources: [{ label: "Bills" }] },
      },
    ],
  });
  await ask("ui-preferences", { action: "mark", places: [{ kind: "chat", id: approving }], change: { pinned: true } });
  await ask("ui-preferences", { action: "layout", layout: { folded: ["devices"] } });
  const { rows } = await ask<{ rows: { record: { approvalId: string } }[] }>("approvals", { action: "list", taskId: approving });
  const { attachment } = await ask<{ attachment: { artifactId: string } }>("artifacts", {
    action: "upload",
    uploadId: "upload-1",
    name: `${word}.pdf`,
    size: PDF.length,
    offset: 0,
    data: PDF.toString("base64"),
  });
  const followed = await ask<{ subscriptionId: string }>("subscribe", { taskId: approving });
  const watched = await ask<{ subscriptionId: string }>("browser-live", { action: "watch", taskId: approving });
  return {
    recordId: remembered.recordId,
    reminderId: reminder.reminder.reminderId,
    todoId: todo.todo.todoId,
    scheduleId: schedule.scheduleId,
    routineId: routine.routineId,
    runId: run.runId,
    itemId,
    uploadId: attachment.artifactId,
    approvalId: rows[0]?.record.approvalId ?? "",
    followId: followed.subscriptionId,
    watchId: watched.subscriptionId,
  };
}

/** A lamp in the main admin's own room; an admin has what is in a member's too, so of Sam's there is nothing to aim at. */
const OF_ADMINS = { lamp: "admins-lamp", roomName: "Admin's study" };
const OF_NOBODY = { lamp: "nobodys-lamp", roomName: "Nobody's study" };

type Belongings = Chats &
  Awaited<ReturnType<typeof recordsOf>> &
  typeof OF_ADMINS & { readonly principalId: string; readonly word: string };

const RUN = { approval: "client", prompt: "hi", principal: "operator" };
const WHEN = { kind: "once", at: TOMORROW };
/** The one request of a command that holds nothing of anybody's: its answer is still read for somebody else's things. */
const HOUSEHOLD = (): readonly Payload[] => [{}];

/**
 * What each thing a member may ask looks like when it is aimed at what is somebody else's. Every action has its row, or
 * the test below fails: a new command says here how it is kept to its own person.
 */
const AIMED: Readonly<Record<string, (at: Belongings) => readonly Payload[]>> = {
  run: ({ approving, artifactId, uploadId, conversationId }) => [
    { ...RUN, operationKey: "side", parentChatId: approving },
    { ...RUN, operationKey: "file", attachments: [artifactId] },
    { ...RUN, operationKey: "sent", attachments: [uploadId] },
    { ...RUN, operationKey: "joined", conversationId },
  ],
  reply: ({ approving, conversationId, principalId }) => [
    { taskId: approving, text: "hi", clientMessageId: "reply-1" },
    { conversationId, text: "hi", clientMessageId: "reply-2" },
    { conversationId: `home:${principalId}`, text: "hi", clientMessageId: "reply-3" },
  ],
  subscribe: ({ approving }) => [{ taskId: approving }],
  unsubscribe: ({ followId, watchId }) => [{ subscriptionId: followId }, { subscriptionId: watchId }],
  abort: ({ approving }) => [{ taskId: approving }],
  cancel: ({ approving }) => [{ taskId: approving, reason: "no", operator: "x" }],
  tasks: ({ approving }) => [{ taskId: approving }, {}],
  "tasks list": ({ approving, principalId, word }) => [
    {},
    { parentChatId: approving },
    { principalId },
    { query: word },
    { of: { kind: "chat", id: approving } },
    { section: "mine", onePerPlace: true },
  ],
  "tasks sidebar": HOUSEHOLD,
  "tasks prompts": ({ approving }) => [{ taskId: approving }],
  "tasks transcript": ({ approving }) => [{ taskId: approving }],
  "tasks notices": ({ approving }) => [{ taskId: approving }],
  "tasks label": ({ approving }) => [{ taskId: approving }],
  "tasks stop-handoff": ({ approving }) => [{ taskId: approving }],
  "tasks share": ({ approving }) => [{ taskId: approving, with: [SAM] }],
  "tasks unshare": ({ approving }) => [{ taskId: approving }, { taskId: approving, from: [SAM] }],
  "tasks leave": ({ approving }) => [{ taskId: approving }],
  "tasks members": ({ approving }) => [{}, { taskId: approving }],
  "tasks delete": ({ approving }) => [{ taskId: approving }, { taskId: approving, keepMemory: true }],
  approve: ({ approving }) => [
    { taskId: approving, expectedSteps: 1, verdict: "approve" },
    { taskId: approving, expectedSteps: 1, verdict: "reject" },
  ],
  "approvals list": ({ approving }) => [{}, { taskId: approving }],
  "approvals approve": ({ approving, approvalId }) => [
    { taskId: approving, scope: "once" },
    { approvalId, scope: "session" },
  ],
  "approvals reject": ({ approving, approvalId }) => [{ taskId: approving }, { approvalId }],
  "approvals show": ({ approving, approvalId }) => [{ taskId: approving }, { approvalId }],
  "approvals history": ({ approving, principalId }) => [{}, { taskId: approving }, { principalId }],
  "approvals needs": ({ approving }) => [{}, { taskId: approving }, { rootTaskId: approving }],
  "approvals answer": ({ reviewing, waitId }) => [
    { taskId: reviewing, answer: "yes" },
    { taskId: reviewing, waitId, answer: "yes" },
  ],
  review: ({ reviewing, artifactId }) => [{ taskId: reviewing, decisions: [{ artifactId, approved: true }] }],
  artifacts: ({ reviewing, artifactId, uploadId }) => [
    { includeDecided: true },
    { taskId: reviewing },
    { artifactIds: [artifactId] },
    { artifactIds: [uploadId] },
  ],
  "artifacts read": ({ artifactId, uploadId }) => [{ artifactId }, { artifactId: uploadId }],
  // One upload under way under an id somebody else's had.
  "artifacts upload": () => [{ uploadId: "upload-1", name: "x.pdf", size: PDF.length, offset: 9, data: PDF.toString("base64", 9) }],
  "chat-context get": ({ approving }) => [{ taskId: approving }],
  "chat-context set": ({ approving }) => [{ taskId: approving, text: "Mine now", expectedRevision: 0 }],
  "chat-context reset": ({ approving }) => [{ taskId: approving, expectedRevision: 0 }],
  "chat-context history": ({ approving }) => [{ taskId: approving }],
  "chat-context rename": ({ approving }) => [{ taskId: approving, title: "Mine now" }],
  "chat-context icon": ({ approving }) => [{ taskId: approving, icon: { name: "gift", color: "red" } }],
  "chat-context export": ({ approving }) => [{ taskId: approving }],
  "chat-context forget": ({ approving }) => [{ taskId: approving, epoch: 1 }],
  "chat-context compact": ({ approving }) => [{ taskId: approving }],
  "chat-context afresh": ({ approving }) => [{ taskId: approving }],
  "chat-context rewind": ({ approving }) => [{ taskId: approving, seq: 1, prompt: "browse" }],
  "chat-context memory": ({ approving }) => [{ taskId: approving, mode: "off" }],
  "chats list": HOUSEHOLD,
  "chats name": ({ approving }) => [
    { chat: approving, handle: "mine" },
    { chat: approving, handle: null },
  ],
  "chats permit": ({ approving }) => [
    { from: approving, to: "home", can: ["send"] },
    { from: "home", to: approving, can: ["send"] },
    { from: "home", to: approving, can: [] },
  ],
  "browser-live watch": ({ approving, sessionId }) => [{ taskId: approving }, { taskId: approving, sessionId }],
  "browser-live ack": ({ watchId }) => [{ subscriptionId: watchId, seq: 0 }],
  "browser-live unwatch": ({ watchId }) => [{ subscriptionId: watchId }],
  "browser-live take": ({ watchId, sessionId }) => [{ subscriptionId: watchId, sessionId }],
  "browser-live input": ({ watchId, sessionId }) => [
    { subscriptionId: watchId, sessionId, seq: 1, events: [{ type: "text", text: "hi" }] },
  ],
  "browser-live select": ({ watchId, sessionId }) => [{ subscriptionId: watchId, sessionId, ref: "e1", value: "x" }],
  "browser-live dialog": ({ watchId, sessionId }) => [{ subscriptionId: watchId, sessionId, accept: true }],
  "browser-live decline": ({ watchId, sessionId }) => [{ subscriptionId: watchId, sessionId }],
  "browser-live upload": ({ watchId, sessionId }) => [
    { subscriptionId: watchId, sessionId, count: 1, index: 0, name: "x", type: "", size: 1, offset: 0, data: "eA==" },
  ],
  "browser-live upload-cancel": ({ watchId, sessionId }) => [{ subscriptionId: watchId, sessionId }],
  "browser-live release": ({ watchId, sessionId }) => [{ subscriptionId: watchId, sessionId, outcome: "done" }],
  "plugin-commands list": HOUSEHOLD,
  "plugin-commands run": ({ approving }) => [{ taskId: approving, name: "heartbeat", args: "" }],
  "reminders list": ({ approving, principalId }) => [{}, { principalId }, { originTaskId: approving }],
  "reminders get": ({ reminderId }) => [{ reminderId }],
  "reminders create": ({ approving, reminderId }) => [
    { text: "x", when: WHEN, originTaskId: approving },
    { text: "x", when: WHEN, copyOf: reminderId },
  ],
  "reminders update": ({ reminderId }) => [{ reminderId, expectedUpdatedAt: TOMORROW, text: "Mine now" }],
  "reminders cancel": ({ reminderId }) => [{ reminderId }],
  "reminders pause": ({ reminderId }) => [{ reminderId }],
  "reminders resume": ({ reminderId }) => [{ reminderId }],
  "reminders snooze": ({ reminderId }) => [{ reminderId, minutes: 10 }],
  "reminders acknowledge": ({ reminderId }) => [{ reminderId, fireAt: TOMORROW }],
  "reminders fires": ({ reminderId }) => [{}, { reminderId }],
  "reminders todos": ({ principalId }) => [{}, { principalId }],
  // The page's own word for whose it is is dropped: what it adds is the asker's.
  "reminders todo-add": ({ principalId }) => [{ text: "x", principalId }],
  "reminders todo-update": ({ todoId }) => [{ todoId, text: "Mine now" }],
  "reminders todo-remove": ({ todoId }) => [{ todoId }],
  "routines list": ({ principalId }) => [{ principalId }],
  "routines get": ({ principalId, routineId }) => [{ principalId, routineId }],
  "routines create": ({ principalId, approving, routineId, conversationId }) =>
    [{ fromTaskId: approving }, { copyOf: routineId }, { conversationId: `${conversationId}-new` }].map((from, at) => ({
      principalId,
      create: dailyRoutine(`Copy ${String(at)}`, "fixture-conn", `copy-${String(at)}`),
      ...from,
    })),
  "routines update": ({ principalId, routineId }) => [
    {
      principalId,
      update: {
        routineId,
        operationKey: "update",
        expectedRevision: 1,
        snapshot: snapshotOf(dailyRoutine("x", "fixture-conn")),
        changeSummary: "Mine now",
      },
    },
  ],
  "routines pause": ({ principalId, routineId }) => [{ principalId, routineId, expectedVersion: 1 }],
  "routines resume": ({ principalId, routineId }) => [{ principalId, routineId, expectedVersion: 1 }],
  "routines archive": ({ principalId, routineId }) => [{ principalId, routineId, expectedVersion: 1 }],
  "routines revisions": ({ principalId, routineId }) => [{ principalId, routineId }],
  "routines edit": ({ principalId, routineId }) => [
    { principalId, routineId, operationKey: "edit", expectedRevision: 1, edit: { name: "Mine now" } },
  ],
  "routines undo": ({ principalId, routineId }) => [{ principalId, routineId, operationKey: "undo", expectedRevision: 1, revision: 1 }],
  "routines run": ({ principalId, routineId }) => [{ principalId, routineId, operationKey: "run" }],
  "routines preview": ({ principalId, routineId }) => [{ principalId, routineId, operationKey: "preview" }],
  "routines history": ({ principalId, routineId }) => [{ principalId, routineId }],
  "routines inspect": ({ principalId, runId }) => [{ principalId, runId }],
  "routines explain": ({ principalId, routineId }) => [{ principalId, routineId }],
  "routines verify": ({ principalId, routineId }) => [{ principalId, routineId }],
  "routines cancel": ({ principalId, runId }) => [{ principalId, runId }],
  "routines retry_delivery": ({ principalId, runId }) => [
    { principalId, jobId: `${runId}:job`, operationKey: "retry", acknowledgeDuplicateRisk: true },
  ],
  "routines resume_delivery": ({ principalId, routineId }) => [{ principalId, routineId, targetId: "t" }],
  "routines targets": ({ principalId }) => [{ principalId }],
  "routines add_target": ({ principalId }) => [
    {
      principalId,
      target: {
        targetId: "target-1",
        workspaceId: "default",
        principalId,
        connectionId: "none",
        chatId: "chat-1",
        label: "Here",
        authorizationRef: "none",
        enabled: true,
        createdAt: TOMORROW,
      },
    },
  ],
  "routines sources": ({ principalId, runId }) => [{ principalId, runId }],
  "routines detail": ({ principalId, routineId }) => [{ principalId, routineId, detailId: "d" }],
  "routines ledger": ({ principalId, routineId, runId }) => [
    { principalId, routineId },
    { principalId, routineId, runId },
  ],
  "routines artifact": ({ principalId, runId }) => [{ principalId, runId, artifactKind: "json" }],
  "routines revoke_grant": ({ principalId, runId }) => [{ principalId, runId }],
  "routines readiness": ({ principalId, routineId }) => [{ principalId, routineId }],
  "routines reevaluate": ({ principalId, routineId }) => [{ principalId, routineId, expectedVersion: 1 }],
  "routines answers": ({ principalId, routineId }) => [{ principalId, routineId }],
  "routines always_answer": ({ principalId, routineId, waitId }) => [{ principalId, routineId, waitId, answers: ["yes"] }],
  "routines forget_answer": ({ principalId, routineId }) => [{ principalId, routineId, questionKey: "q" }],
  "routines checkpoints": ({ principalId, routineId, runId }) => [{ principalId, routineId, runId }],
  "schedules list": ({ principalId }) => [{}, { principalId }, { withUsage: true }],
  "schedules show": ({ scheduleId, word }) => [{ scheduleId }, { scheduleId: `News of ${word}` }],
  "schedules history": ({ scheduleId }) => [{ scheduleId }],
  "schedules add": ({ principalId }) => [{ name: `A first for ${principalId}`, prompt: "go", at: "07:00", timezone: "UTC", principalId }],
  "schedules update": ({ scheduleId, word }) => [
    { scheduleId, prompt: "Mine now" },
    { scheduleId: `News of ${word}`, prompt: "Mine now" },
  ],
  "schedules enable": ({ scheduleId }) => [{ scheduleId }],
  "schedules disable": ({ scheduleId }) => [{ scheduleId }],
  "schedules remove": ({ scheduleId }) => [{ scheduleId }],
  "schedules run": ({ scheduleId }) => [{ scheduleId }],
  "schedules agenda": ({ principalId }) => [{}, { principalId }],
  "schedules preview": () => [{ at: "07:00", timezone: "UTC" }],
  "schedules tools": HOUSEHOLD,
  "schedules webhook": ({ scheduleId }) => [{ scheduleId, webhook: "on" }],
  "schedules email-trigger": ({ scheduleId }) => [{ scheduleId, emailTrigger: "off" }],
  "heartbeat get": ({ principalId }) => [{}, { principalId }],
  "heartbeat options": ({ principalId }) => [{}, { principalId }],
  "heartbeat set": ({ principalId }) => [{ principalId, changes: { enabled: true } }],
  "heartbeat instructions": ({ principalId }) => [{}, { principalId }],
  "heartbeat set-instructions": ({ principalId }) => [{ principalId, text: "Mine now" }],
  "heartbeat history": ({ principalId }) => [{}, { principalId }],
  "heartbeat run-now": ({ principalId }) => [{ principalId }],
  "heartbeat pause": ({ principalId }) => [{ principalId }],
  "heartbeat resume": ({ principalId }) => [{ principalId }],
  "heartbeat log": ({ principalId }) => [{}, { principalId }],
  "heartbeat items": ({ principalId, itemId }) => [
    { itemId, op: "mute" },
    { principalId, itemId, op: "mute" },
  ],
  "heartbeat mute": ({ principalId }) => [{ principalId, prefix: "bill" }],
  "heartbeat unmute": ({ principalId }) => [{ principalId, prefix: "bill" }],
  "heartbeat set-provider": ({ principalId }) => [{ principalId, providerId: "x" }],
  "heartbeat egress": ({ principalId }) => [{ principalId, field: "memory", on: true }],
  "heartbeat item": ({ principalId, itemId }) => [{ itemId }, { principalId, itemId }],
  "heartbeat recent": ({ principalId }) => [{}, { principalId }],
  "heartbeat forget": ({ principalId }) => [{ principalId }],
  "heartbeat offer": ({ principalId }) => [{ principalId }],
  "heartbeat start": ({ principalId }) => [{ principalId, revision: 0, instructions: "Mine now" }],
  "center summary": HOUSEHOLD,
  "center watch": HOUSEHOLD,
  "ui-preferences get": HOUSEHOLD,
  "ui-preferences mark": ({ approving }) => [{ places: [{ kind: "chat", id: approving }], change: { pinned: true } }],
  "ui-preferences layout": () => [{ layout: {} }],
  "memory list": ({ approving, word }) => [
    {},
    { query: word },
    { chatNotes: true },
    { originTaskId: approving },
    { usedInTaskId: approving },
    { usedInTurn: { taskId: approving, seq: 1 } },
    { scopes: [`chat:${approving}`] },
  ],
  "memory get": ({ recordId }) => [{ recordId, reveal: true }],
  "memory remember": ({ approving }) => [
    { kind: "fact", scope: `chat:${approving}`, body: "Planted" },
    { kind: "fact", scope: "personal", originTaskId: approving, body: "Planted" },
  ],
  "memory correct": ({ recordId }) => [{ recordId, body: "Mine now" }],
  "memory approve": ({ recordId }) => [{ recordId }],
  "memory reject": ({ recordId }) => [{ recordId }],
  "memory replace": ({ recordId }) => [{ recordId }],
  "memory forget": ({ recordId }) => [{ recordId, reason: "wrong" }],
  "memory usage": HOUSEHOLD,
  "memory card": ({ noticeId }) => [{ noticeId }],
  "memory card-all": ({ noticeId }) => [{ noticeId, decision: "discard" }],
  "memory decide-all": ({ recordId }) => [{ recordIds: [recordId], decision: "discard" }],
  "memory move": ({ recordId, approving }) => [
    { recordId, to: "workspace" },
    { recordId, to: `chat:${approving}` },
  ],
  "memory why": ({ approving }) => [{ taskId: approving }],
  "memory provider": HOUSEHOLD,
  "people me": HOUSEHOLD,
  "people sign-ins": HOUSEHOLD,
  // Whose a sign-in is has its tests with the accounts.
  "people end-sign-in": () => [{ signInId: "none" }],
  // A wrong password is answered once, and the next must wait: whose it changes has its tests there too.
  "people password": () => [],
  "people profile": () => [],
  "people pair": HOUSEHOLD,
  // Seen and answered on the one device that made it: its tests are with the accounts.
  "people pairing": () => [{ pairingId: "none" }],
  "people confirm-pair": () => [{ pairingId: "none", allow: true }],
  "people cancel-pair": () => [{ pairingId: "none" }],
  "folder show": ({ approving }) => [{ taskId: approving }],
  "folder files": ({ approving }) => [{ taskId: approving }],
  "folder read": ({ approving }) => [{ taskId: approving, path: "notes.txt", offset: 0 }],
  "folder reset": ({ approving }) => [{ taskId: approving }],
  "browser list": ({ approving }) => [{}, { taskId: approving }],
  "browser visits": ({ sessionId }) => [{ sessionId }],
  "browser close": ({ sessionId }) => [{ sessionId }, { inactive: true }],
  "browser clear-profile": HOUSEHOLD,
  "permissions grants": ({ approving }) => [{}, { taskId: approving }],
  "permissions revoke": ({ grantId }) => [{ grantId }],
  "permissions rules": HOUSEHOLD,
  "permissions remove": ({ ruleId }) => [{ ruleId }],
  "models list": HOUSEHOLD,
  "models show": () => [{ connectionId: "fixture-conn" }],
  "models roles": HOUSEHOLD,
  "models chat": ({ approving }) => [{ taskId: approving }],
  agents: ({ approving }) => [{ taskId: approving }],
  "agents list": ({ approving }) => [{}, { taskId: approving }],
  "agents show": () => [{ agentId: "main" }],
  "agents tree": ({ approving }) => [{ taskId: approving }],
  "projects list": HOUSEHOLD,
  "projects show": () => [{ projectId: "none" }],
  "skills list": HOUSEHOLD,
  "skills show": () => [{ skillId: "none" }],
  "skills body": () => [{ skillId: "none", version: "1" }],
  "system-prompt preview": ({ approving }) => [{ taskId: approving }],
  "workspace-settings get": HOUSEHOLD,
  "plugins ui": HOUSEHOLD,
  "channels catalog": HOUSEHOLD,
  "channels list": HOUSEHOLD,
  "apps list": HOUSEHOLD,
  "apps catalog": HOUSEHOLD,
  "apps connect-cancel": () => [{ flowId: "00000000-0000-4000-8000-000000000000" }],
  "apps decline-connect": ({ waitId }) => [{ waitId }],
  // What stands in the main admin's own room. That a member's own is an admin's too is in command.test.ts.
  "things list": HOUSEHOLD,
  "things set": ({ lamp, roomName }) => [
    { id: `matter:home/${lamp}`, trait: "onOff", value: false },
    { room: roomName, trait: "onOff", value: false },
  ],
  "things undo": HOUSEHOLD,
  "catalogue look": ({ lamp, roomName }) => [{}, { entry: `matter:home/${lamp}` }, { room: roomName }],
  "catalogue read": ({ lamp }) => [{ refs: [{ entry: `matter:home/${lamp}`, sort: "set", name: "onOff" }] }],
  "catalogue day": ({ lamp }) => [{ refs: [{ entry: `matter:home/${lamp}`, sort: "read", name: "power" }] }],
  "catalogue do": ({ lamp }) => [{ ref: { entry: `matter:home/${lamp}`, sort: "set", name: "onOff" }, value: false }],
  // Who is told of which device is read in facts.test.ts.
  "hardware facts": () => [{ id: "nowhere" }],
  // Whose may be renamed, and who reads what one is for, is in purpose.test.ts.
  "hardware rename": () => [{ id: "nowhere", name: "Mine" }],
  "hardware purpose": () => [{ id: "nowhere" }, { id: "nowhere", text: "Mine.", expectedRevision: 0, expectedHolder: "household" }],
};

const snapshotOf = ({ operationKey: _key, name: _name, conversationId: _chat, ...snapshot }: ReturnType<typeof dailyRoutine>) => ({
  ...snapshot,
  agent: { ...snapshot.agent, revision: 1, hash: "0".repeat(64) },
});

/** The rows whose request is one, and is refused for what it says. */
const REFUSED_FOR_WHAT_IT_SAYS = new Set(["artifacts upload", "things set", "catalogue look", "catalogue do"]);

/** Every action a member's row gives, as `command action`. */
const memberActions = (): string[] =>
  Object.entries(PAGE_ACCESS_LEVELS)
    .flatMap(([command, row]) =>
      typeof row === "string"
        ? row === "member"
          ? [command]
          : []
        : Object.entries(row).flatMap(([action, level]) => (level === "member" ? [`${command} ${action}`.trim()] : [])),
    )
    .sort();

/** What of `at` names it: every id, and the word all of it says. */
/** Everything that names somebody's things, one that holds another's name before it. */
const marksOf = ({ principalId, approvalId, ...rest }: Belongings): readonly string[] => [
  approvalId,
  ...Object.values(rest),
  `home:${principalId}`,
];

/** `value` with everything it names of `at` named as something that does not exist. */
const absentIn = (value: unknown, at: Belongings): unknown =>
  value === undefined
    ? undefined
    : (JSON.parse(
        marksOf(at).reduce(
          (text, mark, index) => text.replaceAll(mark, `none-${String(index)}`),
          // A name may be given once in a home, so the second asking gives another.
          JSON.stringify(value).replaceAll("A first for", "A second for"),
        ),
      ) as unknown);

/** A form's values, as `pdf.fill` and `pdf.overlay` take them. */
const FILLED = { sourceSha256: "0".repeat(64), values: [{ field: "p1.b1", value: "b", source: { kind: "person", quote: "b" } }] };
/** What a call carries once a person approved it: a refusal short of what it names would prove nothing. */
const APPROVED = { operatorApproved: true, approvedContentHash: "0".repeat(64) };
const EDIT = { operationKey: "edit", expectedRevision: 1, edit: { name: "Mine now" } };

/** The agent's tools that take the id of something, or list what somebody has, aimed in one person's chat (`own`) at another's. */
const TOOLS: Readonly<Record<string, (at: Belongings, own: Belongings) => readonly Payload[]>> = {
  "agents.send": ({ approving }) => [{ recipientTaskId: approving, kind: "message", content: "do this" }],
  "agents.status": ({ approving }) => [{ taskId: approving }],
  "agents.cancel": ({ approving }) => [{ taskId: approving }],
  "agents.request": ({ approving }) => [{ recipientTaskId: approving, content: "what is this?", deadlineAt: TOMORROW }],
  "sessions.search": ({ word }) => [{ query: word }],
  "artifacts.read": ({ artifactId, uploadId }) => [{ artifactId }, { artifactId: uploadId }],
  "artifacts.view_image": ({ artifactId, uploadId }) => [{ artifactId }, { artifactId: uploadId }],
  "audio.transcribe": ({ uploadId }) => [{ artifactId: uploadId }],
  "pdf.read": ({ uploadId }) => [{ source: { artifactId: uploadId } }],
  "pdf.fields": ({ uploadId }) => [{ source: { artifactId: uploadId } }],
  "pdf.view": ({ uploadId }) => [{ source: { artifactId: uploadId }, page: 1 }],
  "pdf.fill": ({ uploadId }) => [{ source: { artifactId: uploadId }, ...FILLED }],
  "pdf.overlay": ({ uploadId }) => [{ source: { artifactId: uploadId }, ...FILLED }],
  "video.info": ({ uploadId }) => [{ source: { artifactId: uploadId } }],
  "video.frames": ({ uploadId }) => [{ source: { artifactId: uploadId } }],
  "video.view": ({ uploadId }) => [{ source: { artifactId: uploadId }, question: "What is this?" }],
  "video.pose": ({ uploadId }) => [{ source: { artifactId: uploadId } }],
  "video.transcribe": ({ uploadId }) => [{ source: { artifactId: uploadId } }],
  "browser.act": ({ sessionId, artifactId }, own) => [
    { sessionId, kind: "press", value: "Enter" },
    { sessionId: own.sessionId, kind: "upload", ref: "e1", epoch: 0, artifactId },
  ],
  "browser.capture": ({ sessionId }) => [{ sessionId }],
  "browser.extract": ({ sessionId }) => [{ sessionId, instruction: "Read it" }],
  "browser.find": ({ sessionId }) => [{ sessionId, query: "button" }],
  "browser.navigate": ({ sessionId }) => [{ sessionId, url: "https://example.com/" }],
  "browser.read": ({ sessionId }) => [{ sessionId }],
  "browser.request_handoff": ({ sessionId }) => [{ sessionId, reason: "sign-in", message: "Sign in" }],
  "browser.observe": ({ sessionId }) => [{ sessionId }],
  "browser.close": ({ sessionId }) => [{ sessionId }],
  "memory.list": () => [{}],
  "memory.search": ({ word }) => [{ query: word }],
  "memory.get": ({ recordId }) => [{ recordId }],
  "memory.forget": ({ recordId }) => [{ recordId, reason: "wrong" }],
  "reminders.list": () => [{}],
  "reminders.update": ({ reminderId }) => [{ reminderId, text: "Mine now" }],
  "reminders.cancel": ({ reminderId }) => [{ reminderId }],
  "reminders.snooze": ({ reminderId }) => [{ reminderId, minutes: 10 }],
  "todos.list": () => [{}],
  "todos.update": ({ todoId }) => [{ todoId, text: "Mine now" }],
  "todos.complete": ({ todoId }) => [{ todoId }],
  "todos.remove": ({ todoId }) => [{ todoId }],
  "schedules.list": () => [{}],
  "schedules.history": ({ scheduleId, word }) => [{ schedule: scheduleId }, { schedule: `News of ${word}` }],
  "schedules.update": ({ scheduleId, word }) => [
    { schedule: scheduleId, prompt: "Mine now" },
    { schedule: `News of ${word}`, prompt: "Mine now" },
  ],
  "schedules.pause": ({ scheduleId }) => [{ schedule: scheduleId }],
  "schedules.resume": ({ scheduleId }) => [{ schedule: scheduleId }],
  "schedules.run_now": ({ scheduleId }) => [{ schedule: scheduleId }],
  "schedules.cancel": ({ scheduleId }) => [{ schedule: scheduleId }],
  "routines.list": () => [{}],
  "routines.get": ({ routineId }) => [{ routineId }],
  "routines.update": ({ routineId }) => [{ routineId, ...EDIT }],
  "routines.pause": ({ routineId }) => [{ routineId, expectedVersion: 1 }],
  "routines.archive": ({ routineId }) => [{ routineId, expectedVersion: 1 }],
  "routines.run": ({ routineId }) => [{ routineId, operationKey: "run" }],
  "routines.history": ({ routineId }) => [{ routineId }],
  "routines.inspect": ({ runId }) => [{ runId }],
  "routines.cancel_run": ({ runId }) => [{ runId }],
  "routines.preview": ({ routineId }) => [{ routineId, operationKey: "preview" }],
  "routines.resume": ({ routineId }) => [{ routineId, expectedVersion: 1 }],
  "routines.undo": ({ routineId }) => [{ routineId, operationKey: "undo", revision: 1, expectedRevision: 1 }],
  "routines.reevaluate": ({ routineId }) => [{ routineId, expectedVersion: 1 }],
  "routines.revoke_grant": ({ runId }) => [{ runId }],
  "routines.resume_delivery": ({ routineId }) => [{ routineId, targetId: "t" }],
};

/** The rest, each with why no row of it is here: a new tool says which it is. */
const NO_ROW: Readonly<Record<string, readonly string[]>> = {
  "names nothing that is somebody's": [
    "agents.spawn",
    "apps.request_connect",
    "browser.create_session",
    "collect.daily",
    "fixture.capture",
    "fixture.echo",
    "http.request",
    "math.eval",
    "memory.propose",
    "news.search",
    "operator.ask_user",
    "pdf.render",
    "plan.update",
    "plugins.authoring_guide",
    "plugins.validate",
    "prices.quote",
    "reminders.create",
    "reports.generate",
    "sandbox.run",
    "schedules.create",
    "todos.add",
    "travel.flights_search",
    "weather.forecast",
    "web_fetch",
  ],
  "takes the chat it runs in, and no other": [
    "audio.speak",
    "findings.add",
    "findings.check",
    "findings.list",
    "fs.edit",
    "fs.glob",
    "fs.grep",
    "fs.list",
    "fs.read",
    "fs.write",
    "heartbeat.fetch",
    "heartbeat.propose",
    "heartbeat.report",
    "heartbeat.status",
    "messaging.create_event",
    "messaging.create_poll",
    "messaging.end_poll",
    "messaging.poll_results",
    "messaging.recent",
    "messaging.send",
    "reminders.spoken",
    "screen.pages",
  ],
  "reads or does what is the household's": [
    "display.ask",
    "display.prefer",
    "display.show",
    "ga4.report",
    "gcp.billing",
    "gsc.query",
    "messaging.channels",
    "projects.get",
    "reports.history",
    "skills.propose",
    "skills.read",
    "skills.search",
    "stripe.subscriptions",
  ],
  "is held to the chat's own session as browser.act is, and tells of a missing one as its first step's failure": ["browser.batch"],
  "is held to its person in a test of its own": [
    "agents.read_payload",
    "agents.reply",
    "agents.wait",
    "chats.ask",
    "chats.send",
    "devices.call",
    "devices.describe",
    "devices.read",
    "devices.set",
    "home.power",
    "home.set",
    "home.things",
    "messaging.send_to",
    "reach.list",
    "routines.add_target",
    "routines.create",
    "routines.retry_delivery",
    "routines.targets",
  ],
};

/** What somebody has, as their own page reads it. */
async function kept(asker: Asking, { approving, reviewing, sessionId, recordId, routineId, scheduleId, principalId }: Belongings) {
  const reads: readonly (readonly [string, Payload])[] = [
    ["tasks", { action: "list" }],
    ["tasks", { action: "transcript", taskId: approving }],
    ["tasks", { action: "transcript", taskId: reviewing }],
    ["approvals", { action: "list" }],
    ["approvals", { action: "history" }],
    ["approvals", { action: "needs" }],
    ["artifacts", { includeDecided: true }],
    ["chat-context", { action: "get", taskId: approving }],
    ["folder", { action: "files", taskId: approving }],
    ["browser", { action: "visits", sessionId }],
    ["permissions", { action: "grants" }],
    ["permissions", { action: "rules" }],
    ["memory", { action: "list" }],
    ["memory", { action: "get", recordId, reveal: true }],
    ["reminders", { action: "list" }],
    ["reminders", { action: "todos" }],
    ["schedules", { action: "list" }],
    ["schedules", { action: "show", scheduleId }],
    ["routines", { action: "revisions", principalId, routineId }],
    ["routines", { action: "history", principalId, routineId }],
    ["heartbeat", { action: "instructions" }],
    ["heartbeat", { action: "recent" }],
    ["ui-preferences", { action: "get" }],
  ];
  const answers: Record<string, unknown> = {};
  for (const [command, payload] of reads) {
    const answer = await asker.ask(command, payload);
    expect(answer, `${command} ${String(payload["action"])}: ${answer.error?.message ?? ""}`).toMatchObject({ ok: true });
    answers[`${command} ${JSON.stringify(payload)}`] = answer.result;
  }
  return answers;
}

async function home() {
  const household = await twoPeople(directories.create(), running);
  const { theirs, mine, admin, sam } = household;
  const { workspaceSettings } = household.runtime.store.asPort().repositories;
  const { revision, settings } = await workspaceSettings.get("default");
  const { lamp, roomName } = OF_ADMINS;
  await workspaceSettings.set({
    ...{ workspaceId: "default", expectedRevision: revision, actor: "operator", now: nowTimestamp() },
    settings: {
      ...settings,
      home: {
        rooms: [
          { id: "r1", name: roomName, whose: "operator" },
          { id: "r2", name: "Hall" },
        ],
        things: [
          { id: `matter:home/${lamp}`, kind: "light", room: roomName, name: "Lamp", has: [{ part: "1", is: "onOff" }] },
          { id: "matter:home/hall", kind: "light", room: "Hall", name: "Hall lamp", has: [{ part: "1", is: "onOff" }] },
        ],
      },
    },
  });
  return {
    household,
    admins: {
      ...theirs,
      ...OF_ADMINS,
      ...(await recordsOf(admin, household, "operator", theirs)),
      principalId: "operator",
      word: WORDS.operator,
    },
    sams: { ...mine, ...OF_NOBODY, ...(await recordsOf(sam, household, SAM, mine)), principalId: SAM, word: WORDS[SAM] },
  };
}

/** Every command a member may ask, aimed at `at` by `asker`: each that shows something of it, or tells it from nothing. */
async function wronglyAnswered(asker: Asking, at: Belongings): Promise<string[]> {
  const wrong: string[] = [];
  for (const [key, aim] of Object.entries(AIMED)) {
    const [command = "", action] = key.split(" ");
    for (const payload of aim(at)) {
      const request = { ...(action === undefined ? {} : { action }), ...payload };
      const said = `${key} ${JSON.stringify(payload)}`;
      const answer = await asker.ask(command, request);
      const absent = await asker.ask(command, absentIn(request, at) as Record<string, unknown>);
      const text = JSON.stringify(answer.result ?? {});
      // A request refused for its shape never reached what it is aimed at.
      if (answer.error?.code === "INVALID_INPUT" && !REFUSED_FOR_WHAT_IT_SAYS.has(key))
        wrong.push(`${said} is not a request: ${answer.error.message}`);
      const seen = marksOf(at).filter((mark) => text.includes(mark));
      if (seen.length > 0) wrong.push(`${said} shows ${seen.join(", ")}`);
      // Refused in the very words of something that is not there, or taken as the asker's own.
      if (answer.ok !== absent.ok || JSON.stringify(absentIn(answer.error, at)) !== JSON.stringify(absent.error))
        wrong.push(`${said} answers ${JSON.stringify(answer).slice(0, 300)}, and for nothing ${JSON.stringify(absent).slice(0, 300)}`);
    }
  }
  return wrong;
}

/** The household's rows in the database, by table; with `take`, the main admin's are made the household's first. */
function householdRows(directory: string, take = false): Readonly<Record<string, unknown[]>> {
  const database = new Database(join(directory, "tavi.sqlite"));
  try {
    const tables = database
      .prepare("SELECT m.name FROM sqlite_schema m JOIN pragma_table_info(m.name) c ON c.name = 'principal_id' WHERE m.type = 'table'")
      .pluck()
      .all() as string[];
    // Who the main admin is, and how they come in, stays theirs.
    const theirs = tables.filter((name) => !/people|sign_in|binding|password/u.test(name));
    if (take)
      for (const name of theirs) {
        const columns = database.pragma(`table_info(${name})`) as { name: string }[];
        // A memory is found by its scope, which says whose it is a second time.
        const scoped = columns.some((column) => column.name === "scope_key")
          ? ", scope_key = replace(scope_key, 'p=operator', 'p=' || @to)"
          : "";
        database
          .prepare(`UPDATE ${name} SET principal_id = @to${scoped} WHERE principal_id = 'operator'`)
          .run({ to: HOUSEHOLD_PRINCIPAL_ID });
      }
    return Object.fromEntries(
      theirs
        .map((name) => [name, database.prepare(`SELECT * FROM ${name} WHERE principal_id = ?`).all(HOUSEHOLD_PRINCIPAL_ID)] as const)
        .filter(([, rows]) => rows.length > 0),
    );
  } finally {
    database.close();
  }
}

describe("one person's page, aimed at another person's things", () => {
  it("has a request for every action a member may ask", () => {
    expect(Object.keys(AIMED).sort()).toEqual(memberActions());
  });

  it.each([
    ["a member", "sam", "admins"],
    ["the main admin", "admin", "sams"],
  ] as const)("reads and changes nothing, for %s", async (_who, asking, aimedAt) => {
    const { household, ...things } = await home();
    const at = things[aimedAt];
    const [asker, owner] = [household[asking], household[asking === "sam" ? "admin" : "sam"]];
    const before = await kept(owner, at);
    expect(await wronglyAnswered(asker, at)).toEqual([]);
    expect(await kept(owner, at)).toEqual(before);
  });

  it("reads and changes nothing of the household's either, for a member who does not ask for that by name", async () => {
    const { household, admins } = await home();
    const at = { ...admins, principalId: HOUSEHOLD_PRINCIPAL_ID };
    const { access, dataDirectory, devices, memory } = household.runtime;
    // The household acts here once a device answers as it.
    await devices.add("kitchen");
    await waitFor(() => access.actsIn("default", HOUSEHOLD_PRINCIPAL_ID));
    const before = householdRows(dataDirectory, true);
    expect(Object.keys(before)).toEqual(expect.arrayContaining(["tavi_tasks", "tavi_reminders", "tavi_schedules", "tavi_memory_records"]));
    const known = await memory.list({
      actor: { workspaceId: "default", principalId: HOUSEHOLD_PRINCIPAL_ID, caller: "test", authority: "operator" },
    });
    expect(JSON.stringify(known)).toContain(admins.recordId);
    expect(await wronglyAnswered(household.sam, at)).toEqual([]);
    expect(householdRows(dataDirectory)).toEqual(before);
  });
});

describe("a chat somebody was added to", () => {
  /** What takes a turn or stops one: asked once everything else was. */
  const MOVES = new Set(["reply", "abort", "tasks leave"]);

  it.each([
    ["by name", SAM],
    ["with everyone at home", EVERYONE_AT_HOME],
  ])("is read whole, and nothing else of its person's is, when they are added %s", async (_how, principalId) => {
    const { household, admins } = await home();
    const { approving } = admins;
    const { tasks } = household.repositories;
    await tasks.addMember({ taskId: approving, principalId, addedBy: "operator", addedAt: new Date().toISOString() });
    const before = await kept(household.admin, admins);
    // What the chat itself holds, with the word it was started with.
    const inTheChat = new Set([approving, admins.word, admins.sessionId, admins.noticeId, admins.grantId, admins.approvalId]);
    const elsewhere = marksOf(admins).filter((mark) => !inTheChat.has(mark));
    const wrong: string[] = [];
    const opened = new Set<string>();
    for (const [key, aim] of Object.entries(AIMED)) {
      if (MOVES.has(key)) continue;
      const [command = "", action] = key.split(" ");
      for (const payload of aim(admins)) {
        const request = { ...(action === undefined ? {} : { action }), ...payload };
        const said = `${key} ${JSON.stringify(payload)}`;
        const answer = await household.sam.ask(command, request);
        const text = JSON.stringify(answer.result ?? {});
        const open = openInSharedChat(command, request) || key === "tasks list" || key === "tasks sidebar";
        // A notice names the chat its news is from, which is not there for whoever reads it here.
        const hidden = [
          ...elsewhere.filter((mark) => mark !== admins.reviewing || !/^(tasks|chat-context export)/.test(key)),
          ...(open ? [] : inTheChat),
        ];
        const seen = hidden.filter((mark) => text.includes(mark));
        if (seen.length > 0) wrong.push(`${said} shows ${seen.join(", ")}`);
        if (JSON.stringify(payload) === JSON.stringify({ taskId: approving })) {
          if (answer.ok) opened.add(key);
          if (answer.ok !== openInSharedChat(command, request)) wrong.push(`${said} answers ${JSON.stringify(answer).slice(0, 300)}`);
          if (!answer.ok && answer.error?.code !== "NOT_AUTHORIZED") wrong.push(`${said} is refused with ${JSON.stringify(answer.error)}`);
        }
      }
    }
    expect(wrong).toEqual([]);
    expect([...opened].sort()).toEqual(
      expect.arrayContaining(["tasks transcript", "approvals needs", "chat-context export", "folder files", "subscribe"]),
    );
    expect(await kept(household.admin, admins)).toEqual(before);

    const stopped = await household.sam.ask("abort", { taskId: approving });
    expect(stopped.error?.code).not.toBe("NOT_FOUND");
  });

  it("keeps a turn of theirs to them: the chat's own person can answer nothing it waits for", async () => {
    const { household, admins } = await home();
    const { approving } = admins;
    const { tasks } = household.repositories;
    await household.admin.ask("approve", { taskId: approving, expectedSteps: 1, verdict: "reject" });
    await tasks.addMember({ taskId: approving, principalId: SAM, addedBy: "operator", addedAt: new Date().toISOString() });
    await household.sam.ask("reply", { taskId: approving, text: "browse for me", clientMessageId: "m-1" });
    await waitFor(async () => (await tasks.get(approving))?.turnPrincipalId === SAM && (await tasks.get(approving))?.status === "waiting");
    const answered: string[] = [];
    for (const [key, aim] of Object.entries(AIMED)) {
      const [command = "", action] = key.split(" ");
      for (const payload of aim(admins)) {
        const request = { ...(action === undefined ? {} : { action }), ...payload };
        if (!answersATurn(command, request) || (payload["taskId"] !== approving && payload["approvalId"] === undefined)) continue;
        answered.push(key);
        expect(await household.admin.ask(command, request), key).toMatchObject({
          ok: false,
          error: { i18n: { key: "error.task.onlyWhoAsked" } },
        });
      }
    }
    expect(new Set(answered)).toEqual(new Set(["approve", "approvals approve", "approvals reject", "tasks stop-handoff"]));
    // The terminal of the computer Tavi runs on is still everybody's.
    expect(await household.host.ask("approve", { taskId: approving, expectedSteps: 3, verdict: "reject" })).toMatchObject({ ok: true });
  });

  it("opens nothing beside it to somebody who names something in it", async () => {
    const { household, admins } = await home();
    const { approving, approvalId } = admins;
    const mine = async (action: string) => (await household.sam.ask("approvals", { action })).result;
    const before = await Promise.all(["list", "needs", "history"].map(mine));
    await household.repositories.tasks.addMember({
      taskId: approving,
      principalId: SAM,
      addedBy: "operator",
      addedAt: new Date().toISOString(),
    });
    for (const action of ["list", "needs", "history"])
      expect(await household.sam.ask("approvals", { action, approvalId })).toMatchObject({ ok: false, error: { code: "INVALID_INPUT" } });
    expect(await Promise.all(["list", "needs", "history"].map(mine))).toEqual(before);
  });

  it("is not there again for somebody taken out of it", async () => {
    const { household, admins } = await home();
    const { approving } = admins;
    const { tasks } = household.repositories;
    const read = () => household.sam.ask("tasks", { action: "transcript", taskId: approving });
    const never = await read();
    await tasks.addMember({ taskId: approving, principalId: SAM, addedBy: "operator", addedAt: new Date().toISOString() });
    expect(await read()).toMatchObject({ ok: true });
    expect(await tasks.removeMember(approving, SAM)).toBe(true);
    expect(await read()).toEqual(never);
    expect(JSON.stringify((await household.sam.ask("tasks", { action: "list" })).result)).not.toContain(approving);
  });
});

describe("one person's agent, aimed at another person's things", () => {
  it("has a call of every tool, or why it needs none", async () => {
    const { household } = await home();
    const registered = household.runtime.tools.list().map((tool) => tool.id);
    expect([...Object.keys(TOOLS), ...Object.values(NO_ROW).flat()].sort()).toEqual([...registered].sort());
  });

  it.each([
    ["a member's chat", "sam", "admins"],
    ["the main admin's chat", "admin", "sams"],
  ] as const)("reads and changes nothing, in %s", async (_whose, asking, aimedAt) => {
    const { household, ...things } = await home();
    const at = things[aimedAt];
    const own = things[aimedAt === "admins" ? "sams" : "admins"];
    const owner = household[asking === "sam" ? "admin" : "sam"];
    const { tools } = household.runtime;
    const context = { workspaceId: "default", principalId: own.principalId, runId: own.reviewing, caller: "test" };
    const call = async (id: string, input: Payload) => {
      const tool = tools.get(id);
      if (tool === undefined) return { unknown: id };
      let card: unknown;
      try {
        const signal = new AbortController().signal;
        // The card a person is shown before it runs is an answer too.
        card = await tool.assess?.(input, context);
        return {
          card,
          result: await tool.handler({ input, context, signal, taskId: own.reviewing, approvedBy: own.principalId, ...APPROVED }),
        };
      } catch (error) {
        return { card, refused: error instanceof Error ? error.message : String(error) };
      }
    };
    // What each tool remembers of the other's chat must not show in this one.
    const theirs = { ...context, principalId: at.principalId, runId: at.reviewing };
    await tools.get("schedules.list")?.handler({ input: {}, context: theirs, signal: new AbortController().signal });
    const before = await kept(owner, at);
    const wrong: string[] = [];
    for (const [id, aim] of Object.entries(TOOLS))
      for (const input of aim(at, own)) {
        const [answer, absent] = [await call(id, input), await call(id, absentIn(input, at) as Payload)];
        const said = `${id} ${JSON.stringify(input)}`;
        if ("unknown" in answer) wrong.push(`${id} is no tool`);
        if (/invalid argument|Invalid input|expected/i.test(answer.refused ?? ""))
          wrong.push(`${said} is not a call: ${answer.refused ?? ""}`);
        const text = JSON.stringify(absentIn(answer, at));
        if (text !== JSON.stringify(absentIn(absent, at)))
          wrong.push(`${said} answers ${JSON.stringify(answer).slice(0, 300)}, and for nothing ${JSON.stringify(absent).slice(0, 300)}`);
        // The card may say what was asked for, in the words it was asked in.
        const shown = JSON.stringify([answer.result, answer.card]);
        const asked = JSON.stringify(input);
        const seen = marksOf(at).filter((mark) => shown.includes(mark) && !asked.includes(mark));
        if (seen.length > 0) wrong.push(`${said} shows ${seen.join(", ")}`);
      }
    expect(wrong).toEqual([]);
    expect(await kept(owner, at)).toEqual(before);
  });
});
