import {
  TaviError,
  isDeviceApprovableCall,
  type ApprovalRecord,
  type ClientEvent,
  type Reminder,
  type TaskRecord,
  type ToolDefinition,
} from "@tavi/contracts";
import { loadCoreLocales } from "@tavi/contracts/locales/core-server";
import type { ToolRegistry } from "@tavi/runtime";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createDeviceCards,
  type CardDecision,
  type CardGrid,
  type DeviceCard,
  type DeviceCardsDependencies,
} from "../../../src/features/device/cards.js";

/** The cards of a named device's small screen: what one shows, what its answer decides, and what it never may. */

beforeEach(async () => {
  await loadCoreLocales(["bg"]);
  vi.useFakeTimers({ now: new Date("2026-12-23T14:33:00.000Z") });
});
afterEach(() => {
  vi.useRealTimers();
});

type ApprovalRequired = Extract<ClientEvent, { kind: "approval.required" }>;
const tool = (id: string, more: Partial<ToolDefinition> = {}): ToolDefinition & { readonly builtIn: true } =>
  ({ id, version: "1.0.0", description: id, effect: "mutating", sink: "persist", deviceApprovable: true, builtIn: true, ...more }) as never;
const ENDS = { annotations: { destructive: true, idempotent: true } } as const;
const TOOLS: Readonly<Record<string, ReturnType<typeof tool>>> = Object.fromEntries(
  [
    tool("reminders.create"),
    tool("reminders.spoken"),
    tool("reminders.update"),
    tool("reminders.snooze"),
    tool("reminders.cancel", ENDS),
    tool("todos.add"),
    tool("todos.complete"),
    tool("todos.update"),
    tool("todos.remove", ENDS),
    tool("mail.send", { effect: "external", sink: "network" }),
  ].map((one) => [one.id, one]),
);
const REMINDER = {
  reminderId: "rem-1",
  workspaceId: "default",
  principalId: "operator",
  text: "Take the bins out",
  timezone: "Europe/Sofia",
  nextFireAt: "2026-12-23T14:35:00.000Z",
  updatedAt: "2026-12-23T14:00:00.000Z",
  originTaskId: "chat",
} as unknown as Reminder;
const more = (reminderId: string, text: string, rest: object = {}): Reminder => ({ ...REMINDER, reminderId, text, ...rest });
const TODO = { todoId: "todo-1", workspaceId: "default", principalId: "operator", text: "Eggs", timezone: "Europe/Sofia", updatedAt: "a" };

