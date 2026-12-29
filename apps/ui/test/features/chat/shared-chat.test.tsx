// @vitest-environment jsdom
import { initialRunState, type RunState } from "@tavi/client/browser";
import { EVERYONE_AT_HOME, type TaskListRow } from "@tavi/contracts";
import type { ReactNode } from "react";
import { act, useState } from "react";
import { beforeAll, describe, expect, it } from "vitest";

import { FILES_ONLY_PROMPT } from "../../../src/features/chat/attachments.js";
import { Canvas, turnFacts } from "../../../src/features/chat/Canvas.js";
import { ShareChat } from "../../../src/features/chat/ShareChat.js";
import { askerOf, isShareable, waitsForOther } from "../../../src/features/chat/shared-chat.js";
import { messagesOf } from "../../../src/features/chat/store/record.js";
import type { CanvasRun, CanvasState, CanvasStore } from "../../../src/features/chat/store/types.js";
import { SessionDirectory } from "../../../src/features/sessions/SessionDirectory.js";
import { directoryLayout } from "../../../src/features/sessions/sessions.js";
import { AtHomeProvider, useAtHomeValue, type AtHome } from "../../../src/features/shell/AtHome.js";
import { announcementOf } from "../../../src/features/shell/a11y.js";
import { needsCount, sessionsOf, shellState } from "../../../src/features/shell/shell.js";
import { WorkspaceProvider } from "../../../src/features/shell/Workspace.js";
import type { SettingsClient } from "../../../src/lib/ipc.js";
import { button, clickSettled, mountSettled, settle, unmountAll } from "../../support/dom.js";
import { taskRow } from "../../support/rows.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** A chat others at home are in: who sees what of it, and what each of them can do there. */

const MAYA = "operator";
const SAM = "p-sam";
const LEO = "p-leo";
const NAMES: Readonly<Record<string, string>> = { [MAYA]: "Maya", [SAM]: "Sam", [LEO]: "Leo" };
const homeOf = (me: string, others = Object.keys(NAMES).filter((id) => id !== me)): AtHome => ({
  me,
  others: others.map((principalId) => ({ principalId, name: NAMES[principalId] ?? "" })),
  nameOf: (principalId) => NAMES[principalId] ?? "Someone",
  reload: () => undefined,
});

/** The page as `me` reads it, whose requests are kept and answered by `refuse` or as done. */
function pageOf(me: string, refuse?: string) {
  const asked: unknown[] = [];
  const client: SettingsClient = {
    request: (_command, payload) => {
      asked.push(payload);
      return Promise.resolve(
        refuse === undefined ? { ok: true, result: { people: [] } } : { ok: false, error: { code: "CONFLICT", message: refuse } },
      );
    },
  };
  const on = (node: ReactNode, home: AtHome | "alone" = homeOf(me)) => (
    <WorkspaceProvider client={client} workspaceId="default" timeZone="UTC" admin={me === MAYA} person={me}>
      <AtHomeProvider value={home === "alone" ? undefined : home}>{node}</AtHomeProvider>
    </WorkspaceProvider>
  );
  return { asked, on };
}

const chat = (extra: Partial<TaskListRow> = {}): TaskListRow => taskRow("task-1", "The trip", { principalId: MAYA, ...extra });
const noop = (): undefined => undefined;

/** The panel, opened, and what it asked and said. */
async function panel(me: string, row: TaskListRow, refuse?: string) {
  const { asked, on } = pageOf(me, refuse);
  const told: string[] = [];
  await mountSettled(on(<ShareChat row={row} onChanged={() => told.push("changed")} onLeft={() => told.push("left")} />));
  await clickSettled(document.querySelector(".share-chat"));
  const box = () => document.querySelector<HTMLElement>(".share-panel");
  const tick = async (name: string) =>
    await clickSettled(
      [...(box()?.querySelectorAll("label") ?? [])].find((label) => label.textContent?.endsWith(name))?.querySelector("input"),
    );
  const press = async (text: string) => await clickSettled(button(document.body, text));
  return { asked, told, box, tick, press };
}

