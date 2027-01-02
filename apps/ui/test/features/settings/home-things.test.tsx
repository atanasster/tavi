// @vitest-environment jsdom
import { THING_ADD_FAILS, THING_CHECKS, type ThingNow } from "@tavi/contracts";
import { CORE_CANVAS_EN } from "@tavi/contracts/locales/core-canvas-en";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { HomeThings } from "../../../src/features/settings/HomeThings.js";
import { LIVE_POLL_MS } from "../../../src/hooks/use-poll.js";
import { LightsStep } from "../../../src/features/welcome/WelcomeLightsStep.js";
import { button, clickSettled, fill, mountSettled, pageOf, settle, unmountAll } from "../../support/dom.js";
import { pick } from "../../pick.js";
import { CODE, failing, thing, thingsOwner } from "../../support/things.js";
import { InWorkspace } from "../../support/workspace.js";

const scanned = vi.hoisted(() => vi.fn<(photo: Blob) => Promise<string | undefined>>());
vi.mock("../../../src/features/settings/scan-label.js", () => ({ scanLabel: scanned }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

beforeEach(() => void vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] }));
afterEach(() => {
  unmountAll();
  vi.useRealTimers();
});

/** Lets `seconds` pass, and what was asked meanwhile be answered. */
const pass = async (seconds = 1): Promise<void> => {
  for (let second = 0; second < seconds; second += 1) {
    await act(async () => void vi.advanceTimersByTime(1_000));
    await settle();
  }
};

type Client = ReturnType<typeof thingsOwner>["client"];

async function page(given: Parameters<typeof thingsOwner>[0] = {}, between: (client: Client) => Client = (client) => client) {
  const { client, state } = thingsOwner(given);
  const said: string[] = [];
  const view = await mountSettled(
    <InWorkspace client={between(client)}>
      <HomeThings say={(note) => said.push(note)} />
    </InWorkspace>,
  );
  const { press, dialog, inDialog } = pageOf(view);
  // A line's words are more than its label.
  const choose = async (label: string): Promise<void> => {
    const line = [...dialog().querySelectorAll("button")].find((one) => one.querySelector("span")?.textContent === label);
    await clickSettled(line);
  };
  const title = () => dialog().querySelector("h2")?.textContent;
  const type = async (name: string, text: string) => await fill(dialog().querySelector(`input[name="${name}"]`), text);
  /** The window's chunk is fetched the first time. */
  const openAdd = async () => {
    await press("Add a light or plug");
    await vi.waitFor(async () => {
      await settle();
      expect(view.querySelector("dialog")).not.toBeNull();
    });
    await settle();
  };
  const switchOf = (label: string) => view.querySelector<HTMLElement>(`[role="switch"][aria-label="${label}"]`);
  return { view, state, said, press, dialog, inDialog, choose, title, type, openAdd, switchOf };
}
type Page = Awaited<ReturnType<typeof page>>;
const addNew = async ({ openAdd, choose, type, inDialog }: Page) => {
  await openAdd();
  await choose("Yes, it is new");
  await type("code", CODE);
  await type("network", "Home");
  await type("wifi-password", "secret");
  await inDialog("Add it");
};

describe("a new light, from its box", () => {
  it("goes from its code to a switch, with each stage named on the way", async () => {
    const one = await page({
      comes: [thing("matter:home/1", { isNew: true })],
      adds: [
        { stage: "securing", how: "going" },
        { stage: "joining", how: "going" },
      ],
    });
    await one.openAdd();
    expect(one.title()).toBe("Is it new?");
    await one.choose("Yes, it is new");
    await one.type("code", "3497-011-2333");
    await one.type("network", "Home");
    await one.inDialog("Add it");
    // Known at once, with nothing sent.
    expect(one.dialog().textContent).toContain("one of its digits is wrong");
    expect(one.state.asked.some(({ action }) => action === "add")).toBe(false);
    await one.type("code", "3497-011-2332");
    await one.type("wifi-password", "secret");
    await one.inDialog("Add it");
    expect(one.state.asked.at(-1)).toEqual({ action: "add", code: CODE, wifi: { name: "Home", password: "secret" } });
    const now = () => one.dialog().querySelector('[aria-current="step"]')?.textContent;
    expect(now()).toBe("Finding it");
    await pass();
    expect(now()).toBe("Making it safe");
    await pass();
    expect(now()).toBe("Bringing it onto your network");
    await pass();
    expect(one.title()).toBe("Is this the one?");
    expect(one.dialog().textContent).toContain("It is blinking now.");
    await one.inDialog("Yes, this one");
    // A room called as a kind of thing is, which "the lamp" would then mean as well.
    await one.type("room", "Lamp");
    expect(one.dialog().textContent).toContain("Lamp is also what a kind of thing is called");
    await one.type("room", "Kitchen");
    expect(one.dialog().textContent).not.toContain("a kind of thing");
    expect(one.dialog().querySelector<HTMLInputElement>('input[name="name"]')?.value).toBe("Kitchen light");
    await one.inDialog("Next");
    expect(one.title()).toBe("It is yours");
    // The first of them all: what a backup holds from now on.
    expect(one.dialog().textContent).toContain("tavi backup");
    expect(one.dialog().textContent).toContain("“Turn off Kitchen light”");
    await clickSettled(one.dialog().querySelector('[role="switch"]'));
    expect(one.state.asked.at(-1)).toEqual({ action: "set", id: "matter:home/1", trait: "onOff", value: true });
    await one.inDialog("Done");
    expect(one.view.querySelector("dialog")).toBeNull();
    expect(one.switchOf("Kitchen light")?.getAttribute("aria-checked")).toBe("true");
  });

  it("asks what is plugged in, of a plug alone", async () => {
    const one = await page({ things: [thing("a", { name: "Old", room: "Hall" })], comes: [thing("p", { kind: "plug", isNew: true })] });
    await addNew(one);
    await pass();
    await one.inDialog("Yes, this one");
    await one.type("room", "Hall");
    await one.inDialog("Next");
    expect(one.dialog().textContent).toContain("What is plugged in?");
    expect(one.dialog().textContent).toContain("Tavi asks before it turns it on");
    await one.choose("A heater");
    expect(one.state.asked.at(-1)).toEqual({ action: "change", id: "p", holds: "heater" });
    expect(one.title()).toBe("It is yours");
    expect(one.dialog().textContent).not.toContain("tavi backup");
  });

  it("uses the Wi-Fi that is kept, and forgets it when told to", async () => {
    const one = await page({ checks: { hasBluetooth: true, wifi: "Home" } });
    await one.openAdd();
    await one.choose("Yes, it is new");
    expect(one.dialog().textContent).toContain("It joins Home, which your Tavi remembers.");
    await one.type("code", CODE);
    await one.inDialog("Add it");
    expect(one.state.asked.at(-1)).toEqual({ action: "add", code: CODE, wifi: "kept" });
    unmountAll();
    const other = await page({ checks: { hasBluetooth: true, wifi: "Home" } });
    await other.openAdd();
    await other.choose("Yes, it is new");
    await other.inDialog("Forget it");
    expect(other.state.asked.at(-1)).toEqual({ action: "forget-wifi" });
    expect(other.dialog().querySelector('input[name="network"]')).not.toBeNull();
  });

  it("without Bluetooth here goes into its maker's app first, unless it has a cable", async () => {
    const one = await page({ checks: { hasBluetooth: false } });
    await one.openAdd();
    await one.choose("Yes, it is new");
    expect(one.title()).toBe("Its maker's app first");
    await one.inDialog("It has a cable to the router, as a bridge has");
    expect(one.dialog().querySelector('input[name="network"]')).toBeNull();
    await one.type("code", CODE);
    await one.inDialog("Add it");
    expect(one.state.asked.at(-1)).toEqual({ action: "add", code: CODE });
  });

  it("with a cable needs no Wi-Fi here either, and what was typed of its code stays", async () => {
    const one = await page();
    await one.openAdd();
    await one.choose("Yes, it is new");
    await one.type("code", CODE);
    await one.inDialog("It has a cable to the router, as a bridge has");
    expect(one.dialog().querySelector('input[name="network"]')).toBeNull();
    await one.inDialog("I cannot find the code");
    await one.inDialog("I have the code");
    expect(one.dialog().querySelector('input[name="network"]')).toBeNull();
    await one.type("code", CODE);
    await one.inDialog("Add it");
    expect(one.state.asked.at(-1)).toEqual({ action: "add", code: CODE });
  });

  it("a sensor is said to be with the sensors, and nothing is offered to switch", async () => {
    const one = await page({ comes: [thing("s", { kind: "sensor", isNew: true, has: [] })] });
    await addNew(one);
    await pass();
    await one.inDialog("Yes, this one");
    await one.type("room", "Hall");
    await one.inDialog("Next");
    expect(one.dialog().textContent).toContain(CORE_CANVAS_EN["things.flow.senses"]);
    expect(one.dialog().querySelector('[role="switch"]')).toBeNull();
    // Its row is among those of its room, where it can be renamed and taken out.
    await one.inDialog("Done");
    expect(one.view.textContent).toContain("HallHall sensorSensor");
  });

  it("says where a code is, and what becomes of one that has none", async () => {
    const one = await page();
    await one.openAdd();
    await one.choose("Yes, it is new");
    await one.inDialog("I cannot find the code");
    expect(one.dialog().textContent).toContain("it cannot be added anywhere");
    await one.inDialog("It is in an app");
    expect(one.title()).toBe("Which app is it in?");
  });

  it("reads the code off a photo of the square code, and of no other", async () => {
    const one = await page();
    await one.openAdd();
    await one.choose("Yes, it is new");
    const photo = async (says: string | undefined) => {
      scanned.mockResolvedValueOnce(says);
      const input = one.dialog().querySelector<HTMLInputElement>('input[type="file"]');
      Object.defineProperty(input, "files", { configurable: true, value: [new File(["x"], "a.jpg", { type: "image/jpeg" })] });
      await act(async () => void input?.dispatchEvent(new Event("change", { bubbles: true })));
      await settle();
      return one.dialog().querySelector<HTMLInputElement>('input[name="code"]')?.value;
    };
    expect(await photo("https://example.com")).toBe("");
    expect(one.dialog().textContent).toContain("No code of a light or plug could be read");
    expect(await photo("MT:Y.K9042C00KA0648G00")).toBe("MT:Y.K9042C00KA0648G00");
  });
});

