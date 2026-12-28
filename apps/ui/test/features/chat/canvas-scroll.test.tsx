// @vitest-environment jsdom
import { initialRunState } from "@tavi/client/browser";
import type { ChatNotice } from "@tavi/contracts";
import { act } from "react";
import { describe, expect, it } from "vitest";

import { Canvas } from "../../../src/features/chat/Canvas.js";
import type { CanvasRun, CanvasState } from "../../../src/features/chat/store/types.js";
import { sessionsOf } from "../../../src/features/shell/shell.js";
import { TURN_GAP } from "../../../src/hooks/scroll.js";
import { button, click, mount, rerender } from "../../support/dom.js";
import { InWorkspace } from "../../support/workspace.js";

/**
 * A card posted into the chat — a `/remember`'s **Saved**, a side chat's result — is something new to read, as a
 * turn's answer is: a reader following the chat is taken to it rather than left above the fold.
 */

const noop = () => undefined;
const run = (id: string, prompt: string): CanvasRun => ({
  id,
  prompt,
  run: { ...initialRunState({ taskId: "task-1" }), status: "completed" },
  roundCalls: {},
  deciding: undefined,
  aborting: false,
  seq: 1,
});
const notice = (noticeId: string): ChatNotice => ({
  noticeId,
  taskId: "task-1",
  kind: "side-chat-settled",
  title: `Side chat ${noticeId} finished`,
  summary: "",
  afterSeq: 1,
  createdAt: "2026-11-03T08:00:00.000Z",
});

describe("the chat follows a card posted into it", () => {
  it("scrolls to a new notice card while the reader follows the chat", async () => {
    const state: CanvasState = { connection: "ready", runs: [run("saved-task-1-1", "first")] };
    const session = sessionsOf(state.runs).at(-1);
    const view = (notices: readonly ChatNotice[]) => (
      <InWorkspace>
        <Canvas state={state} session={session} notices={notices} onSubmit={noop} onDecide={noop} onAbort={noop} onExpand={noop} />
      </InWorkspace>
    );
    const host = await mount(view([]));
    const runs = host.querySelector<HTMLDivElement>(".runs");
    if (runs === null) throw new Error("no scroller");
    Object.defineProperty(runs, "scrollHeight", { value: 900, configurable: true });
    Object.defineProperty(runs, "clientHeight", { value: 400, configurable: true });
    await rerender(view([notice("n-1")]));
    expect(host.textContent).toContain("Side chat n-1 finished");
    expect(runs.scrollTop).toBe(900);
  });

  it("brings the message just sent into view, and offers the latest once the answer runs past the fold", async () => {
    const earlier = run("saved-task-1-1", "first");
    const { seq: _saved, ...unsaved } = run("op-2", "second");
    const sent: CanvasRun = { ...unsaved, run: { ...initialRunState({ taskId: "task-1" }), status: "running" } };
    const view = (runs: readonly CanvasRun[]) => {
      const state: CanvasState = { connection: "ready", runs: [...runs] };
      return (
        <InWorkspace>
          <Canvas state={state} session={sessionsOf(state.runs).at(-1)} onSubmit={noop} onDecide={noop} onAbort={noop} onExpand={noop} />
        </InWorkspace>
      );
    };
    const host = await mount(view([earlier]));
    const runs = host.querySelector<HTMLDivElement>(".runs");
    if (runs === null) throw new Error("no scroller");
    Object.defineProperty(runs, "scrollHeight", { value: 3000, configurable: true });
    Object.defineProperty(runs, "clientHeight", { value: 400, configurable: true });
    await rerender(view([earlier, sent]));
    const message = host.querySelector<HTMLElement>('[data-run="op-2"]');
    if (message === null) throw new Error("no message");
    message.getBoundingClientRect = () => ({ top: 1000 - runs.scrollTop }) as DOMRect;
    expect(button(host, "Jump to latest")).toBeUndefined();
    const answered: CanvasRun = {
      ...sent,
      run: { ...sent.run, transcript: [{ kind: "text", key: "t", attemptId: "a", blockId: "b", text: "a long answer" }] },
    };
    await rerender(view([earlier, answered]));
    expect(runs.scrollTop).toBe(1000 - TURN_GAP);
    const jump = button(host, "Jump to latest");
    await click(jump);
    expect(runs.scrollTop).toBe(3000);
    expect(button(host, "Jump to latest")).toBeUndefined();
  });
});

describe("the chat's other views are read from their top", () => {
  /** The canvas on the transcript, or on `pane` with `lines` to read. */
  const view = (pane?: string, lines = 1, taskId = "task-1") => {
    const shown = run(`saved-${taskId}-1`, "first");
    const state: CanvasState = { connection: "ready", runs: [{ ...shown, run: { ...shown.run, taskId } }] };
    return (
      <InWorkspace>
        <Canvas
          state={state}
          session={sessionsOf(state.runs).at(-1)}
          pane={pane}
          content={pane === undefined ? undefined : Array.from({ length: lines }, (_, line) => <p key={line}>{`${pane} ${line}`}</p>)}
          onSubmit={noop}
          onDecide={noop}
          onAbort={noop}
          onExpand={noop}
        />
      </InWorkspace>
    );
  };
  const scroller = async () => {
    const host = await mount(view());
    const runs = host.querySelector<HTMLDivElement>(".runs");
    if (runs === null) throw new Error("no scroller");
    Object.defineProperty(runs, "scrollHeight", { value: 2000, configurable: true });
    Object.defineProperty(runs, "clientHeight", { value: 400, configurable: true });
    return runs;
  };
  const scrollTo = async (runs: HTMLElement, top: number) => {
    runs.scrollTop = top;
    await act(async () => runs.dispatchEvent(new Event("scroll")));
  };

  it("opens each at its top, and what grows it moves nothing", async () => {
    const runs = await scroller();
    await scrollTo(runs, 1600);
    await rerender(view("trajectory"));
    expect(runs.scrollTop).toBe(0);
    // A call opened in it adds its details: the end is not what is being read.
    await rerender(view("trajectory", 3));
    await act(async () => undefined);
    expect(runs.scrollTop).toBe(0);
    await scrollTo(runs, 300);
    await rerender(view("agents"));
    expect(runs.scrollTop).toBe(0);
    // Followed before: at the end again.
    await rerender(view());
    expect(runs.scrollTop).toBe(2000);
  });

  it("starts another chat's at its top too", async () => {
    const runs = await scroller();
    await rerender(view("trajectory"));
    await scrollTo(runs, 300);
    await rerender(view("trajectory", 1, "task-2"));
    expect(runs.scrollTop).toBe(0);
    await rerender(view(undefined, 1, "task-2"));
    expect(runs.scrollTop).toBe(2000);
  });

  it("goes back to where the reader was in the transcript", async () => {
    const runs = await scroller();
    await scrollTo(runs, 1600);
    await scrollTo(runs, 700);
    await rerender(view("trajectory"));
    await scrollTo(runs, 250);
    await rerender(view());
    expect(runs.scrollTop).toBe(700);
  });
});