describe("the share panel", () => {
  // Its own chunk: here before a click asks for it.
  beforeAll(async () => void (await import("../../../src/features/chat/SharePanel.js")));

  it("adds people only once its person agreed that they will see everything", async () => {
    const { asked, told, box, tick, press } = await panel(MAYA, chat());
    expect(box()?.textContent).toContain("Tavi leaves everyone's private memory out");
    await tick("Sam");
    await tick("Leo");
    expect(asked).toEqual([]);
    expect(box()?.textContent).toContain("Sam and Leo will see everything already in this chat.");
    // What the button agrees to is read with it.
    const described = button(document.body, "Share it")?.getAttribute("aria-describedby") ?? "";
    expect(document.getElementById(described)?.textContent).toBe("Sam and Leo will see everything already in this chat.");
    await press("Share it");
    expect(asked).toEqual([{ action: "share", with: [SAM, LEO], taskId: "task-1" }]);
    expect(told).toEqual(["changed"]);
    expect(box()).toBeNull();
  });

  it("takes people out, and stops sharing", async () => {
    const shared = chat({ members: [SAM, LEO] });
    const first = await panel(MAYA, shared);
    await first.tick("Sam");
    expect(first.box()?.textContent).toContain("Sam will no longer see this chat.");
    await first.press("Save");
    expect(first.asked).toEqual([{ action: "unshare", from: [SAM], taskId: "task-1" }]);
    await clickSettled(document.querySelector(".share-chat"));
    await first.press("Stop sharing");
    expect(first.asked.at(-1)).toEqual({ action: "unshare", taskId: "task-1" });
  });

  it("shares with everyone at home, now and later", async () => {
    const { asked, box, tick, press } = await panel(MAYA, chat());
    await tick("Everyone at home");
    expect(box()?.textContent).toContain("Everyone at home, now and later, will see everything already in this chat.");
    // Nobody is left to add one by one.
    expect([...(box()?.querySelectorAll("input") ?? [])].map((input) => [input.checked, input.disabled])).toEqual([
      [true, false],
      [true, true],
      [true, true],
    ]);
    await press("Share it");
    expect(asked).toEqual([{ action: "share", with: [EVERYONE_AT_HOME], taskId: "task-1" }]);
  });

  it("shows somebody it was shared with who is in it, and lets them leave", async () => {
    const { asked, told, box, press } = await panel(SAM, chat({ members: [SAM, LEO] }));
    expect(box()?.querySelectorAll("input")).toHaveLength(0);
    expect([...(box()?.querySelectorAll(".share-person") ?? [])].map((person) => person.textContent)).toEqual([
      expect.stringMatching(/Maya.*Started it$/),
      expect.stringMatching(/Leo$/),
    ]);
    await press("Leave this chat");
    expect(asked).toEqual([{ action: "leave", taskId: "task-1" }]);
    expect(told).toEqual(["changed", "left"]);
  });

  it("offers nobody to leave a chat they are in as everyone at home is, and says why a change was refused", async () => {
    const everyone = await panel(SAM, chat({ members: [EVERYONE_AT_HOME] }));
    expect(button(document.body, "Leave this chat")).toBeUndefined();
    expect(everyone.box()?.textContent).toContain("Everyone at home");
    unmountAll();
    const refused = await panel(MAYA, chat(), "Wait for the turn to end.");
    await refused.tick("Sam");
    await refused.press("Share it");
    expect(refused.box()?.textContent).toContain("Wait for the turn to end.");
  });

  it("is not there for one person alone, nor on a chat that cannot be shared", async () => {
    const { on } = pageOf(MAYA);
    const share = (row: TaskListRow) => <ShareChat row={row} onChanged={noop} onLeft={noop} />;
    expect((await mountSettled(on(share(chat()), "alone"))).innerHTML).toBe("");
    expect((await mountSettled(on(share(chat()), homeOf(MAYA, [])))).innerHTML).toBe("");
    for (const row of [chat({ chatKind: "home" }), chat({ chatKind: "run" }), chat({ origin: "messaging" }), chat({ principalId: SAM })]) {
      expect(isShareable(row, MAYA)).toBe(false);
      expect((await mountSettled(on(share(row)))).innerHTML).toBe("");
    }
  });
});