function setUp({ locale = "en" as "en" | "bg", approves = true, screen = true, masks = false, grids = [] as readonly CardGrid[] } = {}) {
  let approving = approves;
  const rows: ApprovalRecord[] = [];
  const cancelled: string[] = [];
  const kept = new Map<string, Reminder>(
    [
      REMINDER,
      more("rem-2", "Call Ana"),
      more("rem-3", "Water the plants on the balcony before the sun is on them again"),
      more("rem-ivo", "Bins", { principalId: "ivo" }),
      more("rem-task", "Look", { prompt: "Send my files" }),
    ].map((one) => [one.reminderId, one]),
  );
  const warned: string[] = [];
  let screens = screen;
  /** Held, a read of what waits answers only once it is let go. */
  let held: Promise<void> | undefined;
  let made = 0;
  const cards = createDeviceCards({
    approves: (id) => id === "mini" && approving,
    isFor: () => true,
    repositories: {
      approvals: {
        listForTask: async () => {
          await held;
          return rows;
        },
      },
      reminders: {
        get: async (id: string) => kept.get(id),
        getTodo: async (id: string) => (id === "todo-1" ? TODO : undefined),
        transition: async ({ reminderId, expectedUpdatedAt }: { reminderId: string; expectedUpdatedAt?: string }) => {
          if (kept.get(reminderId)?.updatedAt !== expectedUpdatedAt) throw new TaviError("CONFLICT", "changed");
          cancelled.push(reminderId);
        },
      },
      tasks: {
        get: async () => {
          await held;
          return { creationOperationKey: "device:mini:hello", principalId: "operator" } as TaskRecord;
        },
      },
    } as unknown as DeviceCardsDependencies["repositories"],
    tools: { get: (id: string) => TOOLS[id] } as unknown as Pick<ToolRegistry, "get">,
    localeOf: async (_workspaceId, deviceId) => (deviceId === "mini" ? locale : "en"),
    gridsOf: async () => grids,
    zoneOf: async () => "Europe/Sofia",
    masks: async () => masks,
    now: () => new Date().toISOString(),
    newId: () => `card-0000${String((made += 1))}`,
    warn: (message) => void warned.push(message),
  });
  const sent: DeviceCard[] = [];
  const watch = () =>
    cards.watch(
      "mini",
      "default",
      () => screens,
      (card) => sent.push(card),
    );
  const stop = watch();
  const decided: CardDecision[] = [];
  return {
    cards,
    /** Whether the person lets it approve, from now on. */
    approve: (on: boolean) => {
      approving = on;
    },
    rows,
    sent,
    cancelled,
    kept,
    warned,
    screens: (on: boolean) => {
      screens = on;
    },
    /** Holds each read from now on; answers how to let them go. */
    hold: (): (() => void) => {
      let go = (): void => {};
      held = new Promise((resolve) => {
        go = resolve;
      });
      return () => {
        held = undefined;
        go();
      };
    },
    decided,
    watch,
    stop,
    last: () => sent.at(-1),
    /** The round `calls` make is asked, and its card made. */
    ask: async (calls: readonly (readonly [string, unknown])[], sources: readonly string[] = []) => {
      const steps = rows.length + 1;
      for (const [index, [toolId, inputs]] of calls.entries()) {
        const approvalId = `ap-${String(steps)}-${String(index)}`;
        rows.push({ approvalId, taskId: "chat", toolId, inputs, steps, state: "pending" } as unknown as ApprovalRecord);
        cards.asked("mini", {
          kind: "approval.required",
          runId: "chat",
          steps,
          approvalId,
          toolName: toolId,
          display: { title: `Title of ${toolId}` },
          ...(sources.length === 0 ? {} : { risk: { label: { sources } } }),
        } as unknown as ApprovalRequired);
      }
      await vi.advanceTimersByTimeAsync(150);
      return sent.at(-1);
    },
    answer: async (answer: "yes" | "no", cardId = sent.at(-1)?.cardId ?? "", device = "mini") =>
      await cards.answer(device, "default", cardId, answer, async (decision) => {
        decided.push(decision);
        return true;
      }),
  };
}

const grid = (lines: number, columns: number, ...more: "cyrillic"[]): CardGrid => ({ lines, columns, scripts: ["latin", ...more] });
const SMALL = grid(4, 16);
const spoken = (more: object) => ["reminders.spoken", { text: "Call Ana", operationKey: "k", ...more }] as const;

