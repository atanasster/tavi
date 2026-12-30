// @vitest-environment jsdom
import { act, useState } from "react";
import { afterEach, describe, expect, it } from "vitest";

import type { CanvasStore } from "../../../src/features/chat/store/types.js";
import type { Session } from "../../../src/features/shell/shell.js";
import { useChatNavigation } from "../../../src/features/shell/use-chat-navigation.js";
import { mountSettled as mount, unmountAll } from "../../support/dom.js";

afterEach(() => unmountAll());

/** The hook on a chat on screen, recording what each new chat is started from. */
async function navigation(first: string | null = "chat-1") {
  const started: { parent: string | undefined; options: unknown }[] = [];
  const sent: { prompt: string; extra: unknown }[] = [];
  let show: (taskId: string | undefined) => void = () => undefined;
  const store = {
    openTask: async () => undefined,
    newTask: (parent?: string, options?: unknown) => started.push({ parent, options }),
    submit: (prompt: string, extra?: unknown) => sent.push({ prompt, extra }),
  } as unknown as CanvasStore;
  let begun = 0;
  let nav: ReturnType<typeof useChatNavigation> | undefined;
  const Probe = () => {
    const [taskId, setTaskId] = useState<string | undefined>(first ?? undefined);
    show = setTaskId;
    nav = useChatNavigation({
      store,
      runs: [],
      route: "chat",
      view: "models",
      current: taskId === undefined ? undefined : ({ taskId } as Session),
      homeChat: false,
      navigate: () => undefined,
      turnTo: () => undefined,
      setDraft: () => undefined,
      setPanel: () => undefined,
      setSeededIdea: () => undefined,
      onBegin: () => void (begun += 1),
    });
    return null;
  };
  await mount(<Probe />);
  if (nav === undefined) throw new Error("the hook did not run");
  const now = () => nav as ReturnType<typeof useChatNavigation>;
  return { nav, now, started, sent, begun: () => begun, shows: async (taskId: string | undefined) => await act(async () => show(taskId)) };
}

describe("useChatNavigation", () => {
  it("starts a side chat of the chat on screen, and a fresh chat from no parent at all", async () => {
    const { nav, started, begun } = await navigation();
    await act(async () => nav.newSession());
    await act(async () => nav.newFreshSession());
    expect(started).toEqual([
      { parent: "chat-1", options: undefined },
      { parent: undefined, options: undefined },
    ]);
    // What was set up for a chat before them is not theirs.
    expect(begun()).toBe(2);
  });

  it("sends Welcome's question as the first message of a chat of its own, which is welcomed until another is begun", async () => {
    const { nav, now, started, sent } = await navigation(null);
    expect(now().welcomed).toBe(false);
    await act(async () => nav.askFromWelcome("/plan a soup"));
    expect(started).toEqual([{ parent: undefined, options: { own: true } }]);
    // The person's words, whatever they begin with: no plugin's command.
    expect(sent).toEqual([{ prompt: "/plan a soup", extra: { asPrompt: true, viewing: undefined } }]);
    expect(now().welcomed).toBe(true);
    await act(async () => now().newOwnSession());
    expect(now().welcomed).toBe(false);
  });

  it("only fills the box with an idea picked in Welcome", async () => {
    const { nav, now, sent } = await navigation(null);
    await act(async () => nav.tryFromWelcome("Help me plan my week.", undefined));
    expect(sent).toEqual([]);
    expect(now().composerSeed?.text).toBe("Help me plan my week.");
    expect(now().welcomed).toBe(true);
  });

  it("keeps to the chat that Welcome began, however another one or that one again comes on screen", async () => {
    const { nav, now, shows } = await navigation(null);
    await act(async () => nav.askFromWelcome("Plan a soup"));
    await shows("chat-first");
    expect(now().welcomed).toBe(true);
    // As Back does: the address alone changes.
    await shows("chat-other");
    expect(now().welcomed).toBe(false);
    await act(async () => now().followWithPanel("chat-third", "setup"));
    await shows("chat-third");
    expect(now().welcomed).toBe(false);
    await act(async () => now().select("chat-first"));
    await shows("chat-first");
    expect(now().welcomed).toBe(true);
  });

  it("is of no chat once another is opened before Welcome's had a message", async () => {
    const { nav, now, shows } = await navigation(null);
    await act(async () => nav.tryFromWelcome("Help me plan my week.", undefined));
    await act(async () => now().followWithPanel("chat-other", "activity"));
    await shows("chat-other");
    expect(now().welcomed).toBe(false);
  });
});