describe("what is known of a new one already", () => {
  it("one that was found waiting is asked for its code alone", async () => {
    const one = await page({ found: [{ key: "a", title: "Bulb L530", by: "network" }] });
    await one.openAdd();
    expect(one.dialog().textContent).toContain("Found nearby, waiting to be added: Bulb L530");
    await one.inDialog("Add it");
    expect(one.title()).toBe("Its code");
    expect(one.dialog().querySelector('input[name="network"]')).toBeNull();
    await one.type("code", CODE);
    await one.inDialog("Add it");
    expect(one.state.asked.at(-1)).toEqual({ action: "add", code: CODE });
  });

  it("the room of the home's Tavi devices and its maker's name are offered", async () => {
    const one = await page({ near: "Kitchen", comes: [thing("a", { isNew: true, foreign: true, name: "Bulb L530" })] });
    await addNew(one);
    await pass();
    await one.inDialog("Yes, this one");
    const value = (name: string) => one.dialog().querySelector<HTMLInputElement>(`input[name="${name}"]`)?.value;
    expect([value("room"), value("name")]).toEqual(["Kitchen", "Kitchen light"]);
    await one.inDialog("Use the name it came with: Bulb L530");
    expect(value("name")).toBe("Bulb L530");
    expect(one.dialog().textContent).not.toContain("Use the name it came with");
  });

  it("says how many of a pack did not come", async () => {
    const one = await page({
      comes: [thing("a", { isNew: true }), thing("b", { isNew: true })],
      adds: [{ stage: "finishing", how: "done", missing: 1 }],
    });
    await addNew(one);
    await pass();
    expect(one.title()).toBe("It brought 2 things");
    expect(one.dialog().textContent).toContain("1 more of the pack did not come.");
  });
});

it("of a pack that is added again, what has its room is not asked about", async () => {
  const placed = thing("a", { name: "Hall light", room: "Kitchen" });
  const one = await page({ comes: [placed], adds: [{ stage: "finishing", how: "done", missing: 1 }] });
  await addNew(one);
  await pass();
  expect(one.title()).toBe("It is yours");
  expect(one.dialog().textContent).toContain("1 more of the pack did not come.");
});

it("a room is given its other names, and one that is a kind of thing is pointed out", async () => {
  const one = await page();
  await one.press("Open Other names of your rooms");
  await vi.waitFor(async () => {
    await settle();
    expect(one.view.querySelector("dialog")).not.toBeNull();
  });
  await fill(one.dialog().querySelector("input"), " the lounge, , Lamp ");
  await one.inDialog("Save");
  expect(one.state.asked.at(-1)).toEqual({ action: "room-names", room: "Kitchen", also: ["the lounge", "Lamp"] });
  expect(one.dialog().textContent).toContain("Lamp is also what a kind of thing is called");
});

describe("one that another app has", () => {
  it("shows that app's steps and how long its code lives, and asks for no Wi-Fi", async () => {
    const one = await page({ comes: [thing("a", { isNew: true })] });
    await one.openAdd();
    await one.choose("No, it already works in another app");
    await one.choose("Apple Home");
    expect(one.title()).toBe("In Apple Home");
    expect(one.dialog().textContent).toContain("Tap Turn On Pairing Mode");
    expect(one.dialog().textContent).toContain("The code works for 5 minutes.");
    await one.inDialog("I have the code");
    expect(one.dialog().querySelector('input[name="network"]')).toBeNull();
    expect(one.dialog().textContent).toContain("5:00 left");
    await pass(3);
    expect(one.dialog().textContent).toContain("4:57 left");
    await act(async () => void vi.advanceTimersByTime(300_000));
    expect(one.dialog().textContent).toContain("probably run out");
    await one.type("code", CODE);
    await one.inDialog("Add it");
    expect(one.state.asked.at(-1)).toEqual({ action: "add", code: CODE });
  });
});