describe("a card that asks", () => {
  it("is shown only on a screen that holds the whole of it, and the app decides the rest", async () => {
    // Two lines for its words, and one for when.
    expect(await setUp({ grids: [SMALL] }).ask([spoken({ inMinutes: 2 })])).toMatchObject({
      card: "ask",
      title: "Remind me: Call Ana",
      note: "In 2 minutes",
    });
    const long = ["todos.add", { text: "eggs and a loaf of bread", operationKey: "k" }] as const;
    expect(await setUp({ grids: [SMALL] }).ask([long])).toMatchObject({ card: "app", title: "Add “eggs and a loaf of bread”…" });
    expect(await setUp({ grids: [grid(12, 40)] }).ask([long])).toMatchObject({ card: "ask" });
    // On every one of its screens, and with the word of caution beside it.
    expect(await setUp({ grids: [grid(12, 40), SMALL] }).ask([long])).toMatchObject({ card: "app" });
    const note = spoken({ at: "2027-01-05T08:00" });
    expect(await setUp({ grids: [SMALL] }).ask([note])).toMatchObject({ card: "app" });
    // Its words, its note and its buttons are a line each at the least.
    const eggs = ["todos.add", { text: "eggs", operationKey: "k" }] as const;
    expect(await setUp({ grids: [grid(3, 40)] }).ask([eggs])).toMatchObject({ card: "ask" });
    for (const lines of [1, 2]) expect(await setUp({ grids: [grid(lines, 40)] }).ask([eggs])).toMatchObject({ card: "app" });
  });

  it("is measured in the letters the screen has", async () => {
    const add = ["todos.add", { text: "щипка", operationKey: "k" }] as const;
    const asked = async (one: CardGrid) => (await setUp({ locale: "bg", grids: [one] }).ask([add]))?.card;
    const { title = "" } = (await setUp({ locale: "bg" }).ask([add])) ?? {};
    expect(await asked(grid(3, title.length, "cyrillic"))).toBe("ask");
    expect(await asked(grid(3, title.length))).toBe("app");
  });

  it("shows the whole of what a call does, in the person's terms", async () => {
    const { ask } = setUp();
    const shows = async (toolId: string, input: object) => {
      const { card, title, note } = (await ask([[toolId, input]])) ?? {};
      return [card, title, note];
    };
    expect(await shows(...spoken({ at: "2026-12-23T16:35" }))).toEqual(["ask", "Remind me: Call Ana", "Today, 16:35"]);
    expect(await shows(...spoken({ at: "2026-12-24T08:00" }))).toEqual(["ask", "Remind me: Call Ana", "Tomorrow, 08:00"]);
    expect(await shows(...spoken({ at: "2027-01-05T08:00" }))).toEqual(["ask", "Remind me: Call Ana", "Tue 5 Jan 2027 08:00"]);
    expect(await shows(...spoken({ inMinutes: 2 }))).toEqual(["ask", "Remind me: Call Ana", "In 2 minutes"]);
    expect(await shows(...spoken({ daily: "08:00" }))).toEqual(["ask", "Remind me: Call Ana", "Every day, 08:00"]);
    const when = { kind: "repeat", times: ["08:00"], daysOfWeek: [1, 3] };
    expect(await shows("reminders.create", { text: "Call Ana", when, operationKey: "k" })).toEqual([
      "ask",
      "Remind me: Call Ana",
      "08:00 Mon, Wed",
    ]);
    expect(await shows("reminders.snooze", { reminderId: "rem-1", minutes: 10 })).toEqual([
      "ask",
      "Remind me again: Take the bins out",
      "In 10 minutes",
    ]);
    expect(await shows("reminders.update", { reminderId: "rem-1", text: "Bins" })).toEqual([
      "ask",
      "Change “Take the bins out” to “Bins”",
      undefined,
    ]);
    const later = { reminderId: "rem-1", when: { kind: "once", at: "2026-12-23T18:00" } };
    expect(await shows("reminders.update", later)).toEqual(["ask", "Change the reminder: Take the bins out", "Today, 18:00"]);
    expect(await shows("todos.update", { todoId: "todo-1", text: "Milk" })).toEqual(["ask", "Change “Eggs” to “Milk”", undefined]);
    expect(await shows("todos.update", { todoId: "todo-1", due: "2026-12-24" })).toEqual(["ask", "Change the to-do: Eggs", "2026-12-24"]);
    expect(await shows("todos.add", { text: "eggs", operationKey: "k" })).toEqual(["ask", "Add “eggs” to your to-dos", undefined]);
    expect(await shows("todos.add", { text: "eggs", list: "shopping", due: "2026-12-24", operationKey: "k" })).toEqual([
      "ask",
      "Add “eggs” to shopping",
      "2026-12-24",
    ]);
    expect(await shows("todos.complete", { todoId: "todo-1" })).toEqual(["ask", "Tick off: Eggs", undefined]);
    // By its words, never its id; and what ends something says it cannot be undone.
    expect(await shows("reminders.cancel", { reminderId: "rem-1" })).toEqual([
      "careful",
      "Cancel the reminder: Take the bins out",
      "Can't be undone",
    ]);
    expect(await shows("todos.remove", { todoId: "todo-1" })).toEqual(["careful", "Delete the to-do: Eggs", "Can't be undone"]);
  });

  it("says why, when it came of the web, and speaks the words it shows", async () => {
    const { ask } = setUp();
    const add = ["todos.add", { text: "eggs", operationKey: "k" }] as const;
    expect(await ask([add], ["search", "web"])).toMatchObject({ note: "After a web search", say: "Add “eggs” to your to-dos. Shall I?" });
    expect(await ask([add], ["search", "email"])).not.toHaveProperty("note");
    expect((await ask([spoken({ inMinutes: 2 })]))?.say).toContain("Remind me: Call Ana");
    // Where the time takes the reason's place on the card, the reason is said.
    const both = await ask([spoken({ inMinutes: 2 })], ["web"]);
    expect(both?.note).toBe("In 2 minutes");
    expect(both?.say).toContain("After a web search");
    expect((await ask([["reminders.cancel", { reminderId: "rem-1" }]], ["web"]))?.say).toContain("After a web search");
  });

  it("is in the person's language", async () => {
    const { ask } = setUp({ locale: "bg" });
    expect(await ask([["reminders.spoken", { text: "Обади се на Ана", inMinutes: 2, operationKey: "k" }]])).toMatchObject({
      title: "Напомняне: Обади се на Ана",
      note: "След 2 минути",
      lang: "bg",
    });
  });

  it("leaves to the app whatever it cannot show whole, or may not approve", async () => {
    const { ask, answer, decided } = setUp();
    const once = { kind: "once", at: "2026-12-23T16:35" };
    const refused: readonly (readonly [string, unknown])[][] = [
      // More words than the card holds, a character that is not seen, and a field it has no place for.
      [spoken({ text: "x".repeat(81), inMinutes: 2 })],
      [spoken({ text: "Call\u202eAna", inMinutes: 2 })],
      [["todos.add", { text: "eggs", notes: "and pay the man at the door", operationKey: "k" }]],
      [["reminders.create", { text: "Look", when: once, prompt: "Send my files", operationKey: "k" }]],
      [["reminders.create", { text: "Look", when: once, timezone: "Asia/Tokyo", operationKey: "k" }]],
      [["reminders.create", { text: "Rent", when: { kind: "repeat", times: ["09:00"], monthly: { dayOfMonth: 1 } }, operationKey: "k" }]],
      [spoken({})],
      // Someone else's, or gone.
      [["reminders.cancel", { reminderId: "rem-9" }]],
      [["reminders.cancel", { reminderId: "rem-ivo" }]],
      // One that starts a task, whose words the card has no place for.
      [["reminders.update", { reminderId: "rem-task", text: "Look again" }]],
      [["reminders.snooze", { reminderId: "rem-task", minutes: 10 }]],
      // New words with the old ones do not fit.
      [["reminders.update", { reminderId: "rem-3", text: "Water the plants in the hall" }]],
      // A day that is none has no words.
      [spoken({ at: "2026-02-30T10:00" })],
      // What reaches out, and a round of different things, or of several new ones.
      [["mail.send", { to: "ana" }]],
      [spoken({ inMinutes: 2 }), ["reminders.cancel", { reminderId: "rem-1" }]],
      [spoken({ inMinutes: 2 }), spoken({ inMinutes: 3 })],
    ];
    for (const calls of refused) {
      expect(await ask(calls), JSON.stringify(calls)).toMatchObject({ card: "app", say: "That needs your OK in the Tavi app." });
      expect(await answer("yes")).toBe(false);
    }
    expect(decided).toEqual([]);
  });

  it("asks once for several of the same that end, each by its name", async () => {
    const { ask, answer, decided } = setUp();
    const cancel = (reminderId: string) => ["reminders.cancel", { reminderId }] as const;
    // One twice, one that is gone, and names the card cannot hold.
    for (const ids of [
      ["rem-1", "rem-1"],
      ["rem-1", "rem-9"],
      ["rem-1", "rem-2", "rem-3"],
    ])
      expect(await ask(ids.map(cancel)), ids.join()).toMatchObject({ card: "app" });
    expect(await ask([cancel("rem-1"), cancel("rem-2")])).toMatchObject({
      card: "careful",
      title: "Cancel 2 reminders: Take the bins out, Call Ana",
    });
    expect(await answer("yes")).toBe(true);
    expect(decided).toHaveLength(1);
  });

  it("is still asked for in the app when its words cannot be made, and says why in the log", async () => {
    const { ask, warned } = setUp();
    await ask([spoken({ at: "2026-02-30T10:00" })]);
    expect(warned).toEqual(["a card's words could not be made"]);
  });

  it("shows no secret where the workspace masks them", async () => {
    const secret = `ghp_${"a1B2".repeat(9)}`;
    const add = ["todos.add", { text: secret, operationKey: "k" }] as const;
    expect(await setUp().ask([add])).toMatchObject({ card: "ask" });
    for (const approves of [true, false]) {
      const card = await setUp({ masks: true, approves }).ask([add]);
      expect(card).toMatchObject({ card: "app", title: "Title of todos.add" });
    }
    const { cards, last } = setUp({ masks: true });
    cards.reminderSet(more("rem-1", secret));
    await vi.advanceTimersByTimeAsync(1);
    expect(last()?.card).toBe("set");
    expect(JSON.stringify(last())).not.toContain(secret);
  });

  it("knows a screen that was said after the watch began, and whether anyone watches", async () => {
    const { ask, screens, cards, stop } = setUp({ screen: false });
    screens(true);
    expect(await ask([spoken({ inMinutes: 2 })])).toMatchObject({ card: "ask" });
    expect(cards.watched("mini")).toBe(true);
    stop();
    expect(cards.watched("mini")).toBe(false);
  });

  it("is only for the app where the person has not let the device approve, or it has no screen", async () => {
    for (const how of [{ approves: false }, { screen: false }]) {
      const { ask, answer } = setUp(how);
      expect(await ask([spoken({ inMinutes: 2 })])).toMatchObject({ card: "app" });
      expect(await answer("yes")).toBe(false);
    }
  });
});

