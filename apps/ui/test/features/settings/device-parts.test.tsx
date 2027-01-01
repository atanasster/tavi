// @vitest-environment jsdom
import type { HardwareHome, HardwareShown, ShownDeviceSetting } from "@tavi/contracts";
import { act } from "react";
import { describe, expect, it, vi } from "vitest";

import { LIVE_POLL_MS } from "../../../src/hooks/use-poll.js";
import { close, offered, offeredWords, open, pick, selected } from "../../pick.js";
import { button, clickSettled, fill, settle } from "../../support/dom.js";
import { AT, GREENHOUSE, HALL, hardware, listed } from "../../support/hardware.js";
import { choiceOf as combo, groupOf, rowIn } from "../../support/setting-rows.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** The ticks of one row of a table: what each is for, and how it is. */
const ticks = (view: HTMLElement, table: string, who: string): readonly HTMLInputElement[] =>
  [...view.querySelectorAll<HTMLInputElement>(`table[aria-label="${table}"] input`)].filter(
    (one) => one.getAttribute("aria-label")?.startsWith(`${who}: `) === true,
  );
const tick = (view: HTMLElement, table: string, who: string, what: string): HTMLInputElement | undefined =>
  ticks(view, table, who).find((one) => one.getAttribute("aria-label") === `${who}: ${what}`);

describe("Settings → Home devices, a device's screen", () => {
  const HOME: Omit<HardwareHome, "device"> = {
    readings: [],
    rooms: [],
    comfortable: {},
    otherwise: [],
    screens: [{ id: "hall", name: "Hall", shows: ["temperature"], asked: ["of:turbidity", "co2"] }],
    has: [{ kind: "temperature" }, { kind: "doors" }, { kind: "presence" }, { kind: "of:turbidity", title: "Cloudiness" }],
    reads: true,
  };

  it("shows of the home what somebody lets it, each kind by itself", async () => {
    const { view, asked } = await hardware({ at: "hall/screen", home: HOME });
    expect(view.textContent).toContain("shows it for 5 minutes after that");
    // What it was let show and the home has no more can still be ended.
    const kinds = ["Temperature", "CO₂", "Doors and windows", "Whether somebody is in", "Cloudiness"];
    expect([...view.querySelectorAll(".setting-name")].map((one) => one.textContent)).toEqual(kinds);
    expect(kinds.map((kind) => combo(view, kind)?.textContent)).toEqual([
      "Always",
      "When somebody asks",
      "Never",
      "Never",
      "When somebody asks",
    ]);
    await pick(combo(view, "Doors and windows"), "asked");
    await pick(combo(view, "Cloudiness"), "always");
    await pick(combo(view, "Temperature"), "never");
    const asks = { action: "screen", id: "hall", screen: "hall" };
    expect(asked).toEqual([
      { ...asks, kinds: ["doors"], on: true, asked: true },
      { ...asks, kinds: ["of:turbidity"], on: true },
      { ...asks, kinds: ["temperature"], on: false, asked: false },
    ]);
  });

  it("says what a device tells of once its screen shows what the rooms draw, and only where a meter is in the home", async () => {
    const says = "says, when it is asked, what the whole home and each thing draw";
    const has = [{ kind: "temperature" } as const, { kind: "of:homePower" } as const];
    const { view } = await hardware({ at: "hall/screen", home: { ...HOME, has } });
    expect(view.textContent).toContain(says);
    expect(rowIn(view, "Power").textContent).toContain("Never");
    expect((await hardware({ at: "hall/screen", home: HOME })).view.textContent).not.toContain(says);
  });

  it("says so where the home has nothing to show yet, or the device no such screen", async () => {
    const screens = [{ id: "hall", name: "Hall", shows: [], asked: [] }];
    expect((await hardware({ at: "hall/screen", home: { ...HOME, has: [], screens } })).view.textContent).toContain(
      "Your home has nothing for a screen yet.",
    );
    expect((await hardware({ at: "greenhouse/screen", home: HOME })).view.textContent).toContain("has no screen that shows your home");
  });

  it("is counted on the device's page, and led to only where there is one", async () => {
    const { view } = await hardware({ at: "hall", home: HOME });
    expect(view.querySelector('a[href="/settings/hardware/hall/screen"]')?.textContent).toContain("Shows 3 readings");
    const other = await hardware({ at: "greenhouse", home: HOME });
    expect(other.view.querySelector('a[href="/settings/hardware/greenhouse/screen"]')).toBeNull();
  });
});