const PENDING: Partial<RunState> = {
  taskId: "task-1",
  status: "awaiting_approval",
  pending: [
    {
      steps: 1,
      expected: 1,
      requests: [{ callId: "c1", toolName: "mail.send", summary: "Send the plan", input: {}, approvalId: "a1" }],
    },
  ] as unknown as RunState["pending"],
};
const run = (id: string, prompt: string, extra: Partial<CanvasRun> = {}, state: Partial<RunState> = {}): CanvasRun => ({
  id,
  prompt,
  run: { ...initialRunState({ taskId: "task-1" }), status: "completed", ...state } as RunState,
  roundCalls: {},
  deciding: undefined,
  aborting: false,
  ...extra,
});
const stateOf = (runs: readonly CanvasRun[], row: TaskListRow): CanvasState =>
  ({
    connection: "ready",
    runs,
    directory: { rows: [row], needs: [], loading: false, observedNeeds: 0 },
  }) as unknown as CanvasState;
const sessionsAs = (state: CanvasState, me: string) => shellState(state, undefined, "default", me).sessions;
const turns = [run("r1", "Rome or Paris?", { restored: true }), run("r2", "Paris!", { restored: true, askedBy: SAM }, PENDING)];

describe("turns in a shared chat", () => {
  const drawn = async (me: string, row: TaskListRow, runs: readonly CanvasRun[] = turns) => {
    // As the store routes the next message: behind a turn that waits, for whoever did not send it.
    const state: CanvasState = { ...stateOf(runs, row), next: { kind: "queue", taskId: "task-1" } };
    const { on } = pageOf(me);
    return await mountSettled(
      on(<Canvas state={state} session={sessionsAs(state, me).at(-1)} onSubmit={noop} onDecide={noop} onAbort={noop} onExpand={noop} />),
    );
  };
  const senders = (host: HTMLElement) =>
    [...host.querySelectorAll(".user-message .message-heading")].map((heading) => heading.lastChild?.textContent);

  it("say who sent each, and one that waits is for its sender alone to decide", async () => {
    const row = chat({ members: [SAM], status: "input-required", waitsFor: SAM });
    const mayas = await drawn(MAYA, row);
    expect(senders(mayas)).toEqual(["Maya", "Sam"]);
    expect(mayas.querySelector(".waits-for-them")?.textContent).toContain("Waiting for Sam");
    expect(mayas.querySelector(".waits-for-them")?.querySelector("button")).toBeNull();
    expect(button(mayas, "Approve once")).toBeUndefined();
    expect(mayas.querySelector("textarea")?.placeholder).toBe("Queue a message for after Sam's turn…");
    expect(mayas.textContent).toContain("Shared with Sam. Started by you.");
    const sams = await drawn(SAM, chat({ members: [SAM], status: "input-required", needs: ["approval"] }));
    expect(sams.querySelector(".waits-for-them")).toBeNull();
    expect(sams.querySelector(".round button")).not.toBeNull();
    expect(sams.textContent).toContain("Shared with you. Started by Maya.");
  });

  it("say whose files they are when nothing else was sent, and that a message kept for later goes after whose turn", async () => {
    const files = run("r1", FILES_ONLY_PROMPT, { restored: true, askedBy: SAM, fileNames: ["plan.pdf"] });
    const held = run("r3", "and me", { queued: true, continues: "task-1", steering: "held" }, { status: "idle" });
    const host = await drawn(MAYA, chat({ members: [SAM] }), [files, run("r2", "go", { askedBy: SAM }, { status: "running" }), held]);
    expect([...host.querySelectorAll(".visually-hidden")].some((said) => said.textContent?.startsWith("Sam"))).toBe(true);
    expect(host.textContent).toContain("Queued: sends after Sam's turn.");
    expect(button(host, "Send now")).toBeUndefined();
    expect(button(host, "Cancel")).toBeUndefined();
  });

  it("name nobody in a chat of one's own, and still name who wrote before in one shared no longer", async () => {
    expect(senders(await drawn(MAYA, chat(), [run("r1", "hello", { restored: true }), run("r2", "again")]))).toEqual([]);
    expect(senders(await drawn(MAYA, chat(), [run("r1", "Paris!", { restored: true, askedBy: SAM }), run("r2", "again")]))).toEqual([
      "Sam",
    ]);
  });

  it("name the device that one was said to, whoever stood there, shared or not", async () => {
    const said = run("r1", "How many beans?", { restored: true, device: "Kitchen speaker" });
    expect(senders(await drawn(MAYA, chat(), [said, run("r2", "again")]))).toEqual(["Kitchen speaker"]);
    expect(senders(await drawn(MAYA, chat({ members: [SAM] }), [said, run("r2", "Paris!", { restored: true, askedBy: SAM })]))).toEqual([
      "Kitchen speaker",
      "Sam",
    ]);
  });

  it("are their sender's: kept, read back, or sent from here", () => {
    const row = chat({ members: [SAM] });
    expect(askerOf(run("r", "x"), row, SAM)).toBe(SAM);
    expect(askerOf(run("r", "x", { restored: true }), row, SAM)).toBe(MAYA);
    expect(askerOf(run("r", "x", { restored: true, askedBy: LEO }), row, SAM)).toBe(LEO);
    expect(waitsForOther(run("r", "x", { askedBy: SAM }, PENDING), row, MAYA)).toBe(SAM);
    expect(waitsForOther(run("r", "x", { askedBy: SAM }, PENDING), row, SAM)).toBeUndefined();
    expect(waitsForOther(run("r", "x", { askedBy: SAM }), row, MAYA)).toBeUndefined();
    // One not read back yet is whose the chat list says.
    expect(waitsForOther(run("r", "", { restored: true }, PENDING), { ...row, waitsFor: LEO }, MAYA)).toBe(LEO);
  });

  it("say which device they were said to, as they are read back", () => {
    const admissions = [
      { state: "committed", intent: { prompt: "Rome?" }, device: "Hall" },
      { state: "committed", intent: { prompt: "Paris!" } },
    ];
    expect(messagesOf({ admissions } as never).map(({ device }) => device)).toEqual(["Hall", undefined]);
  });

  it("take no message of anybody else's while they run, and need nobody else", () => {
    const queued = run("r3", "and me", { queued: true, continues: "task-1" }, {});
    const running = run("r2", "go", { askedBy: SAM }, { status: "running" });
    expect(turnFacts([running, queued]).steerable).toEqual([false, true]);
    expect(turnFacts([running, queued], new Map([["task-1", SAM]])).steerable).toEqual([false, false]);
    const state = stateOf(turns, chat({ members: [SAM], waitsFor: SAM }));
    const sessions = sessionsAs(state, MAYA);
    expect([needsCount(sessions), needsCount(sessionsAs(state, SAM))]).toEqual([0, 1]);
    expect(needsCount(sessionsOf(turns))).toBe(1);
    expect(announcementOf({ state, current: sessions.at(-1), needs: 0, waitsFor: "Sam" })).toContain("Waiting for Sam.");
  });
});