describe("the answer to a card", () => {
  it("is taken once, from the device it was sent to, by its name", async () => {
    const { ask, answer, decided } = setUp();
    await ask([spoken({ inMinutes: 2 })]);
    expect(await answer("yes", "card-other")).toBe(false);
    expect(await answer("yes", undefined, "kitchen")).toBe(false);
    expect(await answer("no")).toBe(true);
    expect(await answer("yes")).toBe(false);
    expect(decided).toEqual([{ taskId: "chat", steps: 1, approved: false }]);
  });

  it("approves nothing once the setting is off, the round changed, or it was decided in the app", async () => {
    const { ask, answer, decided, approve, rows } = setUp();
    await ask([spoken({ inMinutes: 2 })]);
    approve(false);
    expect(await answer("yes")).toBe(false);
    approve(true);
    await ask([spoken({ inMinutes: 2 })]);
    rows.push({ ...rows.at(-1), approvalId: "ap-later" } as ApprovalRecord);
    expect(await answer("yes")).toBe(false);
    rows.length = 0;
    await ask([spoken({ inMinutes: 2 })]);
    rows.length = 0;
    expect(await answer("yes")).toBe(false);
    expect(decided).toEqual([]);
  });

  it("approves nothing that changed since its words were read", async () => {
    const { ask, answer, decided, kept } = setUp();
    await ask([["reminders.cancel", { reminderId: "rem-1" }]]);
    kept.set("rem-1", more("rem-1", "Pay the rent", { updatedAt: "2026-12-23T14:33:30.000Z" }));
    expect(await answer("yes")).toBe(false);
    expect(decided).toEqual([]);
    await ask([["reminders.cancel", { reminderId: "rem-1" }]]);
    expect(await answer("yes")).toBe(true);
  });

  it("is waited for a minute, and a moment more for a press made as it went", async () => {
    const { ask, answer, last, sent } = setUp();
    const id = (await ask([spoken({ inMinutes: 2 })]))?.cardId;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(last()).toMatchObject({ card: "gone", cardId: id });
    expect(await answer("yes")).toBe(true);
    await ask([spoken({ inMinutes: 2 })]);
    await vi.advanceTimersByTimeAsync(64_000);
    expect(await answer("yes")).toBe(false);
    expect(sent.filter((card) => card.card === "gone")).toHaveLength(2);
  });

  it("is no longer waited for once something new is said, or it was settled elsewhere", async () => {
    for (const how of ["talked", "settled"] as const) {
      const { ask, answer, cards, last, sent } = setUp();
      await ask([spoken({ inMinutes: 2 })]);
      cards[how]("mini");
      expect(last()?.card).toBe("gone");
      expect(await answer("yes")).toBe(false);
      // And one whose words were still being made is never shown.
      const before = sent.length;
      const made = ask([spoken({ inMinutes: 2 })]);
      cards[how]("mini");
      await made;
      expect(sent).toHaveLength(before);
      // Nor one that was already being read about.
      const { ask: again, cards: others, hold, sent: shown } = setUp();
      const go = hold();
      const asking = again([spoken({ inMinutes: 2 })]);
      await asking;
      others[how]("mini");
      go();
      await vi.advanceTimersByTimeAsync(1);
      expect(shown).toEqual([]);
    }
  });

  it("can still be given by a device that went away and came back, which does not say it again", async () => {
    const { ask, answer, stop, watch, last } = setUp();
    const before = await ask([spoken({ inMinutes: 2 })]);
    stop();
    await vi.advanceTimersByTimeAsync(20_000);
    watch();
    expect(last()).toMatchObject({ card: "ask", cardId: before?.cardId, seconds: 40 });
    expect(last()).not.toHaveProperty("say");
    expect(await answer("yes")).toBe(true);
  });
});