describe("Settings → Home devices, a device's voice", () => {
  it("is a language and a voice, each saved as it is chosen", async () => {
    const speaking = { ...GREENHOUSE, language: "bg" as const, voice: "ivan" };
    const { view, asked } = await hardware({ at: "greenhouse/voice", devices: [speaking], voices: [{ name: "maria", lang: "bg" }] });
    await open(combo(view, "Voice"));
    // One that is not set up any more is still its own.
    expect(offered().map(([value]) => value)).toEqual(["", "maria", "ivan"]);
    await close();
    await pick(combo(view, "Voice"), "maria");
    await pick(combo(view, "Language"), "");
    expect(asked).toEqual([
      { action: "speech", id: "greenhouse", voice: "maria" },
      { action: "speech", id: "greenhouse", language: null },
    ]);
  });

  it("is typed for a device that speaks for itself", async () => {
    const { view, asked, press } = await hardware({ at: "hall/voice", devices: [HALL], voices: [{ name: "maria", lang: "bg" }] });
    await fill(view.querySelector('input[name="voice"]'), "piper-ivan");
    await press("Save");
    expect(asked).toEqual([{ action: "speech", id: "hall", voice: "piper-ivan" }]);
  });
});

describe("Settings → Home devices, who can use a device", () => {
  const ADA = { holder: { kind: "person", id: "operator" }, name: "Ada", can: ["see", "read"] } as const;
  const ITSELF = { holder: { kind: "device", id: "greenhouse" }, name: "Greenhouse", can: ["see", "read"] } as const;
  const permits = (...some: HardwareShown["permits"]): HardwareShown["permits"] => [...some];

  it("is a table of whose chats may what, each tick saved as it is made", async () => {
    const { view, asked } = await hardware({
      at: "hall/who",
      permits: permits(ADA, { ...ITSELF, can: [] }, { holder: { kind: "device", id: "hall" }, name: "Hall", can: ["see", "read"] }),
    });
    const TABLE = "Whose chats are told of Hall";
    const rows = [...view.querySelectorAll(`table[aria-label="${TABLE}"] tbody th`)].map((one) => one.textContent);
    expect(rows).toEqual(["Ada's chats", "The chat of Greenhouse", "Its own chat"]);
    const heads = [...view.querySelectorAll(`table[aria-label="${TABLE}"] thead th`)].map((one) => one.textContent);
    expect(heads).toEqual(["Chats", "Knows of it", "Reads it", "Uses it", "Learns whether somebody is there"]);
    // It is always told of itself, but for who is there.
    expect(ticks(view, TABLE, "Its own chat").map(({ checked, disabled }) => [checked, disabled])).toEqual([
      [true, true],
      [true, true],
      [false, false],
    ]);
    await clickSettled(tick(view, TABLE, "The chat of Greenhouse", "Reads it"));
    // What one reads of, one knows of.
    expect(ticks(view, TABLE, "The chat of Greenhouse").map(({ checked }) => checked)).toEqual([true, true, false, false]);
    expect(view.textContent).toContain("Saved for Greenhouse.");
    // Nothing is read of what one is not told is there.
    await clickSettled(tick(view, TABLE, "Ada's chats", "Knows of it"));
    expect(ticks(view, TABLE, "Ada's chats").map(({ checked }) => checked)).toEqual([false, false, false, false]);
    expect(asked).toEqual([
      { action: "permit", id: "hall", who: "device:greenhouse", can: ["see", "read"] },
      { action: "permit", id: "hall", who: "person:operator", can: [] },
    ]);
  });

  it("lets a device's own chat use what the device does itself, where it does something", async () => {
    const { view, asked } = await hardware({ at: "greenhouse/who", permits: permits(ITSELF) });
    const uses = tick(view, "Whose chats are told of Greenhouse", "Its own chat", "Uses it");
    expect(uses?.checked).toBe(false);
    await clickSettled(uses);
    expect(asked).toEqual([{ action: "permit", id: "greenhouse", who: "device:greenhouse", can: ["see", "read", "operate"] }]);
  });

  it("lets others look through its camera, only where it has one", async () => {
    const looks = async (capabilities: readonly string[]) => {
      const seeing = { ...listed, declares: { ...listed.declares, capabilities } } as typeof listed;
      const { view, asked } = await hardware({
        at: "greenhouse/who",
        devices: [{ ...GREENHOUSE, manifests: [seeing] }],
        permits: permits(ADA, ITSELF),
      });
      const of = (who: string) => tick(view, "Whose chats are told of Greenhouse", who, "Looks through its camera");
      return { asked, others: of("Ada's chats"), itself: of("Its own chat") };
    };
    expect((await looks(["speaks"])).others).toBeUndefined();
    const { asked, others, itself } = await looks(["speaks", "sees"]);
    expect(itself).toBeUndefined();
    await clickSettled(others);
    expect(asked).toEqual([{ action: "permit", id: "greenhouse", who: "person:operator", can: ["see", "read", "look"] }]);
  });

  it("lets a member hear of its faults and of nothing else, where it says which it has", async () => {
    const TABLE = "Whose chats are told of Greenhouse";
    const faults = "Is told its faults";
    const kid = { holder: { kind: "person", id: "kid" }, name: "Mia", can: [], member: true } as const;
    const boiler = { ...GREENHOUSE, hasFaults: true as const };
    const given = permits(ADA, { ...kid, can: ["faults"] }, ITSELF);
    const { view, asked } = await hardware({ at: "greenhouse/who", devices: [boiler], permits: given });
    const names = (who: string) => ticks(view, TABLE, who).map((one) => one.getAttribute("aria-label")?.split(": ")[1]);
    expect(names("Mia's chats")).toEqual([faults]);
    expect(names("Its own chat")).not.toContain(faults);
    expect(view.textContent).toContain("the code and the day, and never the hour");
    // Who reads the device reads its faults. Who is told of it no more may still be told of those.
    const ada = () => tick(view, TABLE, "Ada's chats", faults);
    expect([ada()?.checked, ada()?.disabled]).toEqual([true, true]);
    await clickSettled(tick(view, TABLE, "Ada's chats", "Reads it"));
    expect([ada()?.checked, ada()?.disabled]).toEqual([false, false]);
    await clickSettled(ada());
    await clickSettled(tick(view, TABLE, "Ada's chats", "Knows of it"));
    expect(ada()?.checked).toBe(true);
    await clickSettled(tick(view, TABLE, "Mia's chats", faults));
    const permit = { action: "permit", id: "greenhouse" };
    expect(asked).toEqual([
      { ...permit, who: "person:operator", can: ["see"] },
      { ...permit, who: "person:operator", can: ["see", "faults"] },
      { ...permit, who: "person:operator", can: ["faults"] },
      { ...permit, who: "person:kid", can: [] },
    ]);
    const none = await hardware({ at: "greenhouse/who", permits: permits(ADA, ITSELF) });
    expect(tick(none.view, TABLE, "Ada's chats", faults)).toBeUndefined();
    expect(none.view.textContent).not.toContain("never the hour");
  });

  it("says whom its own chat may write to: another device, and a chat with a name", async () => {
    const { view, reaches } = await hardware({ at: "hall/who", named: [{ taskId: "t-home", handle: "home" }] });
    const TABLE = "What the chat of Hall may write to";
    const rows = [...view.querySelectorAll(`table[aria-label="${TABLE}"] tbody th`)].map((one) => one.textContent);
    expect(rows).toEqual(["home", "greenhouse (a device)"]);
    await clickSettled(tick(view, TABLE, "greenhouse (a device)", "Asks it, and is answered"));
    expect(reaches).toEqual([{ workspaceId: "default", from: "hall", to: "greenhouse", can: ["ask"] }]);
    const alone = await hardware({ at: "hall/who", devices: [HALL] });
    expect(alone.view.textContent).toContain("There is no other device yet, and none of your chats has a short name.");
  });

  it("picks the tools its own chat may use from a list, eight at most, and none for as the home", async () => {
    const tools = ["home.read", "memory.search", "reminders.list", ...Array.from({ length: 7 }, (_, at) => `web.tool${at}`)];
    const { view, asked, press, dialog, inDialog } = await hardware({ at: "hall/who", tools });
    const row = rowIn(groupOf(view, "Its own chat"), "The only tools its chat may use");
    expect(row.textContent).toContain("As the rest of your home");
    await press("Choose…");
    const boxes = () => [...dialog().querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
    expect(boxes()).toHaveLength(10);
    await fill(dialog().querySelector('input[type="search"]'), "reminders");
    expect(boxes()).toHaveLength(1);
    await clickSettled(boxes()[0]);
    await fill(dialog().querySelector('input[type="search"]'), "");
    for (const at of [0, 1, 3, 4, 5, 6, 7]) await clickSettled(boxes()[at]);
    expect(boxes().filter(({ disabled }) => disabled)).toHaveLength(2);
    await inDialog("Use only these 8");
    expect(asked).toEqual([{ action: "speech", id: "hall", tools: expect.arrayContaining(["reminders.list", "home.read"]) }]);
    const own = await hardware({ at: "hall/who", tools, devices: [{ ...HALL, voiceCore: ["home.read"] }] });
    expect(rowIn(own.view, "The only tools its chat may use").textContent).toContain("1 tool");
    await own.press("Choose…");
    await clickSettled(own.dialog().querySelector("input:checked"));
    await own.inDialog("Use the same as my home");
    expect(own.asked).toEqual([{ action: "speech", id: "hall", tools: null }]);
  });
});

describe("Settings → Home devices, all that a device is set to", () => {
  const plain = { board: null, restarts: false, pinned: false, waits: false, held: false } as const;
  const lets = { level: "preference", leastLevel: "preference" } as const;

  it("shows what is in force beside what was wanted, and leaves alone what is changed at it", async () => {
    const { view, asked } = await hardware({
      at: "hall/settings",
      settings: {
        connected: false,
        settings: [
          {
            ...{ ...plain, ...lets, id: "volume", type: "integer", min: 0, max: 100, unit: "%", wanted: 95 },
            said: { value: 80, status: "clamped", at: AT },
          },
          { ...plain, ...lets, id: "colour", title: "Glow", type: "string", values: ["warm", "cold"], default: "warm", board: "ear" },
          {
            ...plain,
            id: "greets",
            type: "boolean",
            level: "behaviour",
            leastLevel: "behaviour",
            default: true,
            wanted: false,
            waits: true,
          },
          { ...plain, id: "camera_on", type: "boolean", level: "private", leastLevel: "private", default: false },
        ],
      },
    });
    expect(view.textContent).toContain("It is not connected: this is what it said last.");
    const names = ["Volume", "Glow, on ear", "greets", "camera_on"];
    expect([...view.querySelectorAll(".setting-group > h2")].map((one) => one.textContent)).toEqual(names);
    const value = (name: string) => rowIn(groupOf(view, name), "Set to");
    expect(names.map((name) => value(name).querySelector(".setting-help")?.textContent)).toEqual([
      "In force: 80%. That is the nearest it allows. You wanted 95%.",
      "The device has not said yet what is in force.",
      "The device has not said yet what is in force. Wanted: off, once the device takes it.",
      "The device has not said yet what is in force. It is changed at the device alone, for privacy.",
    ]);
    await clickSettled(rowIn(groupOf(view, "Volume"), "Go back to this when it is changed at the device").querySelector('[role="switch"]'));
    await pick(combo(groupOf(view, "Glow, on ear"), "Set to"), "cold");
    await clickSettled(value("greets").querySelector('[role="switch"]'));
    await pick(combo(groupOf(view, "Volume"), "Who may change it"), "behaviour");
    expect(value("camera_on").querySelector("input, button")).toBeNull();
    const set = { action: "set", id: "hall" };
    expect(asked).toEqual([
      { ...set, setting: "volume", pinned: true },
      { ...set, setting: "colour", board: "ear", value: "cold" },
      { ...set, setting: "greets", value: true },
      { ...set, setting: "volume", level: "behaviour" },
    ]);
  });

  it("draws a setting that nobody wrote a page for by the form of its value alone", async () => {
    const said = (value: number) => ({ said: { value, status: "applied" as const, at: AT } });
    const made: ShownDeviceSetting[] = [
      // A cluster of a maker's own, and two of Tavi's that were typed until a slider went by bounds.
      { ...plain, ...lets, id: "strength", title: "Strength", type: "integer", min: 0, max: 10, ...said(3) },
      { ...plain, ...lets, id: "turned", type: "integer", min: 0, max: 270, step: 90, unit: "deg", ...said(90) },
      { ...plain, ...lets, id: "temperature_offset", type: "number", min: -10, max: 10, step: 0.1, unit: "Cel", ...said(-1.5) },
      // One that has no bounds is typed, and so is one that the device has not said.
      { ...plain, ...lets, id: "gain", type: "number", ...said(2) },
      { ...plain, ...lets, id: "reach", type: "integer", min: 1, max: 8 },
    ];
    const { view, asked } = await hardware({ at: "hall/settings", settings: { connected: true, settings: made } });
    const slider = (name: string) => rowIn(groupOf(view, name), "Set to").querySelector<HTMLInputElement>('input[type="range"]');
    expect(["Strength", "turned", "temperature_offset"].map((name) => [slider(name)?.min, slider(name)?.max, slider(name)?.step])).toEqual([
      ["0", "10", "1"],
      ["0", "270", "90"],
      ["-10", "10", "0.1"],
    ]);
    expect(slider("turned")?.getAttribute("aria-valuetext")).toBe("90°");
    expect([slider("gain"), slider("reach")]).toEqual([null, null]);
    const strength = slider("Strength") as HTMLInputElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(strength, "7");
      strength.dispatchEvent(new Event("input", { bubbles: true }));
      await Promise.resolve();
    });
    await act(async () => strength.dispatchEvent(new Event("change", { bubbles: true })));
    await settle();
    expect(asked).toEqual([{ action: "set", id: "hall", setting: "strength", value: 7 }]);
  });

  it("offers how often in minutes and hours, and not in seconds", async () => {
    const often: ShownDeviceSetting = {
      ...{ ...plain, ...lets, id: "rhythm", title: "Measure every", type: "integer", min: 60, max: 3_600, unit: "s", default: 600 },
      said: { value: 600, status: "applied", at: AT },
    };
    const { view, asked, press } = await hardware({ at: "hall/settings", settings: { connected: true, settings: [often] } });
    const choice = () => combo(groupOf(view, "Measure every"), "Set to");
    expect(choice()?.textContent).toBe("10 minutes");
    await open(choice());
    expect(offeredWords()).toEqual([
      ...["1 minute", "2 minutes", "5 minutes", "10 minutes", "15 minutes", "20 minutes", "30 minutes", "1 hour", "Another…"],
    ]);
    const another = offered().at(-1)?.[0] ?? "";
    await close();
    await pick(choice(), "1800");
    await pick(choice(), another);
    await fill(view.querySelector("input[inputmode]"), "420");
    await press("Save");
    const set = { action: "set", id: "hall", setting: "rhythm" };
    expect(asked).toEqual([
      { ...set, value: 1_800 },
      { ...set, value: 420 },
    ]);
  });

  it("goes on showing what it is set to, and what its rules did, while somebody looks", async () => {
    vi.useFakeTimers({ toFake: ["setInterval"] });
    try {
      for (const [part, reads] of [
        ["settings", { rules: 0, settings: 1 }],
        ["rules", { rules: 1, settings: 0 }],
      ] as const) {
        const { state } = await hardware({ at: `greenhouse/${part}` });
        expect(state.reads).toEqual(reads);
        await act(async () => await vi.advanceTimersByTimeAsync(LIVE_POLL_MS));
        await settle();
        expect(state.reads).toEqual({ rules: 2 * reads.rules, settings: 2 * reads.settings });
      }
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("Settings → Home devices, a device's rules", () => {
  it("has a button stop another device, and somebody who arrives be told something there", async () => {
    const hall = { id: "hall", name: "Hall", does: ["say", "wave"], readings: ["temperature"], senses: true, answers: true };
    const { view, asked, press, dialog, inDialog } = await hardware({
      at: "greenhouse/rules",
      rules: {
        rules: [
          {
            id: "rule-1",
            device: "greenhouse",
            when: { kind: "motion.fall" },
            does: { do: "tell", to: { kind: "chat", id: "t-1" }, words: "It fell" },
            names: { "t-1": "garden" },
            inForce: false,
            last: { at: AT, end: "could-not" },
          },
          {
            id: "rule-2",
            device: "greenhouse",
            when: { kind: "motion.tap" },
            does: { do: "call", device: "arm", tool: "pose", input: { name: "wave", steps: ["up", "down"] } },
            names: { arm: "Arm" },
            inForce: true,
          },
          { id: "rule-3", device: "greenhouse", when: { kind: "motion.tap" }, does: { do: "tell-private" }, names: {}, inForce: true },
        ],
        offers: {
          when: [{ kind: "button.pressed", button: "red" }, { kind: "presence.entered" }],
          suggested: [
            { when: { kind: "presence.entered" }, do: "say", to: "speaker", devices: ["hall"] },
            // There is no such device to do it at.
            { when: { kind: "button.pressed", button: "red" }, do: "stop", to: "mover", devices: [] },
          ],
          asks: true,
          // Two of one name are still two.
          devices: [hall, { ...hall, id: "hall-2" }],
          chats: [{ id: "t-1", handle: "garden" }],
        },
      },
    });
    const names = [...view.querySelectorAll(".setting-name")].map((one) => one.textContent);
    expect(names).toEqual(
      expect.arrayContaining([
        "When it falls: tell garden “It fell”",
        "When it is tapped: have Arm do pose (name: wave, steps: up,down)",
        "When it is tapped: tell a chat of the main admin’s",
        "A new rule",
        "When somebody arrives: have a device that speaks say something",
      ]),
    );
    const fell = rowIn(view, "When it falls: tell garden “It fell”").textContent;
    expect(fell).toContain("It cannot act as things are approved now");
    expect(fell).toContain("The last time it could not be done");
    const choice = (label: string) =>
      document.getElementById([...dialog().querySelectorAll("label")].find((one) => one.textContent === label)?.htmlFor ?? "");

    await press("Make a rule…");
    await pick(choice("When"), "0");
    await pick(choice("Then"), "stop:hall-2");
    // A stop always goes out: it has no condition.
    expect(dialog().textContent).not.toContain("Only while");
    await inDialog("Add this rule");
    await press("Fill in below: When somebody arrives: have a device that speaks say something");
    expect(["When", "Then"].map((label) => selected(choice(label)))).toEqual(["1", "call:hall:say"]);
    await fill(dialog().querySelector('input[name="words"]'), "Hello");
    await pick(choice("Only while"), "hall:below:temperature");
    await fill(dialog().querySelector('input[name="figure"]'), "18,5");
    await inDialog("Add this rule");
    await press("Remove the rule: When it falls: tell garden “It fell”");
    expect(asked).toEqual([
      {
        action: "add-rule",
        id: "greenhouse",
        rule: { when: { kind: "button.pressed", button: "red" }, does: { do: "stop", device: "hall-2" } },
      },
      {
        action: "add-rule",
        id: "greenhouse",
        rule: {
          when: { kind: "presence.entered" },
          does: { do: "call", device: "hall", tool: "say", input: { text: "Hello" } },
          while: { device: "hall", reading: "temperature", below: 18.5 },
        },
      },
      { action: "remove-rule", id: "greenhouse", rule: "rule-1" },
    ]);
  });

  it("says so where nothing in the home can set anything off yet", async () => {
    const { view } = await hardware({ at: "hall/rules" });
    expect(view.textContent).toContain("Nothing in your home can set anything off yet");
    expect(button(view, "Make a rule…")).toBeUndefined();
  });
});

describe("Settings → Home devices, for the whole home", () => {
  const HOME: Omit<HardwareHome, "device"> = {
    readings: [],
    has: [{ kind: "temperature" }, { kind: "humidity" }],
    rooms: ["Garden", "Bath"],
    history: { kinds: ["humidity"], keep: "year" },
    comfortable: { temperature: [20, 28] },
    otherwise: [],
    screens: [],
    reads: true,
  };
  const boxes = (dialog: HTMLElement) =>
    Object.fromEntries(
      [...dialog.querySelectorAll<HTMLLabelElement>(".check-list label")].map((one) => [one.textContent, one.querySelector("input")]),
    );
  const field = (dialog: HTMLElement, words: string): HTMLInputElement =>
    document.getElementById(
      [...dialog.querySelectorAll("label")].find((one) => one.textContent?.startsWith(words) === true)?.htmlFor ?? "",
    ) as HTMLInputElement;

  it("remembers the readings that are ticked, and says what goes before it is saved", async () => {
    const { view, asked, press, dialog, inDialog } = await hardware({ home: HOME });
    expect(rowIn(view, "Remember readings").textContent).toContain("Humidity · ");
    await press("Change: Remember readings");
    await clickSettled(boxes(dialog())["Temperature"]);
    await inDialog("Save");
    expect(asked).toEqual([{ action: "remember", id: "hall", on: ["temperature"] }]);
    await press("Change: Remember readings");
    await clickSettled(boxes(dialog())["Humidity"]);
    expect(dialog().textContent).toContain("Everything remembered of Humidity is deleted, for every room of the home.");
    expect(asked).toHaveLength(1);
    await inDialog("Save and delete");
    expect(asked.at(-1)).toEqual({ action: "remember", id: "hall", off: ["humidity"] });
    await press("Change: Remember readings");
    await pick(dialog().querySelector('[role="combobox"]'), "month");
    expect(dialog().textContent).toContain("Everything older than 30 days is deleted");
    await inDialog("Save and delete");
    expect(asked.at(-1)).toEqual({ action: "remember", id: "hall", keep: "month" });
  });

  it("calls comfortable what somebody says, otherwise in one room, and nothing in one that is outside", async () => {
    const otherwise = [{ room: "Garden", comfortable: { temperature: [10, 30] as [number, number] } }];
    const { view, asked, press, dialog, inDialog } = await hardware({ home: { ...HOME, otherwise } });
    const row = rowIn(view, "Comfortable").textContent;
    expect(row).toContain("20–28\u00a0°C");
    expect(row).toContain("Garden (its own)");
    await press("Change: Comfortable");
    await fill(field(dialog(), "Temperature from"), "21,3");
    expect(button(dialog(), "Save")?.disabled).toBe(true);
    expect(dialog().textContent).toContain("From 5 to 35 °C, by 0.5");
    await fill(field(dialog(), "Temperature from"), "21,5");
    await inDialog("Save");
    await press("Change: Comfortable");
    // Of humidity nothing else was said.
    expect(button(dialog(), "Back to the usual: Humidity")).toBeUndefined();
    await clickSettled(dialog().querySelector('button[aria-label="Back to the usual: Temperature"]'));
    await press("Change: Comfortable");
    await pick(field(dialog(), "For"), "Garden");
    expect(field(dialog(), "Temperature from").value).toBe("10");
    await fill(field(dialog(), "Temperature from"), "12");
    await inDialog("Save");
    await press("Change: Comfortable");
    await pick(field(dialog(), "For"), "Garden");
    await clickSettled(dialog().querySelector('.check-list input[type="checkbox"]'));
    expect(field(dialog(), "Temperature from")).toBeNull();
    await inDialog("Save");
    const comfortable = { action: "comfortable", id: "hall" };
    expect(asked).toEqual([
      { ...comfortable, temperature: [21.5, 28] },
      { ...comfortable, temperature: null },
      { ...comfortable, room: "Garden", temperature: [12, 30] },
      { ...comfortable, room: "Garden", outside: true },
    ]);
  });

  it("keeps what was typed where it was refused, and says that the sensors are not read", async () => {
    const { view, press, dialog, inDialog } = await hardware({
      home: { ...HOME, reads: false },
      refuse: { comfortable: { code: "UNAVAILABLE", message: "Not now." } },
    });
    expect(view.textContent).toContain("Your home's sensors are not read here yet");
    await press("Change: Comfortable");
    await fill(field(dialog(), "Temperature from"), "21,5");
    await inDialog("Save");
    expect(dialog().textContent).toContain("Not now.");
    expect(field(dialog(), "Temperature from").value).toBe("21,5");
  });

  it("has nothing to change while nothing that measures has a room", async () => {
    const { view } = await hardware({ home: { ...HOME, has: [], history: { kinds: [], keep: "month" } } });
    expect(rowIn(view, "Remember readings").textContent).toContain("Once a device that measures something has a room");
    expect(view.querySelector('button[aria-label^="Change: "]')).toBeNull();
  });
});