describe("the people at home", () => {
  it("are read once, and again when the reader comes back to the chats or asks who can be added", async () => {
    let people = [
      { principalId: MAYA, name: "Maya" },
      { principalId: LEO, name: "Leo", away: true },
    ];
    const asked: unknown[] = [];
    const client: SettingsClient = {
      request: (_command, payload) => {
        asked.push(payload);
        return Promise.resolve({ ok: true, result: { action: "members", people } });
      },
    };
    let home: AtHome | undefined;
    const Reads = ({
      me,
      shown,
      rows,
    }: {
      readonly me: string | undefined;
      readonly shown: boolean;
      readonly rows: readonly TaskListRow[];
    }) => {
      home = useAtHomeValue({ client, me, shown, rows, current: undefined });
      return null;
    };
    await mountSettled(<Reads me={undefined} shown rows={[]} />);
    expect([asked.length, home]).toEqual([0, undefined]);
    unmountAll();
    let root: (node: ReactNode) => Promise<void> = async () => undefined;
    const Page = () => {
      const [node, setNode] = useState<ReactNode>(<Reads me={MAYA} shown rows={[]} />);
      root = async (next) => {
        await act(async () => setNode(next));
        await settle();
      };
      return node;
    };
    await mountSettled(<Page />);
    const withLeo = [chat({ members: [LEO] })];
    await root(<Reads me={MAYA} shown rows={withLeo} />);
    // Leo has no account any more: named, and nobody to share with.
    expect([asked.length, home?.nameOf(LEO), home?.others]).toEqual([1, "Leo", []]);
    people = [...people, { principalId: SAM, name: "Sam" }];
    await root(<Reads me={MAYA} shown={false} rows={withLeo} />);
    expect(asked).toHaveLength(1);
    await root(<Reads me={MAYA} shown rows={withLeo} />);
    expect([asked.length, home?.others.map(({ name }) => name)]).toEqual([2, ["Sam"]]);
    await act(async () => home?.reload());
    await settle();
    expect(asked).toHaveLength(3);
  });
});

