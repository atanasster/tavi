// @vitest-environment jsdom
import type { TranscriptEntry } from "@tavi/client/browser";
import {
  clockWords,
  HOME_CHART_STEPS,
  type Catalogue,
  type CatalogueDays,
  type CatalogueDone,
  type CatalogueRead,
  type CapabilityRef,
  type ControlNow,
  type Shown,
  type ThingNow,
} from "@tavi/contracts";
import axe from "axe-core";
import { act, StrictMode } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { EarlierTurnContext } from "../../../src/features/transcript/home-shown-context.js";
import { HomeShownProvider } from "../../../src/features/transcript/HomeShownProvider.js";
import { Transcript, transcriptPartsReady } from "../../../src/features/transcript/Transcript.js";
import type { SettingsClient } from "../../../src/lib/ipc.js";
import { clickSettled, mountSettled, rerender, settle, unmountAll } from "../../support/dom.js";
import { playedScreen, tabShown } from "../../support/in-view.js";
import { thing, thingsOwner } from "../../support/things.js";
import { InWorkspace } from "../../support/workspace.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

// The card is a chunk of its own, fetched the first time one is drawn.
beforeAll(transcriptPartsReady);

/** WCAG 2.2 AA; colour contrast is checked from the tokens (`contrast.test.ts`). */
const AXE = {
  runOnly: { type: "tag" as const, values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
  rules: { "color-contrast": { enabled: false } },
};

const plug = (id: string, over: Partial<ThingNow> = {}): ThingNow =>
  thing(id, { kind: "plug", has: [{ part: "1", trait: "onOff", value: false }], ...over });

/** What an answer showed: each capability of `ids`, as the home's own catalogue names them. */
async function shownOf(client: SettingsClient, ids: readonly string[]): Promise<Shown[]> {
  const said = (await client.request("catalogue", { action: "look" })) as unknown as { readonly result: Catalogue };
  return ids.flatMap((id) => (said.result.entries.find((entry) => entry.id === id)?.views ?? []).map(({ ref }) => ({ ref })));
}

const card = (shows: readonly Shown[], key = "c1", more = false): TranscriptEntry => ({
  kind: "controls",
  key,
  shows: [...shows],
  ended: true,
  ...(more ? { more: true as const } : {}),
});

async function chat({
  of,
  cards = 1,
  isOnScreen = true,
  more = false,
  ghosts = [],
  shown,
  days,
  daysHeld,
  noDays,
  nowAs,
  doneAs,
  zone,
  isStrict = false,
  isEarlier = false,
  ...given
}: Parameters<typeof thingsOwner>[0] & {
  /** The cards stand under a turn that is not the chat's latest. */
  readonly isEarlier?: boolean;
  /** What the home answers a press with, made of what the played home answered: a played thing takes all that it is told. */
  readonly doneAs?: (done: CatalogueDone) => CatalogueDone;
  /** What the home says of how each is now, made of what the played home said: a played home has no board with settings. */
  readonly nowAs?: (read: CatalogueRead) => CatalogueRead;
  /** What the home remembers of what is asked a day of; nothing, as a home that is played does, where none is given. */
  readonly days?: CatalogueDays;
  /** The home takes its time over what it remembers: a day is answered once this is let through. */
  readonly daysHeld?: Promise<void>;
  /** Why the home refuses a day, where it does. */
  readonly noDays?: string;
  /** The time zone that the home says it writes its times in; none, as a home that is played says, where none is given. */
  readonly zone?: string;
  /** Drawn as React draws a page while it is written: every effect run, undone and run again. */
  readonly isStrict?: boolean;
  /** What each card shows, where that is not read from this home. */
  readonly shown?: readonly Shown[];
  /** The things that each card shows; all of the home where none are named. */
  readonly of?: readonly string[];
  readonly cards?: number;
  readonly isOnScreen?: boolean;
  readonly more?: boolean;
  /** References to what the home has none of. */
  readonly ghosts?: readonly CapabilityRef[];
}) {
  const screen = playedScreen();
  const { client, state } = thingsOwner(given);
  const shows = shown ?? [...(await shownOf(client, of ?? (given.things ?? []).map(({ id }) => id))), ...ghosts.map((ref) => ({ ref }))];
  const asked: string[] = [];
  const commands: string[] = [];
  const owner = { refuses: undefined as string | undefined };
  const counted: SettingsClient = {
    request: (command, payload) => {
      commands.push(command);
      if (command === "catalogue") asked.push((payload as { readonly action: string }).action);
      if (owner.refuses !== undefined)
        return Promise.resolve({ ok: false, error: { code: "UNAVAILABLE", message: owner.refuses } } as never);
      const isDay = command === "catalogue" && (payload as { readonly action: string }).action === "day";
      if (isDay && noDays !== undefined) return Promise.resolve({ ok: false, error: { code: "UNAVAILABLE", message: noDays } } as never);
      if (isDay && days !== undefined) return (daysHeld ?? Promise.resolve()).then(() => ({ ok: true, result: days }) as never);
      if (zone !== undefined && command === "catalogue" && (payload as { readonly action: string }).action === "look")
        return client
          .request(command, payload)
          .then(
            (said) =>
              ({ ...said, result: { ...(said as { readonly result: Catalogue }).result, written: { locale: "en", zone } } }) as never,
          );
      if (doneAs !== undefined && command === "catalogue" && (payload as { readonly action: string }).action === "do")
        return client
          .request(command, payload)
          .then((said) => ({ ...said, result: doneAs((said as unknown as { readonly result: CatalogueDone }).result) }) as never);
      if (nowAs !== undefined && command === "catalogue" && (payload as { readonly action: string }).action === "read")
        return client
          .request(command, payload)
          .then((said) => ({ ...said, result: nowAs((said as unknown as { readonly result: CatalogueRead }).result) }) as never);
      return client.request(command, payload);
    },
  };
  const opened = vi.fn();
  const turn = <Transcript entries={Array.from({ length: cards }, (_, at) => card(shows, `c${String(at)}`, more))} />;
  const page = (
    <InWorkspace client={counted} admin={given.isMember !== true}>
      <HomeShownProvider onOpenHomePage={opened}>
        {isEarlier ? <EarlierTurnContext.Provider value>{turn}</EarlierTurnContext.Provider> : turn}
      </HomeShownProvider>
    </InWorkspace>
  );
  const view = await mountSettled(isStrict ? <StrictMode>{page}</StrictMode> : page);
  if (isOnScreen) {
    await screen.show(true);
    await settle();
  }
  const switchOf = (label: string) => view.querySelector<HTMLButtonElement>(`[role="switch"][aria-label="${label}"]`);
  return { view, state, asked, commands, owner, screen, opened, switchOf, shows };
}

const LAMP = thing("fake:1", { name: "Floor lamp", room: "Hall" });

/** What each card's foot says of when it was read. */
const feet = (view: Element): (string | null)[] => [...view.querySelectorAll(".home-card-foot > span")].map((foot) => foot.textContent);
const NOW = /^Now · \d{2}:\d{2}$/u;

describe("what an answer was about of the home, with it", () => {
  it("draws each thing as a card with its controls as they are now, says when it was read, and passes axe", async () => {
    const strip = thing("fake:3", {
      kind: "plug",
      name: "Strip",
      room: "Kitchen",
      has: [
        { part: "1", trait: "onOff", value: true },
        { part: "2", trait: "onOff", value: false },
      ],
    });
    const { view, switchOf } = await chat({ things: [LAMP, plug("fake:2", { name: "Kettle", room: "Kitchen" }), strip] });
    const section = view.querySelector("section.shown-home");
    // Many stand in one chat: each is a group by that name, and none a region of the page.
    expect([section?.getAttribute("role"), section?.getAttribute("aria-label")]).toEqual(["group", "Of the home, as it is now"]);
    // What a press here changes is the reader's own doing: a chat that follows its end is told so by this mark.
    expect(section?.hasAttribute("data-set-here")).toBe(true);
    expect([...view.querySelectorAll(".home-card-name")].map((title) => title.textContent)).toEqual([
      "Floor lamp ·\u00a0Hall",
      "Kettle ·\u00a0Kitchen",
      "Strip ·\u00a0Kitchen",
    ]);
    // After the dot stands a space that no line ends at, so that a long name's line never ends in the dot.
    expect(view.querySelector(".home-card-room")?.textContent).toBe(" ·\u00a0Hall");
    // Each card says in its foot when it was read, on a clock of 24 hours, and has the way on to all of the home.
    expect(feet(view)).toHaveLength(3);
    for (const foot of feet(view)) expect(foot).toMatch(NOW);
    expect([...view.querySelectorAll(".home-card-foot a")].map((way) => way.textContent)).toEqual(
      Array.from({ length: 3 }, () => "All of the home"),
    );
    // The head says how it is in a few words, beside the main switch: a lamp that is off says nothing of how bright.
    expect([...view.querySelectorAll(".home-card-state")].map((state) => state.textContent)).toEqual(["Off", "Off"]);
    // The main switch stands in the head, and is no row; a strip has no one switch, and each outlet is a row.
    const cards = [...view.querySelectorAll(".home-card")];
    expect(cards[0]?.querySelector('.home-card-head [role="switch"]')?.getAttribute("aria-label")).toBe("Floor lamp: Switch");
    expect(cards[0]?.querySelectorAll('.home-card-rows [role="switch"]')).toHaveLength(0);
    expect(cards[2]?.querySelectorAll('.home-card-head [role="switch"]')).toHaveLength(0);
    expect(cards[2]?.querySelectorAll('.home-card-rows [role="switch"]')).toHaveLength(2);
    // The outlets of a strip each say which of them it is.
    expect(switchOf("Strip: Switch 1")?.getAttribute("aria-checked")).toBe("true");
    expect(switchOf("Strip: Switch 2")?.getAttribute("aria-checked")).toBe("false");
    expect(switchOf("Floor lamp: Switch")?.getAttribute("aria-checked")).toBe("false");
    expect(view.querySelector<HTMLInputElement>('input[type="range"]')?.value).toBe("60");
    expect(switchOf("Kettle: Switch")).not.toBeNull();
    expect((await axe.run(view, AXE)).violations.map((violation) => `${violation.id}: ${violation.help}`)).toEqual([]);
  });

  it("is worked with keys alone: every control is one that a browser gives the keyboard, and none is taken out of its order", async () => {
    const { view } = await chat({ things: [LAMP, plug("fake:2", { name: "Kettle", room: "Kitchen" })], more: true });
    const controls = [...view.querySelectorAll<HTMLElement>(".shown-home :is(button, input, select, a)")];
    // A lamp's switch and slider and its way on, a plug's switch and its way on, and the way on of what is more.
    expect(controls.map((one) => one.getAttribute("role") ?? one.getAttribute("type") ?? one.tagName.toLowerCase())).toEqual([
      "switch",
      "range",
      "a",
      "switch",
      "a",
      "a",
    ]);
    for (const one of controls) {
      expect(one.tabIndex).toBe(0);
      expect(one.matches(":disabled")).toBe(false);
    }
    // Nothing of the card acts as a control that is not one of these, and nothing else of it takes the keyboard.
    const acting = [...view.querySelectorAll('.shown-home :is([role="switch"], [role="slider"], [role="button"], [role="link"])')];
    expect(acting.every((one) => one.matches("button, input, a"))).toBe(true);
    expect(view.querySelectorAll(".shown-home [tabindex]:not(button, input, select, a)")).toHaveLength(0);
  });

  it("sets a thing from the card as its own page does: one request to set it and one to read, and nothing else is asked of the owner", async () => {
    const { state, asked, commands, switchOf } = await chat({ things: [LAMP] });
    const before = commands.length;
    await clickSettled(switchOf("Floor lamp: Switch"));
    expect(state.asked).toEqual([{ action: "set", id: "fake:1", part: "1", trait: "onOff", value: true }]);
    // No approval is asked for, and no message is sent into the chat: either would be a request of its own.
    expect(commands.slice(before)).toEqual(["catalogue", "catalogue"]);
    expect(asked.slice(2)).toEqual(["do", "read"]);
    expect(switchOf("Floor lamp: Switch")?.getAttribute("aria-checked")).toBe("true");
  });

  it("leaves a line under the head of what a press did and when, for as long as that is how it is", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      const { view, state, switchOf } = await chat({ things: [LAMP] });
      const line = () => view.querySelector('.home-card-lines [role="status"]')?.textContent;
      expect(line()).toBe("");
      await clickSettled(switchOf("Floor lamp: Switch"));
      expect(line()).toMatch(/^Switched on here, \d{2}:\d{2}$/u);
      // The head says the new state, with how bright now that it is on.
      expect(view.querySelector(".home-card-state")?.textContent).toBe("On · 60%");
      // The switch is described by it, for a reader of the screen.
      expect(switchOf("Floor lamp: Switch")?.getAttribute("aria-describedby")).toBe(view.querySelector(".home-card-lines")?.id);
      // It stays through a beat at which nothing changed.
      await act(async () => void vi.advanceTimersByTime(5_000));
      await settle();
      expect(line()).toMatch(/^Switched on here/u);
      // Switched off at the wall, or from another page: what the press here did is how it is no more.
      state.things = state.things.map((one) => ({
        ...one,
        has: one.has.map((has) => (has.trait === "onOff" ? { ...has, value: false } : has)),
      }));
      await act(async () => void vi.advanceTimersByTime(5_000));
      await settle();
      expect(line()).toBe("");
      expect(view.querySelector(".home-card-state")?.textContent).toBe("Off");
    } finally {
      vi.useRealTimers();
    }
  });

  it("says in the head that nobody has said whether it is on, and not that it is off", async () => {
    const unsaid = thing("fake:1", { name: "Floor lamp", room: "Hall", has: [{ part: "1", trait: "onOff" }] });
    const { view, switchOf } = await chat({ things: [unsaid] });
    expect(view.querySelector(".home-card-state")?.textContent).toBe("Not known");
    expect(switchOf("Floor lamp: Switch")?.getAttribute("aria-checked")).toBe("false");
  });

  it("leaves the line of a press at a row under that row", async () => {
    const lit = [
      { part: "1", trait: "onOff" as const, value: true },
      { part: "1", trait: "level" as const, value: 60 },
    ];
    const { view } = await chat({ things: [thing("fake:1", { name: "Floor lamp", room: "Hall", has: lit })] });
    const slider = view.querySelector<HTMLInputElement>('.home-card-rows input[type="range"]');
    if (slider === null) throw new Error("the lamp has a slider");
    await act(async () => {
      // As a browser does when a slider is let go.
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(slider, "25");
      slider.dispatchEvent(new Event("input", { bubbles: true }));
      slider.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await settle();
    const row = slider.closest(".setting-row");
    expect(row?.querySelector(".setting-help")?.textContent).toMatch(/^Set to 25% here, \d{2}:\d{2}$/u);
    expect(view.querySelector(".home-card-state")?.textContent).toBe("On · 25%");
  });

  it("goes back to how the thing is where it took a press and stayed as it was", async () => {
    const lit = [
      { part: "1", trait: "onOff" as const, value: true },
      { part: "1", trait: "level" as const, value: 60 },
    ];
    // A lamp of few steps: told 61%, it is at the 60% that it had, and says nothing new.
    const stays = <T extends { readonly value?: unknown }>(one: T): T => (one.value === 61 ? { ...one, value: 60 } : one);
    const { view, state } = await chat({
      things: [thing("fake:1", { name: "Floor lamp", room: "Hall", has: lit })],
      doneAs: ({ did: _did, ...done }) => ({ ...done, now: stays(done.now) }),
      nowAs: ({ now }) => ({ now: now.map(stays) }),
    });
    const slider = () => view.querySelector<HTMLInputElement>('.home-card-rows input[type="range"]');
    const lamp = slider();
    if (lamp === null) throw new Error("the lamp has a slider");
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(lamp, "61");
      lamp.dispatchEvent(new Event("input", { bubbles: true }));
      lamp.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await settle();
    expect(state.asked).toEqual([{ action: "set", id: "fake:1", part: "1", trait: "level", value: 61 }]);
    expect(slider()?.value).toBe("60");
  });

  it("says so where the thing that was told did not do it, in red under the head, and shows it as it is", async () => {
    const { view, switchOf } = await chat({ things: [LAMP], ends: "unanswered" });
    await clickSettled(switchOf("Floor lamp: Switch"));
    const alert = view.querySelector('[role="alert"]');
    expect(alert?.textContent).toBe("It did not answer. Is it switched off at the wall?");
    expect(alert?.className).toContain("home-card-wrong");
    // Nothing is said to have been done.
    expect(view.querySelector('.home-card-lines [role="status"]')?.textContent).toBe("");
    expect(switchOf("Floor lamp: Switch")?.getAttribute("aria-checked")).toBe("false");
  });

  it("asks nothing while it is out of view, and once for ten that are in view", async () => {
    const { asked, screen } = await chat({ things: [LAMP], cards: 10, isOnScreen: false });
    expect(screen.watched()).toBe(10);
    expect(asked).toEqual([]);
    await screen.show(true);
    await settle();
    expect(asked).toEqual(["look", "read"]);
  });

  it("stops following the home while its tab is hidden, and reads at once when it is shown again", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      const { asked } = await chat({ things: [LAMP] });
      await act(async () => void vi.advanceTimersByTime(5_000));
      await settle();
      expect(asked).toEqual(["look", "read", "read"]);
      await tabShown(false);
      await act(async () => void vi.advanceTimersByTime(60_000));
      await settle();
      expect(asked).toHaveLength(3);
      await tabShown(true);
      await settle();
      expect(asked.slice(3)).toEqual(["look", "read"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the card as it last was where the home does not answer, and reads again when asked to", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      const { view, owner, asked, switchOf } = await chat({ things: [LAMP] });
      const said = () => feet(view)[0];
      expect(said()).toMatch(NOW);
      expect(view.querySelector(".home-card-unread")).toBeNull();
      owner.refuses = "The owner is away";
      await act(async () => void vi.advanceTimersByTime(5_000));
      await settle();
      // The foot says so and offers to read again; what stands over it is how things were, and is dimmed.
      expect(said()).toBe("Could not be read · Read again");
      expect(view.querySelector(".home-card-unread")).not.toBeNull();
      expect(switchOf("Floor lamp: Switch")).not.toBeNull();
      owner.refuses = undefined;
      const before = asked.length;
      await clickSettled(view.querySelector<HTMLButtonElement>(".home-card-foot button"));
      // What each is was looked at before: how things are is all that is asked again.
      expect(asked.slice(before)).toEqual(["read"]);
      expect(said()).toMatch(NOW);
      expect(view.querySelector(".home-card-unread")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("follows the home all the same where every effect is run, undone and run again", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      const { asked, switchOf } = await chat({ things: [LAMP], isStrict: true });
      expect(switchOf("Floor lamp: Switch")).not.toBeNull();
      const before = asked.length;
      await act(async () => void vi.advanceTimersByTime(5_000));
      await settle();
      expect(asked.slice(before)).toEqual(["read"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("reads from the owner that the page has now, and the one from before is asked no more", async () => {
    const first = await chat({ things: [LAMP] });
    const other = thingsOwner({ things: [thing("fake:1", { name: "Reading lamp", room: "Hall" })] });
    const asked: string[] = [];
    const counted: SettingsClient = {
      request: (command, payload) => {
        asked.push(command);
        return other.client.request(command, payload);
      },
    };
    const before = first.asked.length;
    await rerender(
      <InWorkspace client={counted}>
        <HomeShownProvider onOpenHomePage={undefined}>
          <Transcript entries={[card(first.shows, "c0")]} />
        </HomeShownProvider>
      </InWorkspace>,
    );
    await settle();
    expect(first.view.querySelector(".home-card-name")?.textContent).toBe("Reading lamp ·\u00a0Hall");
    expect(asked).toEqual(["catalogue", "catalogue"]);
    expect(first.asked).toHaveLength(before);
  });

  it("says in the head of one that does not answer that it cannot be reached, in its foot that it is as last known, and does not set it", async () => {
    const { view, switchOf } = await chat({ things: [thing("fake:1", { name: "Floor lamp", room: "Hall", state: "away" })] });
    expect(view.querySelector(".home-card-state")?.textContent).toBe("Cannot be reached");
    expect(feet(view)).toEqual(["Last known"]);
    expect(view.querySelector(".home-card")?.className).toContain("home-card-out");
    expect(switchOf("Floor lamp: Switch")?.disabled).toBe(true);
    // Nothing is known of how bright it is: what would set it is there, and is dead.
    expect(view.querySelector<HTMLInputElement>(".home-card-rows input")?.disabled).toBe(true);
    unmountAll();
    // Where the home says how long ago it was last heard, the foot says when that was.
    const heard = await chat({
      things: [thing("fake:1", { name: "Floor lamp", room: "Hall", state: "away" })],
      nowAs: ({ now }) => ({ now: now.map((one) => ({ ...one, ageMs: 600_000 })) }),
    });
    expect(feet(heard.view)[0]).toMatch(/^Last known · \d{2}:\d{2}$/u);
  });

  it("writes when it was read in the zone that the home writes its times in, and not in the page's", async () => {
    // A zone half an hour off every whole one: no page's own clock says its minutes.
    const zone = "Asia/Kolkata";
    const before = clockWords(zone, Date.now());
    const { view } = await chat({ things: [LAMP], zone });
    expect([`Now · ${before}`, `Now · ${clockWords(zone, Date.now())}`]).toContain(feet(view)[0]);
  });

  it("says under an answer that is not the chat's latest that the card is as it is now, after that answer", async () => {
    // "The lamp is off" above a card that says On is no contradiction once the card says that it is the later one.
    const earlier = await chat({ things: [LAMP], isEarlier: true });
    expect(feet(earlier.view)[0]).toMatch(/^As it is now · \d{2}:\d{2}$/u);
    unmountAll();
    const latest = await chat({ things: [LAMP] });
    expect(feet(latest.view)[0]).toMatch(NOW);
  });

  it("says of what is no longer in the home that it is not, in place of its controls", async () => {
    const ghost: CapabilityRef = { entry: "fake:9", sort: "set", name: "onOff" };
    // A thing that was taken out is one, however many of its controls were shown.
    const goneFeet = async (ghosts: readonly CapabilityRef[]) => {
      const { view } = await chat({ things: [LAMP], ghosts });
      expect(view.querySelectorAll(".home-card")).toHaveLength(1);
      return [...view.querySelectorAll(".shown-home-foot")].map((foot) => foot.textContent);
    };
    expect(await goneFeet([ghost, { ...ghost, name: "level" }])).toEqual(["1 thing shown here is in the home no more"]);
    expect(await goneFeet([ghost, { ...ghost, name: "level" }, { ...ghost, entry: "fake:8" }])).toEqual([
      "2 things shown here are in the home no more",
    ]);
    // A lamp of which one thing that was shown is there no more still has its card: it is in the home.
    expect(await goneFeet([{ ...ghost, entry: LAMP.id, name: "nothing" }])).toEqual([]);
    const alone = await chat({ things: [], ghosts: [ghost] });
    expect(alone.view.querySelector(".shown-home")?.textContent).toBe("1 thing shown here is in the home no more");
  });

  it("shows a member what is an admin's to switch as it is, standing still, and says whose it is", async () => {
    const on = [{ part: "1", trait: "onOff" as const, value: true }];
    const { view, switchOf } = await chat({
      things: [plug("fake:1", { name: "Fridge", room: "Hall", holds: "alwaysOn", has: on })],
      isMember: true,
    });
    expect(switchOf("Fridge: Switch")?.getAttribute("aria-checked")).toBe("true");
    expect(switchOf("Fridge: Switch")?.disabled).toBe(true);
    expect(view.querySelector(".shown-home")?.textContent).toContain("Only an admin changes it");
  });

  it("shows what was chosen of a setting whose device has not taken it, with what is in force and that it waits under it", async () => {
    // The lamp's level stands for a board's setting: the owner says both of one as it does of the other.
    const chosen = async (as: Partial<ControlNow>) =>
      await chat({
        things: [LAMP],
        nowAs: ({ now }) => ({
          now: now.map(({ value, ...one }) => (value === 60 ? { ...one, value, wanted: 25, ...as } : { ...one, value })),
        }),
      });
    const level = (view: Element) => view.querySelector<HTMLInputElement>('input[type="range"]')?.value;
    const waiting = await chosen({ waits: true });
    expect(level(waiting.view)).toBe("25");
    expect(waiting.view.querySelector(".shown-home")?.textContent).toContain("In force: 60%. Chosen: 25%, once the device takes it.");
    expect((await axe.run(waiting.view, AXE)).violations.map((violation) => violation.id)).toEqual([]);
    unmountAll();
    // The device made something else of it: nothing more is to come, and what was chosen still stands in the control.
    const other = await chosen({});
    expect(level(other.view)).toBe("25");
    expect(other.view.querySelector(".shown-home")?.textContent).toContain("In force: 60%. Chosen: 25%.");
    expect(other.view.querySelector(".shown-home")?.textContent).not.toContain("once the device takes it");
    unmountAll();
    // And one that the device has said nothing of yet.
    const unsaid = await chosen({ value: undefined, waits: true });
    expect(level(unsaid.view)).toBe("25");
    expect(unsaid.view.querySelector(".shown-home")?.textContent).toContain(
      "The device has not said yet what is in force. Chosen: 25%, once it takes it.",
    );
  });

  it("still says whose a chosen setting is to change, where that is not whoever looks", async () => {
    const on = [{ part: "1", trait: "onOff" as const, value: true }];
    const { view, switchOf } = await chat({
      things: [plug("fake:1", { name: "Fridge", room: "Hall", holds: "alwaysOn", has: on })],
      isMember: true,
      nowAs: ({ now }) => ({ now: now.map((one) => (one.value === true ? { ...one, wanted: false } : one)) }),
    });
    // The page's words stand in place of the control's own, so they say why it is held too.
    expect(switchOf("Fridge: Switch")?.getAttribute("aria-checked")).toBe("false");
    expect(view.querySelector(".shown-home")?.textContent).toContain("In force: on. Chosen: off. Only an admin changes it");
  });

  it("draws the last day under a reading whose past the answer told of, from what the home keeps, and under no other", async () => {
    const heater = plug("fake:9", {
      name: "Heater",
      room: "Hall",
      has: [
        { part: "1", trait: "onOff", value: true },
        { part: "1", trait: "power", value: 1_500_000 },
      ],
    });
    const { client } = thingsOwner({ things: [heater] });
    const all = await shownOf(client, ["fake:9"]);
    const power = all.find(({ ref }) => ref.name === "power");
    if (power === undefined) throw new Error("the heater says what it draws");
    const steps = Array.from({ length: HOME_CHART_STEPS }, (_, at) =>
      at < 3 ? ([1_000 + at * 100, 1_050 + at * 100, 1_100 + at * 100] as [number, number, number]) : null,
    );
    // The answer told what the heater drew over the day, and that it is on.
    const { view, asked } = await chat({
      things: [heater],
      shown: all.map((one) => (one === power ? { ...one, day: true as const } : one)),
      days: { from: Date.parse("2026-06-01T00:00:00.000Z"), stepMs: 600_000, days: [{ steps }] },
    });
    // One look, one read, and one request for the day of the one reading that the answer told the past of.
    expect(asked).toEqual(["look", "read", "day"]);
    const charts = [...view.querySelectorAll(".day-chart")];
    expect(charts).toHaveLength(1);
    const plot = charts[0]?.querySelector('[role="slider"]');
    expect(plot?.getAttribute("aria-label")).toMatch(/^Heater: .+, the last 24 hours: from 1,000\sW to 1,300\sW$/u);
    // It stands right under its own reading.
    const rows = [...(view.querySelector(".home-card-rows")?.children ?? [])];
    const at = rows.indexOf(charts[0] as Element);
    expect(rows[at - 1]?.textContent).toContain("1,500");
    expect((await axe.run(view, AXE)).violations.map((violation) => `${violation.id}: ${violation.help}`)).toEqual([]);
  });

  it("draws the card as soon as the home says how things are, and the day when that comes", async () => {
    const heater = plug("fake:9", {
      name: "Heater",
      room: "Hall",
      has: [
        { part: "1", trait: "onOff", value: true },
        { part: "1", trait: "power", value: 1_500_000 },
      ],
    });
    const all = await shownOf(thingsOwner({ things: [heater] }).client, ["fake:9"]);
    const steps = Array.from({ length: HOME_CHART_STEPS }, (_, at) =>
      at < 3 ? ([1_000, 1_050, 1_100] as [number, number, number]) : null,
    );
    let pass = (): void => undefined;
    const { view } = await chat({
      things: [heater, LAMP],
      shown: [
        ...all.map((one) => (one.ref.name === "power" ? { ...one, day: true as const } : one)),
        ...(await shownOf(thingsOwner({ things: [LAMP] }).client, ["fake:1"])),
      ],
      days: { from: Date.parse("2026-06-01T00:00:00.000Z"), stepMs: 600_000, days: [{ steps }] },
      daysHeld: new Promise<void>((resolve) => {
        pass = resolve;
      }),
    });
    // Both cards stand, the lamp's too, which has no chart to wait for; the heater's says what is still to come.
    expect([...view.querySelectorAll(".home-card-name")].map((name) => name.textContent)).toEqual([
      "Heater ·\u00a0Hall",
      "Floor lamp ·\u00a0Hall",
    ]);
    expect(view.querySelector(".day-chart")).toBeNull();
    expect([...view.querySelectorAll(".day-unread")].map((line) => line.textContent)).toEqual(["Reading its last 24 hours…"]);
    await act(async () => {
      pass();
      await Promise.resolve();
    });
    await settle();
    expect(view.querySelectorAll(".day-chart")).toHaveLength(1);
    expect(view.querySelector(".day-unread")).toBeNull();
  });

  it("draws no chart where the home remembers nothing of what the answer told the past of", async () => {
    const { view, asked, shows } = await chat({ things: [LAMP] });
    expect(view.querySelector(".day-chart")).toBeNull();
    expect(asked).not.toContain("day");
    unmountAll();
    // A home that is played remembers nothing: the day is asked for once, and the card stands as without it.
    const told = await chat({ things: [LAMP], shown: shows.map((one) => ({ ...one, day: true as const })) });
    expect(told.asked).toEqual(["look", "read", "day"]);
    expect(told.view.querySelector(".day-chart")).toBeNull();
    expect(told.view.querySelector(".day-unread")).toBeNull();
    expect(told.switchOf("Floor lamp: Switch")).not.toBeNull();
  });

  it("says under a reading that is remembered since a moment ago that nothing of its day is kept", async () => {
    const { shows } = await chat({ things: [LAMP] });
    unmountAll();
    const [first, ...rest] = shows;
    if (first === undefined) throw new Error("the lamp shows nothing");
    const empty = await chat({
      things: [LAMP],
      shown: [{ ...first, day: true }, ...rest],
      days: {
        from: Date.parse("2026-06-01T00:00:00.000Z"),
        stepMs: 600_000,
        days: [{ steps: Array.from({ length: HOME_CHART_STEPS }, () => null) }],
      },
    });
    expect(empty.view.querySelector(".day-chart")).toBeNull();
    expect([...empty.view.querySelectorAll(".day-unread")].map((one) => one.textContent)).toEqual([
      "Nothing is kept of its last 24 hours yet. What is kept is drawn in steps of ten minutes.",
    ]);
  });

  it("says why under the reading where its day could not be read, and draws the control all the same", async () => {
    const { shows } = await chat({ things: [LAMP] });
    unmountAll();
    const [first, ...rest] = shows;
    if (first === undefined) throw new Error("the lamp shows nothing");
    // The answer told the past of the first alone: the others say nothing of a day.
    const refused = await chat({
      things: [LAMP],
      shown: [{ ...first, day: true }, ...rest],
      noDays: "what the home remembers could not be read",
    });
    expect(refused.view.querySelector(".day-chart")).toBeNull();
    const why = [...refused.view.querySelectorAll(".day-unread")];
    expect(why.map((one) => one.textContent)).toEqual(["Its last 24 hours could not be read: what the home remembers could not be read"]);
    expect(feet(refused.view)[0]).toMatch(NOW);
    expect(refused.switchOf("Floor lamp: Switch")).not.toBeNull();
    expect((await axe.run(refused.view, AXE)).violations.map((violation) => `${violation.id}: ${violation.help}`)).toEqual([]);
  });

  it("links to the home's page where an answer was about more than it shows", async () => {
    const { view, opened } = await chat({ things: [LAMP], more: true });
    const more = view.querySelector(".shown-home > .shown-home-foot");
    expect(more?.textContent).toBe("And more · All of the home");
    const link = more?.querySelector<HTMLAnchorElement>("a") ?? null;
    expect(link?.getAttribute("href")).toMatch(/hardware/u);
    await clickSettled(link);
    expect(opened).toHaveBeenCalledTimes(1);
    // A card's own way on opens it too.
    await clickSettled(view.querySelector<HTMLAnchorElement>(".home-card-foot a"));
    expect(opened).toHaveBeenCalledTimes(2);
  });

  it("says that it is reading until the home has answered, and offers to read again where it could not be read", async () => {
    const { view } = await chat({ things: [LAMP], isOnScreen: false });
    expect(view.querySelector(".shown-home")?.textContent).toBe("Reading how it is now…");
    const shown = await shownOf(thingsOwner({ things: [LAMP] }).client, ["fake:1"]);
    const refused = await chat({ things: [LAMP], shown, noControls: "The home is not set up" });
    // Nothing of it was ever read: there is no card to keep, and the one line says so.
    expect(refused.view.querySelector(".home-card")).toBeNull();
    expect(refused.view.querySelector(".shown-home")?.textContent).toBe("Could not be read · Read again");
    const before = refused.asked.length;
    await clickSettled(refused.view.querySelector<HTMLButtonElement>(".shown-home button"));
    expect(refused.asked.length).toBeGreaterThan(before);
  });

  it("draws nothing where no page reads the home for it", async () => {
    const { client } = thingsOwner({ things: [LAMP] });
    const view = await mountSettled(<Transcript entries={[card(await shownOf(client, ["fake:1"]))]} />);
    expect(view.querySelector(".shown-home")).toBeNull();
  });
});