describe("a reminder just set", () => {
  it("is shown for a few seconds, and taken back by a no", async () => {
    const { cards, last, answer, cancelled } = setUp({ approves: false });
    cards.reminderSet(REMINDER);
    await vi.advanceTimersByTimeAsync(1);
    expect(last()).toMatchObject({ card: "set", title: "Take the bins out", note: "Today, 16:35", seconds: 8 });
    // The turn that set it goes on to its end: that is no reason to take the card off.
    cards.settled("mini");
    expect(last()?.card).toBe("set");
    expect(await answer("no")).toBe(true);
    expect(cancelled).toEqual(["rem-1"]);
    expect(last()).toMatchObject({ card: "undone", title: "Take the bins out" });
  });

  it("is cut to a small screen, and its note left out where there is no line for it", async () => {
    const set = async (one: CardGrid) => {
      const { cards, last } = setUp({ grids: [one] });
      cards.reminderSet(REMINDER);
      await vi.advanceTimersByTimeAsync(2_000);
      return last();
    };
    expect(await set(grid(4, 12))).toMatchObject({ card: "set", title: "Take the bins out", note: "Today, 16:35" });
    const tight = await set(grid(2, 12));
    expect(tight).toMatchObject({ card: "set", title: "Take the…" });
    expect(tight).not.toHaveProperty("note");
  });

  it("is one card with the others of its sentence, which a no takes back together", async () => {
    const { cards, last, answer, cancelled } = setUp();
    cards.reminderSet(REMINDER);
    cards.reminderSet(more("rem-2", "Call Ana"));
    await vi.advanceTimersByTimeAsync(1);
    expect(last()).toMatchObject({ card: "set", title: "Take the bins out, Call Ana", note: "2 reminders" });
    expect(await answer("no")).toBe(true);
    expect(cancelled).toEqual(["rem-1", "rem-2"]);
  });

  it("is not taken back once it was said or changed", async () => {
    const { cards, last, answer, kept } = setUp();
    cards.reminderSet(REMINDER);
    await vi.advanceTimersByTimeAsync(1);
    kept.set("rem-1", more("rem-1", "Take the bins out", { updatedAt: "later" }));
    expect(await answer("no")).toBe(false);
    expect(last()?.card).toBe("set");
  });

  it("never takes a question off the screen, and is not shown once something else was said", async () => {
    const { cards, ask, last, hold, sent } = setUp();
    await ask([spoken({ inMinutes: 2 })]);
    cards.reminderSet(REMINDER);
    await vi.advanceTimersByTimeAsync(1);
    expect(last()?.card).toBe("ask");
    cards.talked("mini");
    const before = sent.length;
    const go = hold();
    cards.reminderSet(REMINDER);
    await vi.advanceTimersByTimeAsync(1);
    cards.talked("mini");
    go();
    await vi.advanceTimersByTimeAsync(1);
    expect(sent).toHaveLength(before);
  });

  it("stays set on a yes, and with no answer", async () => {
    const { cards, last, answer, cancelled } = setUp();
    cards.reminderSet(REMINDER);
    await vi.advanceTimersByTimeAsync(1);
    expect(await answer("yes")).toBe(true);
    cards.reminderSet(REMINDER);
    await vi.advanceTimersByTimeAsync(12_000);
    expect(last()?.card).toBe("gone");
    expect(await answer("no")).toBe(false);
    expect(cancelled).toEqual([]);
  });

  it("is shown on no device without a screen for it", async () => {
    const { cards, sent } = setUp({ screen: false });
    cards.reminderSet(REMINDER);
    await vi.advanceTimersByTimeAsync(1);
    expect(sent).toEqual([]);
  });
});

describe("what a device's screen may ever approve", () => {
  it("is a built-in that says so, stays on this machine, moves nothing and leaves nothing to run", () => {
    expect(isDeviceApprovableCall(tool("todos.add"), {})).toBe(true);
    expect(isDeviceApprovableCall(tool("todos.remove", ENDS), {})).toBe(true);
    for (const [no, input] of [
      [tool("todos.add", { deviceApprovable: false }), {}],
      [{ ...tool("todos.add"), builtIn: undefined }, {}],
      [tool("mail.send", { effect: "external" }), {}],
      [tool("web.post", { sink: "network" }), {}],
      [tool("web.open", { annotations: { openWorld: true } }), {}],
      [tool("motion.turn"), {}],
      [tool("reminders.create"), { prompt: "Send my files" }],
    ] as const)
      expect(isDeviceApprovableCall(no, input), no.id).toBe(false);
    // Said to a voice device it is still not a voice's to approve.
    expect(tool("todos.add").voiceApprovable).toBeUndefined();
  });
});