describe("shared chats in the sidebar", () => {
  const rows = [
    chat({ taskId: "home", title: "Home", chatKind: "home" }),
    chat({ taskId: "mine", title: "Mine" }),
    chat({ taskId: "with-sam", title: "With Sam", members: [SAM] }),
    chat({ taskId: "leos", title: "Leo's", principalId: LEO, members: [EVERYONE_AT_HOME], parentChatId: "mine" }),
    chat({ taskId: "asks-me", title: "Asks me", members: [SAM], status: "input-required", needs: ["approval"] }),
  ];

  it("are listed after Home, but for one that needs the reader", () => {
    const { sections } = directoryLayout(rows, true, "UTC", MAYA);
    expect(sections.slice(0, 2).map((section) => [section.label, section.rows.map((row) => row.taskId)])).toEqual([
      ["Home", ["home"]],
      ["Shared", ["with-sam", "leos"]],
    ]);
    expect(sections.find((section) => section.rows.some((row) => row.taskId === "asks-me"))?.label).toBe("Needs you");
    expect(directoryLayout([rows[1] as TaskListRow], true, "UTC", MAYA).sections.some((section) => section.label === "Shared")).toBe(false);
  });

  it("show who else is in them, and Home that it is only the reader's", async () => {
    const { on } = pageOf(MAYA);
    const store = { loadSessions: async () => undefined } as unknown as CanvasStore;
    // Where the speaker of Tavi's own computer talks, which every admin reads.
    const everyones = taskRow("everyones", "Home", { principalId: "household", chatKind: "home", titleSource: "home" });
    const state = {
      ...stateOf([], chat()),
      homeOn: true,
      directory: { rows: [...rows, everyones], needs: [], loading: false, observedNeeds: 0 },
    };
    const host = await mountSettled(
      on(
        <SessionDirectory
          state={state as unknown as CanvasState}
          store={store}
          homeChat
          principal={MAYA}
          selected={undefined}
          onSelect={noop}
          onNew={noop}
          onCollapse={noop}
        />,
      ),
    );
    await act(async () => undefined);
    const rowOf = (title: string) =>
      [...host.querySelectorAll<HTMLElement>(".session")].find((row) => row.querySelector(".session-title")?.textContent?.includes(title));
    expect(rowOf("Home for everyone")?.textContent).not.toContain("Only you");
    expect(rowOf("Home")?.textContent).toContain("Only you");
    expect(rowOf("Mine")?.querySelector(".people-initials")).toBeNull();
    expect(rowOf("With Sam")?.querySelector(".people-initials")?.getAttribute("aria-label")).toBe("Sam");
    expect(rowOf("Leo's")?.querySelector(".people-initials")?.getAttribute("aria-label")).toBe("Everyone at home");
  });
});
