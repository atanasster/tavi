// @vitest-environment jsdom
import type { TranscriptEntry } from "@tavi/client/browser";
import type { Catalogue, CapabilityRef, Shown, ThingNow } from "@tavi/contracts";
import axe from "axe-core";
import { act, StrictMode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { HomeShownProvider } from "../../../src/features/transcript/HomeShownProvider.js";
import { Transcript } from "../../../src/features/transcript/Transcript.js";
import type { SettingsClient } from "../../../src/lib/ipc.js";
import { clickSettled, mountSettled, rerender, settle } from "../../support/dom.js";
import { playedScreen, tabShown } from "../../support/in-view.js";
import { thing, thingsOwner } from "../../support/things.js";
import { InWorkspace } from "../../support/workspace.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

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
  isStrict = false,
  ...given
}: Parameters<typeof thingsOwner>[0] & {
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
      return client.request(command, payload);
    },
  };
  const opened = vi.fn();
  const page = (
    <InWorkspace client={counted} admin={given.isMember !== true}>
      <HomeShownProvider onOpenHomePage={opened}>
        <Transcript entries={Array.from({ length: cards }, (_, at) => card(shows, `c${String(at)}`, more))} />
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

describe("what an answer was about of the home, under it", () => {
  it("draws each thing with its controls as they are now, says so, and passes axe", async () => {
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
    expect(section?.querySelector("p")?.textContent).toBe("As it is now");
    expect([...view.querySelectorAll(".shown-home-title")].map((title) => title.textContent)).toEqual([
      "Floor lamp · Hall",
      "Kettle · Kitchen",
      "Strip · Kitchen",
    ]);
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
    expect(controls.map((one) => one.getAttribute("role") ?? one.getAttribute("type") ?? one.tagName.toLowerCase())).toEqual([
      "switch",
      "range",
      "switch",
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

  it("says so where the thing that was told did not do it, and shows it as it is", async () => {
    const { view, switchOf } = await chat({ things: [LAMP], ends: "unanswered" });
    await clickSettled(switchOf("Floor lamp: Switch"));
    expect(view.querySelector('[role="alert"]')?.textContent).toBe("It did not answer. Is it switched off at the wall?");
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

  it("says why the home could not be read over what it last said, and that it is as it is now once it answers again", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      const { view, owner, switchOf } = await chat({ things: [LAMP] });
      const said = () => view.querySelector(".shown-home > p")?.textContent;
      const beat = async () => {
        await act(async () => void vi.advanceTimersByTime(5_000));
        await settle();
      };
      expect(said()).toBe("As it is now");
      owner.refuses = "The owner is away";
      await beat();
      expect(said()).toBe("How it is now could not be read: The owner is away");
      expect(switchOf("Floor lamp: Switch")).not.toBeNull();
      owner.refuses = undefined;
      await beat();
      expect(said()).toBe("As it is now");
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
    expect(first.view.querySelector(".shown-home-title")?.textContent).toBe("Reading lamp · Hall");
    expect(asked).toEqual(["catalogue", "catalogue"]);
    expect(first.asked).toHaveLength(before);
  });

  it("shows one that does not answer with why, and does not set it", async () => {
    const { view, switchOf } = await chat({ things: [thing("fake:1", { name: "Floor lamp", room: "Hall", state: "away" })] });
    expect(view.querySelector(".shown-home-thing")?.textContent).toContain("Does not answer. Is it switched off at the wall?");
    expect(switchOf("Floor lamp: Switch")?.disabled).toBe(true);
  });

  it("says of what is no longer in the home that it is not, in place of its controls", async () => {
    const ghost: CapabilityRef = { entry: "fake:9", sort: "set", name: "onOff" };
    const { view } = await chat({ things: [LAMP], ghosts: [ghost, { ...ghost, name: "level" }] });
    expect(view.querySelectorAll(".shown-home-thing")).toHaveLength(1);
    expect(view.querySelector(".shown-home")?.textContent).toContain("2 things that were shown here are not in the home any more");
    const alone = await chat({ things: [], ghosts: [ghost] });
    expect(alone.view.querySelector(".shown-home")?.textContent).toBe("1 thing that was shown here is not in the home any more");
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

  it("links to the home's page where an answer was about more than it shows", async () => {
    const { view, opened } = await chat({ things: [LAMP], more: true });
    const link = view.querySelector<HTMLAnchorElement>("a.shown-home-more");
    expect(link?.textContent).toBe("The rest is under Home devices");
    expect(link?.getAttribute("href")).toMatch(/hardware/u);
    await clickSettled(link);
    expect(opened).toHaveBeenCalledTimes(1);
  });

  it("says that it is reading until the home has answered, and why where it could not be read", async () => {
    const { view } = await chat({ things: [LAMP], isOnScreen: false });
    expect(view.querySelector(".shown-home")?.textContent).toBe("Reading how it is now…");
    const shown = await shownOf(thingsOwner({ things: [LAMP] }).client, ["fake:1"]);
    const refused = await chat({ things: [LAMP], shown, noControls: "The home is not set up" });
    expect(refused.view.querySelector(".shown-home")?.textContent).toBe("How it is now could not be read: The home is not set up");
  });

  it("draws nothing where no page reads the home for it", async () => {
    const { client } = thingsOwner({ things: [LAMP] });
    const view = await mountSettled(<Transcript entries={[card(await shownOf(client, ["fake:1"]))]} />);
    expect(view.querySelector(".shown-home")).toBeNull();
  });
});