describe("where it can go wrong", () => {
  it.each(THING_CHECKS)("says one thing to do before anything is asked: %s", async (failed) => {
    const one = await page({ checks: [failing(failed), { hasBluetooth: true }] });
    await one.openAdd();
    expect(one.title()).toBe("One thing first");
    expect(one.dialog().textContent).toContain(CORE_CANVAS_EN[`things.check.${failed}`]);
    expect(one.dialog().textContent).toContain(CORE_CANVAS_EN[`things.check.${failed}.do`]);
    await one.inDialog("Check again");
    expect(one.title()).toBe("Is it new?");
  });

  it("offers Home Assistant where this computer itself can add nothing", async () => {
    const one = await page({ unchecked: "Nothing here keeps it running" });
    await one.openAdd();
    expect(one.dialog().textContent).toContain("Nothing here keeps it running");
    await one.inDialog("Home Assistant");
    expect(one.dialog().textContent).toContain("Bring your lights and plugs into Tavi.");
  });

  it.each(THING_ADD_FAILS)("names what is likely, and goes on from there: %s", async (why) => {
    const one = await page({ adds: [{ stage: "joining", how: "failed", why }] });
    await addNew(one);
    await pass();
    expect(one.title()).toBe(CORE_CANVAS_EN[`things.fail.${why}`]);
    for (const line of CORE_CANVAS_EN[`things.fail.${why}.why`].split("\n")) expect(one.dialog().textContent).toContain(line);
    await one.inDialog("Try again");
    expect(one.title()).toBe("Is it new?");
  });

  it("stops when told to", async () => {
    const one = await page({ adds: Array.from({ length: 9 }, () => ({ stage: "finding", how: "going" }) as const) });
    await addNew(one);
    await one.inDialog("Stop");
    expect(one.state.asked.at(-1)).toEqual({ action: "stop", job: "add_1" });
    await pass();
    expect(one.title()).toBe("It was stopped");
  });

  it("goes on without the window, which is come back to", async () => {
    const one = await page({
      adds: Array.from({ length: 3 }, () => ({ stage: "joining", how: "going" }) as const),
      comes: [thing("a", { isNew: true })],
    });
    await addNew(one);
    await pass();
    await clickSettled(one.dialog().querySelector(".modal-head button"));
    expect(one.view.textContent).toContain("One is being added");
    await one.press("See how it goes");
    expect(one.title()).toBe("Adding it");
    await pass(3);
    expect(one.title()).toBe("Is this the one?");
  });

  it("begins again where this Tavi knows nothing of it any more, as after a new start", async () => {
    const one = await page({ adds: Array.from({ length: 9 }, () => ({ stage: "joining", how: "going" }) as const) });
    await addNew(one);
    await pass();
    one.state.adding = undefined;
    await pass();
    expect(one.title()).toBe("Is it new?");
    await clickSettled(one.dialog().querySelector(".modal-head button"));
    await pass(10);
    expect(one.view.textContent).not.toContain("One is being added");
  });

  it("tries again after a look at how it goes, with what this computer has read anew", async () => {
    const one = await page({
      adds: [
        { stage: "joining", how: "going" },
        { stage: "joining", how: "failed", why: "notJoined" },
      ],
    });
    await addNew(one);
    await pass();
    await clickSettled(one.dialog().querySelector(".modal-head button"));
    await one.press("See how it goes");
    await pass();
    await one.inDialog("Try again");
    await one.choose("Yes, it is new");
    expect(one.title()).toBe(CORE_CANVAS_EN["things.flow.code"]);
  });

  it("one that came with others goes with them, once that is said", async () => {
    const one = await page({ comes: [thing("a", { isNew: true })], others: ["Hall lamp"] });
    await addNew(one);
    await pass();
    await one.inDialog("No, another");
    await one.choose("It is not mine");
    expect(one.dialog().querySelector('[role="alert"]')?.textContent).toContain("It came with Hall lamp");
    await one.choose("Remove them all");
    expect(one.state.asked.at(-1)).toEqual({ action: "remove", id: "a", withOthers: true });
    expect(one.view.querySelector("dialog")).toBeNull();
  });

  it("a home that is full is no question of a name", async () => {
    const one = await page({ comes: [thing("a", { isNew: true })], isFull: true });
    await addNew(one);
    await pass();
    await one.inDialog("Yes, this one");
    await one.inDialog("Next");
    expect(one.dialog().textContent).toContain("as many as it can hold");
    expect(one.dialog().textContent).not.toContain("twice?");
  });

  it("another one blinked: it is named for where it is, blinks again, or is taken out", async () => {
    const one = await page({ comes: [thing("a", { isNew: true })] });
    await addNew(one);
    await pass();
    await one.inDialog("No, another");
    await one.choose("None did");
    expect(one.state.asked.filter(({ action }) => action === "blink")).toHaveLength(2);
    await one.inDialog("No, another");
    await one.choose("It is not mine");
    expect(one.state.asked.at(-1)).toEqual({ action: "remove", id: "a" });
    expect(one.view.querySelector("dialog")).toBeNull();
  });

  it("a name that is there already is of one light, or of two", async () => {
    const one = await page({ things: [thing("a", { name: "Sofa lamp", room: "Hall" }), thing("b", { isNew: true })] });
    await one.press("Say where it is: Light");
    await vi.waitFor(async () => {
      await settle();
      expect(one.view.querySelector("dialog")).not.toBeNull();
    });
    await one.inDialog("Yes, this one");
    await one.type("room", "Hall");
    await one.type("name", "Sofa lamp");
    await one.inDialog("Next");
    expect(document.activeElement?.textContent).toContain("Sofa lamp, twice?");
    await one.choose("They are two");
    expect(document.activeElement?.getAttribute("name")).toBe("name");
    await one.type("name", "Sofa lamp");
    await one.inDialog("Next");
    await one.choose("They are one light");
    expect(one.state.asked.at(-1)).toEqual({ action: "change", id: "b", name: "Sofa lamp", room: "Hall", together: true });
    await one.inDialog("Done");
    expect(one.view.textContent).toContain("2 together");
  });

  it("keeps a room that is too long as it was typed, and says why it is not taken", async () => {
    const long = "A room with a name that is far too long";
    const words = "A room has a name of 1 to 32 characters, none of them hidden";
    const one = await page({ things: [thing("a", { name: "Lamp", room: "Hall" }), thing("b", { isNew: true })] });
    await one.press("Say where it is: Light");
    await vi.waitFor(async () => {
      await settle();
      expect(one.view.querySelector("dialog")).not.toBeNull();
    });
    await one.inDialog("Yes, this one");
    await one.type("name", "Lamp");
    await one.type("room", "Kitchen");
    expect(one.dialog().textContent).toContain("There is a Lamp in Hall too.");
    // The home's own room, whatever its capitals: there it is the one it is asked about, and not another's.
    await one.type("room", "hall");
    expect(one.dialog().textContent).not.toContain("There is a Lamp in Hall too.");
    await one.type("room", long);
    const asked = one.state.asked.length;
    await one.inDialog("Next");
    expect(one.dialog().querySelector<HTMLInputElement>('input[name="room"]')?.value).toBe(long);
    expect(one.dialog().textContent).toContain(words);
    expect(one.state.asked).toHaveLength(asked);
  });

  it("several that came are one list: a tick and a room each, and what is left waits", async () => {
    const one = await page({
      comes: [thing("a", { isNew: true }), thing("b", { isNew: true, name: "Shelf" }), thing("c", { isNew: true })],
    });
    await addNew(one);
    await pass();
    expect(one.title()).toBe("It brought 3 things");
    const ticks = () => [...one.dialog().querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
    expect(ticks().map(({ checked }) => checked)).toEqual([true, true, true]);
    await clickSettled(ticks()[2]);
    const roomOf = (name: string) => one.dialog().querySelector(`input[aria-label="Its room here: ${name}"]`);
    await fill(roomOf("Light"), "Hall");
    await fill(roomOf("Shelf"), "Attic");
    // Its name was given by somebody; the other has that of its kind, in its room.
    expect(one.dialog().textContent).toContain("A new room");
    await fill(roomOf("Shelf"), "Lights");
    expect(one.dialog().textContent).toContain("Lights is also what a kind of thing is called");
    await fill(roomOf("Shelf"), "Attic");
    await one.inDialog("Bring 2 things");
    expect(one.state.asked.at(-1)).toEqual({
      action: "change-all",
      things: [
        { id: "a", room: "Hall", name: "Hall light" },
        { id: "b", room: "Attic" },
      ],
    });
    expect(one.title()).toBe("It is yours");
    await one.inDialog("Done");
    expect(one.view.querySelector('button[aria-label="Say where it is: Light"]')).not.toBeNull();
  });

  it("all that came can be one light at once", async () => {
    const one = await page({ comes: [thing("a", { isNew: true }), thing("b", { isNew: true }), thing("c", { isNew: true })] });
    await addNew(one);
    await pass();
    await one.choose("They are all one light");
    await one.type("room", "Kitchen");
    await one.type("name", "Ceiling light");
    await one.inDialog("Next");
    expect(one.state.asked.filter(({ action }) => action === "change")).toEqual([
      { action: "change", id: "a", name: "Ceiling light", room: "Kitchen" },
      { action: "change", id: "b", name: "Ceiling light", room: "Kitchen", together: true },
      { action: "change", id: "c", name: "Ceiling light", room: "Kitchen", together: true },
    ]);
    await one.inDialog("Done");
    // They are listed by the name that they were given, whatever the home calls all of a room's lights.
    expect([...one.view.querySelectorAll(".home-card-listed .home-card-name")].map((name) => name.textContent)).toEqual(["Ceiling light"]);
    await clickSettled(one.switchOf("Ceiling light"));
    // They are all the lights that the kitchen has: its lights are told.
    expect(one.state.asked.at(-1)).toEqual({ action: "set", room: "Kitchen", kind: "light", trait: "onOff", value: true });
  });

  it("the password is asked for again over the window, and what was typed stays", async () => {
    const one = await page({ needsPassword: true });
    await addNew(one);
    const again = one.dialog().querySelector<HTMLInputElement>('input[type="password"]');
    expect(one.view.querySelectorAll("dialog")).toHaveLength(2);
    await fill(again, "mine");
    await clickSettled(one.dialog().querySelector('button[type="submit"]'));
    expect(one.state.asked.at(-1)).toMatchObject({ action: "add", code: CODE, password: "mine" });
    expect(one.title()).toBe("Adding it");
  });
});

describe("the rooms, with their switches", () => {
  const HOME: ThingNow[] = [
    thing("a", {
      name: "Sofa lamp",
      room: "Hall",
      has: [
        { part: "1", trait: "onOff", value: true },
        { part: "1", trait: "level", value: 60 },
      ],
    }),
    thing("b", { name: "Shelf", room: "Hall" }),
    thing("p", {
      kind: "plug",
      name: "Kettle",
      room: "Kitchen",
      has: [
        { part: "1", trait: "onOff", value: true },
        { part: "1", trait: "power", value: 1234.5 },
      ],
    }),
    thing("c", { name: "Porch", room: "Kitchen", state: "away" }),
  ];
  it("shows how each is, and switches a room's lights at once", async () => {
    const one = await page({ things: HOME });
    const text = one.view.textContent ?? "";
    expect(text).toContain("On · 60%");
    expect(text).toContain("1,235\u00a0W");
    // One that does not answer says so in the few words of a head, and its switch stands still.
    expect(text).toContain("Cannot be reached");
    expect((one.switchOf("Porch") as HTMLButtonElement).disabled).toBe(true);
    await clickSettled(one.switchOf("All lights: Hall"));
    expect(one.state.asked.at(-1)).toEqual({ action: "set", room: "Hall", kind: "light", trait: "onOff", value: false });
    expect(one.switchOf("Sofa lamp")?.getAttribute("aria-checked")).toBe("false");
  });

  it("gives a strip a switch for each outlet, and several of one name that stand in no room each their own", async () => {
    const strip = thing("s", {
      kind: "plug",
      name: "Strip",
      room: "Hall",
      has: [
        { part: "1", trait: "onOff", value: true },
        { part: "2", trait: "onOff", value: false },
      ],
    });
    // The home has no one entry for two that share a name and no room.
    const one = await page({ things: [strip, thing("x", { name: "Spare" }), thing("y", { name: "Spare" })] });
    const isOn = (label: string) => one.switchOf(label)?.getAttribute("aria-checked");
    expect([one.switchOf("Strip"), one.switchOf("Spare")]).toEqual([null, null]);
    expect([isOn("Strip: Switch 1"), isOn("Strip: Switch 2")]).toEqual(["true", "false"]);
    await clickSettled(one.switchOf("Strip: Switch 2"));
    expect(one.state.asked.at(-1)).toEqual({ action: "set", id: "s", part: "2", trait: "onOff", value: true });
    await clickSettled(one.switchOf("Spare: Switch 2"));
    expect(one.state.asked.at(-1)).toEqual({ action: "set", id: "y", part: "1", trait: "onOff", value: true });
    expect([isOn("Spare: Switch 1"), isOn("Spare: Switch 2")]).toEqual(["false", "true"]);
  });

  it("says of a strip whose outlets nobody has said anything of that it is not known, and not that it is off", async () => {
    const outlets = (value?: boolean) =>
      ["1", "2"].map((part) => ({ part, trait: "onOff" as const, ...(value === undefined ? {} : { value }) }));
    const strip = (id: string, name: string, value?: boolean) => thing(id, { kind: "plug", name, room: "Hall", has: outlets(value) });
    const one = await page({ things: [strip("s", "Strip"), strip("t", "Other strip", false)] });
    const about = (name: string) =>
      [...one.view.querySelectorAll(".setting-row")]
        .find((row) => row.querySelector(".setting-name")?.textContent === name)
        ?.querySelector(".setting-help")?.textContent;
    expect([about("Strip"), about("Other strip")]).toEqual(["Not known", "Off"]);
  });

  it("says that what each has to switch could not be read, and draws no list without its switches", async () => {
    const one = await page({ things: HOME, noControls: "The home is not answering" });
    expect(one.view.querySelector('[role="alert"]')?.textContent).toContain("The home is not answering");
    expect(one.view.textContent).not.toContain("Sofa lamp");
  });

  it("keeps a switch as it was put while one that was pressed after it is answered", async () => {
    // Every question about the controls waits until it is let through.
    let held: (() => void)[] = [];
    const answer = async (): Promise<void> => {
      const all = held;
      held = [];
      for (const one of all) one();
      await settle();
    };
    const one = await page({ things: HOME, controlsAfter: async () => await new Promise<void>((resolve) => held.push(resolve)) });
    // What the home has, and then how each is.
    await answer();
    await answer();
    const isOn = (label: string) => one.switchOf(label)?.getAttribute("aria-checked");
    expect([isOn("Shelf"), isOn("Sofa lamp")]).toEqual(["false", "true"]);
    await clickSettled(one.switchOf("Shelf"));
    await clickSettled(one.switchOf("Sofa lamp"));
    expect(held).toHaveLength(2);
    // Both are answered, and neither is read again yet.
    await answer();
    expect([isOn("Shelf"), isOn("Sofa lamp")]).toEqual(["true", "false"]);
    await answer();
    await answer();
    expect([isOn("Shelf"), isOn("Sofa lamp")]).toEqual(["true", "false"]);
  });

  it("a read that was asked before a press and is answered after it changes nothing of what the press left", async () => {
    let holds = false;
    const held: (() => void)[] = [];
    const one = await page({ things: HOME }, (client) => ({
      request: (command, payload) => {
        if (command !== "catalogue" || (payload as { action?: string }).action !== "read" || !holds)
          return client.request(command, payload);
        // Answered by the owner as things are when it was asked, and on its way until it is let through.
        const answered = client.request(command, payload);
        return new Promise<never>((resolve) => {
          held.push(() => resolve(answered as never));
        });
      },
    }));
    const letOne = async (): Promise<void> => {
      held.shift()?.();
      await settle();
      await settle();
    };
    const shelf = (): (string | null | undefined)[] => [
      one.switchOf("Shelf")?.getAttribute("aria-checked"),
      document.getElementById(one.switchOf("Shelf")?.getAttribute("aria-describedby") ?? "")?.textContent?.replace(/, \d\d:\d\d$/u, ""),
    ];
    holds = true;
    await act(async () => void vi.advanceTimersByTime(LIVE_POLL_MS));
    await settle();
    await settle();
    expect(held).toHaveLength(1);
    await clickSettled(one.switchOf("Shelf"));
    expect(shelf()).toEqual(["true", "Switched on here"]);
    // The read of before the press says that it is off: the press's answer is newer, and the read it asked for follows.
    await letOne();
    expect(shelf()).toEqual(["true", "Switched on here"]);
    holds = false;
    await letOne();
    expect(shelf()).toEqual(["true", "Switched on here"]);
  });

  it("goes back to how it is where it did not answer, and says so", async () => {
    const one = await page({ things: HOME, ends: "unanswered" });
    await clickSettled(one.switchOf("Shelf"));
    expect(one.switchOf("Shelf")?.getAttribute("aria-checked")).toBe("false");
    expect(one.view.querySelector('[role="alert"]')?.textContent).toBe("It did not answer. Is it switched off at the wall?");
  });

  const openOne = async (one: Page, name: string) => {
    await clickSettled(one.view.querySelector(`button[aria-label="Open ${name}"]`));
    await vi.waitFor(async () => {
      await settle();
      expect(one.view.querySelector("dialog")).not.toBeNull();
    });
  };
  it("draws each as the head of its card, and the whole card once it is opened", async () => {
    const one = await page({ things: HOME });
    const heads = [...one.view.querySelectorAll(".home-card-listed")].map((card) => ({
      name: card.querySelector(".home-card-name")?.textContent,
      state: card.querySelector(".home-card-state")?.textContent,
      // The thing's name names the group, and its switch, and its room is said over the list and not again.
      named: document.getElementById(card.getAttribute("aria-labelledby") ?? "")?.textContent,
      // How it is in words, then its switch, then the way to all else of it.
      how: [...(card.querySelector(".home-card-how")?.children ?? [])]
        // What is said of a switch for a reader of the screen alone is not drawn.
        .filter((part) => !part.classList.contains("visually-hidden"))
        .map((part) => {
          const opens = part.matches('[aria-haspopup="dialog"]') ? part : part.querySelector('[aria-haspopup="dialog"]');
          // One press and no menu: it says what it opens.
          return part.getAttribute("role") ?? (opens === null ? "words" : opens.getAttribute("aria-label"));
        }),
    }));
    expect(heads).toEqual([
      { name: "Kettle", state: "On · 1,235\u00a0W", named: "Kettle", how: ["words", "switch", "Open Kettle"] },
      { name: "Porch", state: "Cannot be reached", named: "Porch", how: ["words", "switch", "Open Porch"] },
      { name: "Sofa lamp", state: "On · 60%", named: "Sofa lamp", how: ["words", "switch", "Open Sofa lamp"] },
      { name: "Shelf", state: "Off", named: "Shelf", how: ["words", "switch", "Open Shelf"] },
    ]);
    expect(one.view.querySelector('[aria-haspopup="menu"]')).toBeNull();
    // A press of its name opens it too, as of a device's row: for a pointer, so the keyboard stops at the row's end alone.
    const name = one.view.querySelector<HTMLButtonElement>(".home-card-listed .home-card-open");
    expect(name?.closest(".home-card-name")?.textContent).toBe("Kettle");
    // A screen reader is given the name as words, and one way to open it: this one is kept from it.
    expect([name?.tabIndex, name?.getAttribute("aria-hidden")]).toEqual([-1, "true"]);
    await clickSettled(name);
    await vi.waitFor(async () => {
      await settle();
      expect(one.dialog().querySelector(".home-card-name")?.textContent).toContain("Kettle");
    });
    await clickSettled(one.dialog().querySelector('button[aria-label="Close dialog"]'));
    // A press says under the head what it did, as it does on a card.
    await clickSettled(one.switchOf("Shelf"));
    const shelf = one.switchOf("Shelf");
    expect(document.getElementById(shelf?.getAttribute("aria-describedby") ?? "")?.textContent).toMatch(/^Switched on here, \d\d:\d\d$/);
    await openOne(one, "Sofa lamp");
    // The window is called by what it is: the card's head right under says its name, once.
    expect(one.title()).toBe("Light");
    expect(one.dialog().textContent?.split("Sofa lamp")).toHaveLength(2);
    const card = one.dialog().querySelector(".home-card");
    expect(card?.classList.contains("home-card-listed")).toBe(false);
    // The same head, with its room, and under it the rows of what else it is set to, and when it was read.
    expect(card?.querySelector(".home-card-name")?.textContent).toBe("Sofa lamp ·\u00a0Hall");
    expect(card?.querySelector(".home-card-state")?.textContent).toBe("On · 60%");
    expect(card?.querySelector('[role="switch"]')?.getAttribute("aria-label")).toBe("Sofa lamp: Switch");
    expect(card?.querySelector<HTMLInputElement>('.home-card-rows input[type="range"]')?.value).toBe("60");
    expect(card?.querySelector(".home-card-foot")?.textContent).toMatch(/^Now · \d\d:\d\d$/);
    // Dimmed there, it is told, and the card says what was done.
    const slider = card?.querySelector<HTMLInputElement>('input[type="range"]');
    if (slider === null || slider === undefined) throw new Error("the lamp has a slider");
    await act(async () => {
      // As a browser does when a slider is let go.
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(slider, "30");
      slider.dispatchEvent(new Event("input", { bubbles: true }));
      slider.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await settle();
    expect(one.state.asked.at(-1)).toEqual({ action: "set", id: "a", part: "1", trait: "level", value: 30 });
    expect(card?.textContent).toMatch(/Set to 30% here, \d\d:\d\d/);
  });

  it("says what a press did no more once it was switched elsewhere, also when it is so again", async () => {
    const one = await page({ things: HOME });
    const said = (): string | null | undefined =>
      document.getElementById(one.switchOf("Shelf")?.getAttribute("aria-describedby") ?? "")?.textContent;
    const elsewhere = (value: boolean): void => {
      one.state.things = one.state.things.map((it) =>
        it.id === "b" ? { ...it, has: it.has.map((has) => (has.trait === "onOff" ? { ...has, value } : has)) } : it,
      );
    };
    await clickSettled(one.switchOf("Shelf"));
    expect(said()).toMatch(/^Switched on here, \d\d:\d\d$/);
    // Every press reads the home again: switched off somewhere else, the line of the press here goes.
    elsewhere(false);
    await clickSettled(one.switchOf("Kettle"));
    expect([one.switchOf("Shelf")?.getAttribute("aria-checked"), said()]).toEqual(["false", ""]);
    elsewhere(true);
    await clickSettled(one.switchOf("Kettle"));
    expect([one.switchOf("Shelf")?.getAttribute("aria-checked"), said()]).toEqual(["true", ""]);
  });

  it("calls a thing in the list and on its card as its line does, and several of one name each by which it is", async () => {
    const one = await page({ things: [thing("u", { room: "Hall" }), thing("x", { name: "Spare" }), thing("y", { name: "Spare" })] });
    // One that nobody named is a light, under its room: the room is not said again.
    const unnamed = one.switchOf("Light")?.closest(".home-card-listed");
    expect(unnamed?.querySelector(".home-card-name")?.textContent).toBe("Light");
    expect([...one.view.querySelectorAll('[role="switch"]')].map((it) => it.getAttribute("aria-label"))).toEqual(
      expect.arrayContaining(["Spare: Switch 1", "Spare: Switch 2"]),
    );
    await openOne(one, "Spare");
    const cards = [...one.dialog().querySelectorAll(".home-card")].map((card) => [
      document.getElementById(card.getAttribute("aria-labelledby") ?? "")?.textContent,
      card.querySelector('[role="switch"]')?.getAttribute("aria-label"),
    ]);
    expect(cards).toEqual([
      ["Spare 1", "Spare 1: Switch"],
      ["Spare 2", "Spare 2: Switch"],
    ]);
  });

  it("an opened thing that does not answer keeps its card, which says so and when it was last heard", async () => {
    const one = await page({ things: HOME });
    // Why its switch stands still is said of the switch too, and not in the head's words alone.
    const porch = one.switchOf("Porch");
    expect(porch?.getAttribute("title")).toBe("Porch. Cannot be reached");
    const described = (porch?.getAttribute("aria-describedby") ?? "").split(" ").map((id) => document.getElementById(id)?.textContent);
    expect(described).toContain("Cannot be reached");
    await openOne(one, "Porch");
    const card = one.dialog().querySelector(".home-card");
    expect(card?.classList.contains("home-card-out")).toBe(true);
    expect(card?.querySelector(".home-card-state")?.textContent).toBe("Cannot be reached");
    expect(card?.querySelector<HTMLButtonElement>('[role="switch"]')?.disabled).toBe(true);
    expect(card?.querySelector(".home-card-foot")?.textContent).toMatch(/^Last known/);
    // What to do about it is said once, under the card.
    expect(one.dialog().textContent).toContain("Does not answer. Is it switched off at the wall?");
  });

  it("one of them is renamed, said what it holds, and taken out", async () => {
    const one = await page({ things: HOME, isTold: false });
    await openOne(one, "Kettle");
    await one.type("name", "Tea");
    await one.inDialog("Save");
    expect(one.state.asked.at(-1)).toEqual({ action: "change", id: "p", name: "Tea" });
    await pick(one.dialog().querySelector(".select-trigger"), "alwaysOn");
    expect(one.state.asked.at(-1)).toEqual({ action: "change", id: "p", holds: "alwaysOn" });
    await one.inDialog("Remove");
    expect(one.title()).toBe("Take Tea out of your home?");
    await one.inDialog("Remove");
    expect(one.state.things.some(({ id }) => id === "p")).toBe(false);
    expect(one.said).toEqual(["Tea is taken out of your home. It could not be told: reset it before you add it anywhere again."]);
  });

  it("says in words why a name with a character that is not seen is not taken, and asks the home nothing", async () => {
    const one = await page({ things: [thing("a", { name: "Ceiling", room: "Hall" })] });
    await openOne(one, "Ceiling");
    const asked = one.state.asked.length;
    // A mark that turns the line around: the name would read as another.
    await one.type("name", "Ceil\u202eing");
    await one.inDialog("Save");
    expect(one.dialog().textContent).toContain("A thing has a name of 1 to 32 characters, none of them hidden");
    expect(one.state.asked).toHaveLength(asked);
  });

  it("takes a long name or room as it was typed or not at all, and cuts neither", async () => {
    const long = "A room with a name that is far too long";
    const one = await page({ things: [thing("a", { name: "Ceiling", room: "Hall" })] });
    await openOne(one, "Ceiling");
    for (const field of ["name", "room"])
      expect(one.dialog().querySelector(`input[name="${field}"]`)?.hasAttribute("maxlength")).toBe(false);
    const asked = one.state.asked.length;
    await one.type("room", long);
    await one.inDialog("Save");
    expect(one.dialog().querySelector<HTMLInputElement>('input[name="room"]')?.value).toBe(long);
    expect(one.dialog().textContent).toContain("A room has a name of 1 to 32 characters, none of them hidden");
    expect(one.state.asked).toHaveLength(asked);
  });

  it("says at a name that another room has it too", async () => {
    const one = await page({ things: [thing("a", { name: "Lamp", room: "Hall" }), thing("b", { name: "lamp", room: "Kitchen" })] });
    await openOne(one, "Lamp");
    expect(one.dialog().textContent).toContain("Kitchen");
  });

  it("several that are one stay one, whatever they are called next", async () => {
    const one = await page({ things: [thing("a", { name: "Ceiling", room: "Hall" }), thing("b", { name: "Ceiling", room: "Hall" })] });
    await openOne(one, "Ceiling");
    await one.type("name", "ceiling");
    await one.inDialog("Save");
    expect(one.state.asked).toEqual([
      { action: "change", id: "a", name: "ceiling", together: true },
      { action: "change", id: "b", name: "ceiling", together: true },
    ]);
  });

  it("what a bridge brought is taken out with the bridge, once that is said", async () => {
    const one = await page({ things: HOME, others: ["b"] });
    await openOne(one, "Kettle");
    await one.inDialog("Remove");
    await one.inDialog("Remove");
    expect(one.dialog().textContent).toContain("It came with b");
    await one.inDialog("Remove them all");
    expect(one.state.asked.at(-1)).toEqual({ action: "remove", id: "p", withOthers: true });
    expect(one.view.querySelector("dialog")).toBeNull();
  });

  it("a dead one is replaced by one of its kind", async () => {
    const one = await page({ things: [...HOME, thing("n", { isNew: true })], isTold: false });
    await openOne(one, "Porch");
    await one.press("Replace it with a new one");
    const offered = [...one.dialog().querySelectorAll(".choices button")].map((line) => line.querySelector("span")?.textContent);
    expect(offered).toEqual(["Light", "Sofa lamp", "Shelf"]);
    await one.choose("Light");
    expect(one.state.asked.at(-1)).toEqual({ action: "replace", id: "c", by: "n" });
    expect(one.said[0]).toContain("reset it");
    expect(one.view.querySelector("dialog")).toBeNull();
  });
});

it("getting started offers the same window, and goes on once there is a light", async () => {
  const { client } = thingsOwner({ comes: [thing("a", { isNew: true })] });
  const done = vi.fn();
  const view = await mountSettled(
    <InWorkspace client={client}>
      <LightsStep {...({ onDone: done } as unknown as Parameters<typeof LightsStep>[0])} />
    </InWorkspace>,
  );
  expect(button(view, "Continue")).toBeUndefined();
  await clickSettled(button(view, "Add a light or plug"));
  await vi.waitFor(async () => {
    await settle();
    expect(view.querySelector("dialog h2")?.textContent).toBe("Is it new?");
  });
});

describe("what the home draws", () => {
  const METER = [
    { part: "1", trait: "onOff" as const, value: true },
    { part: "1", trait: "power" as const, value: 800 },
  ];
  const DAYS = [0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 1.25].map((kWh, at) => ({ day: `2026-12-${String(at + 8).padStart(2, "0")}`, kWh }));
  const USED = { watts: 800, today: 1.25, usual: 0.9, days: DAYS };

  it("is asked about once one that measures has its place, and never kept unasked", async () => {
    for (const [answer, remember] of [
      ["Yes, for a year", "year"],
      ["No", undefined],
    ] as const) {
      const one = await page({
        comes: [thing("p", { kind: "plug", isNew: true, has: METER })],
        wordedBy: { is: "model", name: "a-model" },
      });
      await addNew(one);
      await pass();
      await one.inDialog("Yes, this one");
      await one.type("room", "Hall");
      await one.inDialog("Next");
      await one.choose("A heater");
      expect(one.dialog().textContent).toContain("Remember its power?");
      expect(one.dialog().textContent).toContain("a-model, which does not run in your home");
      await one.choose(answer);
      expect(one.title()).toBe("It is yours");
      expect(one.state.things[0]?.remember).toBe(remember);
    }
  });

  it("stands under the rooms, by the home and each of them", async () => {
    const one = await page({
      things: [thing("p", { kind: "plug", name: "Kettle", room: "Kitchen", has: METER })],
      power: { places: [], home: USED, rooms: [{ room: "Kitchen", ...USED }], things: [] },
    });
    expect(one.view.textContent).toContain("The whole home");
    expect(one.view.textContent).toContain("1.25\u00a0kWh today, by now it is usually 0.9\u00a0kWh. 4.25\u00a0kWh in seven days");
    expect((await page({ things: [thing("a", { name: "Lamp", room: "Hall" })] })).view.textContent).not.toContain("The whole home");
  });

  it("is said of one of them, which may stand for the whole home and be forgotten", async () => {
    const one = await page({
      things: [thing("m", { kind: "meter", name: "Main", room: "Hall", has: [{ part: "", trait: "power", value: 800 }] })],
      power: { places: [], rooms: [], things: [{ id: "m", name: "Main", watts: 800, days: [], isLearning: true }] },
    });
    await clickSettled(one.view.querySelector('button[aria-label="Open Main"]'));
    await vi.waitFor(async () => {
      await settle();
      expect(one.view.querySelector("dialog")?.textContent).toContain("Still learning what it uses");
    });
    // It has no card whose head would say its name: the window is called by that, and not by "Meter" alone.
    expect(one.title()).toBe("Main");
    await pick(one.dialog().querySelector(".select-trigger"), "month");
    expect(one.state.asked.at(-1)).toEqual({ action: "change", id: "m", remember: "month" });
    await clickSettled(one.switchOf("It measures the whole home"));
    expect(one.state.asked.at(-1)).toEqual({ action: "change", id: "m", whole: true });
    // What would be deleted is asked about first.
    await pick(one.dialog().querySelector(".select-trigger"), "");
    expect(one.state.asked.at(-1)).toEqual({ action: "change", id: "m", whole: true });
    expect(one.title()).toBe("Delete what is remembered of it?");
    await one.inDialog("Cancel");
    expect(one.state.things[0]?.remember).toBe("month");
    await pick(one.dialog().querySelector(".select-trigger"), "");
    await one.inDialog("Delete");
    expect(one.state.asked.at(-1)).toEqual({ action: "change", id: "m", remember: null });
  });

  it("is one sum of several that are one, and a month in place of a year is asked about", async () => {
    const both = ["a", "b"].map((id) =>
      thing(id, { kind: "meter", name: "Rack", room: "Hall", has: METER, ...(id === "a" ? { remember: "year" as const } : {}) }),
    );
    const one = await page({
      things: both,
      power: {
        ...{ places: [], rooms: [] },
        things: [
          { id: "a", name: "Rack", ...USED },
          { id: "b", name: "Rack", watts: 5, days: [], unremembered: 1 },
        ],
      },
    });
    await clickSettled(one.view.querySelector('button[aria-label="Open Rack"]'));
    await vi.waitFor(async () => {
      await settle();
      expect(one.dialog().textContent).toContain("in seven days · without 1 that is not remembered");
    });
    expect(one.dialog().querySelector(".select-trigger")?.textContent).toBe("No");
    await pick(one.dialog().querySelector(".select-trigger"), "month");
    expect(one.title()).toBe("Delete what is remembered of it?");
    await one.inDialog("Delete");
    expect(one.state.things.map(({ remember }) => remember)).toEqual(["month", "month"]);
  });
});

describe("the home's Home Assistant", () => {
  const [HALL, KITCHEN] = ["hall", "Kitchen"];
  const comes = () => [
    thing("ha:home/1", { name: "Ceiling", foreign: true, area: HALL, isNew: true }),
    thing("ha:home/2", {
      name: "Heater",
      foreign: true,
      area: KITCHEN,
      isNew: true,
      kind: "plug",
      has: [{ part: "1", trait: "power", value: 4 }],
    }),
    thing("ha:home/3", { name: "Attic motion", foreign: true, isNew: true, kind: "sensor", has: [] }),
  ];
  const opened = async (given: Parameters<typeof page>[0] = {}) => {
    const windows = vi.spyOn(window, "open").mockReturnValue(null);
    const one = await page({ comes: comes(), systems: [{ url: "http://10.0.0.2:8123" }], ...given });
    return { ...one, windows, address: () => one.dialog().querySelector<HTMLInputElement>('input[name="address"]')?.value };
  };

  it("lets Tavi in on its own page, and brings what is ticked into its rooms and plugs at once", async () => {
    const one = await opened();
    await one.openAdd();
    expect(one.dialog().textContent).toContain("Found on your network");
    await one.choose("Home Assistant");
    expect(one.dialog().textContent).toContain("They stay in Home Assistant and keep working there.");
    expect(one.address()).toBe("http://10.0.0.2:8123");
    await one.inDialog("Sign in to Home Assistant");
    expect(one.state.asked.at(-1)).toEqual({ action: "connect", url: "http://10.0.0.2:8123", origin: window.location.origin });
    expect(one.windows.mock.calls.at(-1)?.[0]).toBe("http://10.0.0.2:8123/auth/authorize");
    // Where the browser opened none, there is the link.
    expect(one.dialog().querySelector("a")?.href).toBe("http://10.0.0.2:8123/auth/authorize");
    await pass(3);
    expect(one.title()).toBe("Check the list");
    const rooms = [...one.dialog().querySelectorAll<HTMLInputElement>('input[aria-label^="Its room here"]')].map(({ value }) => value);
    // The room here that is called so; what stands in none there is left until somebody ticks it.
    expect(rooms).toEqual(["Hall", "Kitchen"]);
    await one.inDialog("Bring 2 things");
    expect(one.state.asked.at(-1)).toEqual({
      action: "change-all",
      things: [
        { id: "ha:home/1", room: "Hall" },
        { id: "ha:home/2", room: "Kitchen" },
      ],
    });
    expect(one.title()).toBe("What is plugged in?");
    const [holds, remember] = one.dialog().querySelectorAll("button[data-value]");
    await pick(holds ?? null, "heater");
    await pick(remember ?? null, "month");
    await one.inDialog("Next");
    expect(one.state.asked.at(-1)).toEqual({
      action: "change-all",
      things: [{ id: "ha:home/2", holds: "heater", remember: "month" }],
    });
    expect(one.title()).toBe("It is yours");
    await one.inDialog("Done");
    expect(one.view.textContent).toContain("Attic motion");
  });

  it("says who said no, and what was typed wrong", async () => {
    const one = await opened({ systems: [], connects: [{ how: "failed", why: "refused" }] });
    await one.openAdd();
    await one.choose("Home Assistant");
    await one.type("address", "my house");
    await one.inDialog("Sign in to Home Assistant");
    expect(one.dialog().textContent).toContain("That is not the address of a Home Assistant");
    expect(one.windows).not.toHaveBeenCalled();
    await one.type("address", "http://ha.local:8123");
    await one.inDialog("Sign in to Home Assistant");
    await pass();
    expect(one.dialog().textContent).toContain("You did not let Tavi in. Nothing was changed.");
    expect(one.address()).toBe("http://ha.local:8123");
  });

  it("goes back to the address where a person meant another one", async () => {
    const one = await opened({ connects: [{ how: "waiting" }] });
    await one.openAdd();
    await one.choose("Home Assistant");
    await one.inDialog("Sign in to Home Assistant");
    expect(one.address()).toBeUndefined();
    await one.inDialog("Another address");
    await one.type("address", "http://ha.local:8123");
    await one.inDialog("Sign in to Home Assistant");
    expect(one.state.asked.at(-1)).toMatchObject({ action: "connect", url: "http://ha.local:8123" });
  });

  it("asks for the room of what measures one before anything is sent, and lets only a light say which it is", async () => {
    const one = await opened({
      blinks: false,
      comes: [
        thing("ha:home/1", { name: "Lamp", foreign: true, isNew: true }),
        thing("ha:home/2", { name: "Warmth", foreign: true, isNew: true, kind: "sensor", has: [], needsRoom: true }),
      ],
    });
    await one.openAdd();
    await one.choose("Home Assistant");
    await one.inDialog("Sign in to Home Assistant");
    await pass(3);
    const labelled = (label: string) => one.dialog().querySelector<HTMLElement>(`[aria-label="${label}"]`);
    expect(labelled("Blink it: Warmth")).toBeNull();
    await clickSettled(labelled("Blink it: Lamp"));
    expect(one.dialog().textContent).toContain("It cannot show which one it is, or did not answer.");
    const [lamp, warmth] = one.dialog().querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
    expect([lamp?.checked, warmth?.checked]).toEqual([true, false]);
    await clickSettled(warmth);
    const asked = one.state.asked.length;
    await one.inDialog("Bring 2 things");
    expect(one.state.asked).toHaveLength(asked);
    expect(one.dialog().textContent).toContain("It measures the room it is in: say which that is");
    const room = labelled("Its room here: Warmth");
    expect(document.activeElement).toBe(room);
    expect(room?.getAttribute("aria-invalid")).toBe("true");
    await fill(room, "Attic");
    await one.inDialog("Bring 2 things");
    expect(one.state.asked.at(-1)).toMatchObject({
      action: "change-all",
      things: [{ id: "ha:home/1" }, { id: "ha:home/2", room: "Attic" }],
    });
  });

  it("is on the list with how it is, signed in at again, and let go of", async () => {
    const there = { ...thing("ha:home/1", { name: "Ceiling", room: "Hall" }) };
    const one = await opened({ things: [there], homeAssistant: { url: "http://ha.local:8123", how: "signedOut" }, comes: [] });
    expect(one.view.textContent).toContain("Lets Tavi in no more. Sign in there again");
    await one.press("Open Home Assistant");
    await vi.waitFor(async () => {
      await settle();
      expect(one.view.querySelector("dialog")).not.toBeNull();
    });
    expect(one.address()).toBe("http://ha.local:8123");
    await one.inDialog("Disconnect");
    expect(one.dialog().textContent).toContain("In Home Assistant they stay as they are.");
    await one.inDialog("Disconnect");
    expect(one.state.asked.at(-1)).toEqual({ action: "disconnect" });
    expect(one.view.textContent).not.toContain("Ceiling");
  });
});
