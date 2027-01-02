// @vitest-environment jsdom
import type { DeviceReading, DeviceWatch, HardwareFaultList, HardwareHome, ShownDeviceSetting } from "@tavi/contracts";
import { act } from "react";
import { describe, expect, it, vi } from "vitest";

import { LIVE_POLL_MS } from "../../../src/hooks/use-poll.js";
import { close, offered, offeredWords, open, pick } from "../../pick.js";
import { button, clickSettled, drag, fill, letGo, settle, unmountAll } from "../../support/dom.js";
import { AT, device, ear, facts, GREENHOUSE, HALL, hardware, listed } from "../../support/hardware.js";
import { groupOf, rowIn, rowNames } from "../../support/setting-rows.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const AIR: DeviceReading = { board: null, id: "air", quantity: "temperatureC", unit: "Cel", is: "temperature" };
const homeOf = (readings: readonly DeviceReading[], over: Partial<HardwareHome> = {}): Omit<HardwareHome, "device"> => ({
  readings: [...readings],
  rooms: ["Garden", "Bath"],
  comfortable: {},
  otherwise: [],
  screens: [],
  reads: true,
  ...over,
});
/** The row of the page called `name`, of the group called `group` where it names one. */
const rowOf = (view: HTMLElement, name: string, group?: string): HTMLElement =>
  rowIn(group === undefined ? view : groupOf(view, group), name);
const says = (view: HTMLElement, name: string, group?: string) =>
  [".setting-value", ".setting-help"].map((part) => rowOf(view, name, group).querySelector(part)?.textContent);
const combo = (view: HTMLElement, name: string, group?: string) => rowOf(view, name, group).querySelector('[role="combobox"]');
/** What is picked last: another one than those offered. */
const pickLast = async (choice: Element | null): Promise<void> => {
  await open(choice);
  const last = offered().at(-1)?.[0] ?? "";
  await close();
  await pick(choice, last);
};

describe("Settings → Home devices, a device's page", () => {
  it("says what its boards measure, each on a line of its own", async () => {
    const eye = { ...ear, part: "eye" };
    const { view } = await hardware({
      at: "greenhouse",
      devices: [
        {
          ...GREENHOUSE,
          parts: [ear, eye],
          reports: [
            {
              board: "eye",
              readings: [],
              noticed: [
                { kind: "range.distance", distanceMm: 812, at: AT },
                { kind: "motion.tap", at: AT },
              ],
              battery: { pct: 9, at: AT },
            },
            {
              board: "ear",
              readings: [
                { quantity: "temperatureC", value: 21.46, at: AT, stale: false },
                { quantity: "humidityPct", value: 41, at: AT, stale: true },
                { quantity: "soilMoisture", id: "soil", unit: "%", title: "Soil of the bed", value: 31.5, at: AT, stale: false },
              ],
              pressed: { button: "top", at: AT },
              lists: [
                { name: "Poses", entries: ["Wave", "Rest"], added: ["Rest"], changedAt: AT },
                { name: "Rooms", entries: [], added: [] },
              ],
              health: { uptime: 60, batteryPct: 80, charging: true, rssi: -61, at: AT },
            },
          ],
        },
      ],
    });
    const now = [...view.querySelectorAll(".setting-group")].find((one) => one.querySelector("h2")?.textContent === "Now");
    const rows = [...(now?.querySelectorAll(".setting-row") ?? [])].map((row) =>
      [".setting-name", ".setting-value", ".setting-help"].map((part) => row.querySelector(part)?.textContent),
    );
    expect(rows).toEqual([
      ["Last noticed, on eye", expect.stringContaining("nearest thing 81\u00a0cm away"), expect.stringMatching(/^Said /u)],
      ["Last noticed, on eye", "tapped", expect.stringMatching(/^Said /u)],
      ["Battery, on eye", "9%", expect.stringMatching(/^Said /u)],
      ["Temperature, on ear", "21.5\u00a0°C", expect.stringMatching(/^Measured /u)],
      ["Humidity, on ear", "41%", expect.stringMatching(/^Measured .+, which is too long ago to go by$/u)],
      ["Soil of the bed, on ear", "31.5%", expect.stringMatching(/^Measured /u)],
      ["Last button pressed, on ear", "top", expect.stringMatching(/^Said /u)],
      ["Poses, on ear", "Wave, Rest", expect.stringMatching(/^Added at the device: Rest, /u)],
      ["Rooms, on ear", "–", undefined],
      ["Battery, on ear", "80%, charging", undefined],
      ["Wi-Fi signal, on ear", "-61\u00a0dBm", undefined],
    ]);
  });

  it("tells the last of a board that comes and goes as that of then, and that of one that stays as too old", async () => {
    const said = (board: string, value: number, more: object = {}) => ({
      board,
      ...more,
      readings: [{ quantity: "temperatureC", value, at: AT, stale: true }],
    });
    const reports = [said("reader", 21.5, { comes: true }), said("garage", 9)];
    const { view } = await hardware({ at: "car", devices: [device("car", "Car", { reports, comes: {}, connected: true })] });
    expect(says(view, "Temperature, on reader", "Now")[1]).toMatch(/It may have changed since$/u);
    expect(says(view, "Temperature, on garage", "Now")[1]).toMatch(/too long ago to go by$/u);
  });

  it("says since when one that comes and goes is away, with its last figures, and takes when to tell of it", async () => {
    const report = { board: null, comes: true as const, readings: [{ quantity: "temperatureC", value: 21.5, at: AT, stale: true }] };
    const car = device("car", "Car", {
      reports: [report],
      manifests: [{ ...listed, board: null }],
      connected: false,
      comes: { awaySince: AT },
    });
    const { view, asked } = await hardware({ at: "car", devices: [car] });
    expect(view.querySelector(".settings-head")?.textContent).toMatch(/Away since [^·]+$/u);
    expect(says(view, "Temperature", "Now")).toEqual(["21.5\u00a0°C", expect.stringMatching(/^As of .+\. It may have changed since$/u)]);
    const GROUP = "When it is away";
    const days = combo(view, "Tell me when it stays away", GROUP);
    expect(days?.textContent).toContain("After 14 days");
    expect(rowOf(view, "Tell me when it stays away", GROUP).textContent).toContain("Your heartbeat tells you, if your chats may read");
    await pick(days, "never");
    await clickSettled(rowOf(view, "Keep what it last measured", GROUP).querySelector('[role="switch"]'));
    expect(asked).toEqual([
      { action: "away", id: "car", missedAfterDays: null },
      { action: "away", id: "car", keepsSaid: false },
    ]);
    unmountAll();
    // One set in the terminal to days that are not offered shows them.
    const odd = await hardware({ at: "car", devices: [{ ...car, connected: true, comes: {}, missedAfterDays: 21 }] });
    expect(combo(odd.view, "Tell me when it stays away", GROUP)?.textContent).toContain("After 21 days");
    expect(odd.view.textContent).not.toContain("Away since");
    unmountAll();
    // With a heartbeat that is off nobody is told, whatever is set: then the page says so, and where it is turned on.
    const untold = { ...car, comes: { untold: true as const } };
    const about = async (one: typeof car) => (await hardware({ at: "car", devices: [one] })).view.textContent;
    expect(await about(untold)).toContain("You are not told now. Your heartbeat tells you, and it is off");
    expect(await about(untold)).toContain("turn that on in Center → Heartbeat.");
    unmountAll();
    expect(await about({ ...untold, missedAfterDays: null })).not.toContain("You are not told now");
    unmountAll();
    expect((await hardware({ at: "hall" })).view.textContent).not.toContain(GROUP);
  });

  it("says which faults a device has, with their times, and takes how much a new one matters and what is kept", async () => {
    const later = "2026-12-20T09:30:00.000Z";
    const fault = { code: "P0420", firstSeen: AT, lastSeen: later, goneSince: null, timesBack: 2 };
    const faults: readonly HardwareFaultList[] = [
      {
        ...{ board: null, id: "stored", title: "Stored faults", level: "warn", made: "critical" },
        read: [
          { from: "7E8", at: later, more: true, faults: [fault, { ...fault, code: "P0171", goneSince: later, timesBack: 0 }] },
          { from: "7E9", at: later, faults: [] },
          { from: "7EA", at: later, more: true, faults: [] },
        ],
      },
      { board: null, id: "pending", title: "Seen this trip", level: "info", read: [] },
    ];
    const boiler = device("boiler", "Boiler", { hasFaults: true });
    const { view, asked } = await hardware({ at: "boiler", devices: [boiler], faults });
    const GROUP = "Faults";
    const row = (name: string) => rowOf(view, name, GROUP);
    expect(row("Stored faults · 7E8").querySelector(".setting-value")?.textContent).toBe("P0420");
    expect(row("Stored faults · 7E8").textContent).toMatch(/As read .*20 Dec.*none of them is taken as gone/u);
    expect([...row("Stored faults · 7E8").querySelectorAll("li")].map((one) => one.textContent)).toEqual([
      expect.stringMatching(/^P0420: since .+ · came back 2 times$/u),
      expect.stringMatching(/^P0171: since .+ · gone since .*20 Dec.+$/u),
    ]);
    // None is not the same as not looked yet.
    expect(row("Stored faults · 7E9").textContent).toContain("None");
    expect(row("Seen this trip").textContent).toContain("Not read yet");
    // Nor is that it named none of those it has.
    expect(row("Stored faults · 7EA").querySelector(".setting-value")?.textContent).toBe("Some, which it did not name");
    expect(row("Seen this trip").textContent).not.toContain("None");
    expect(groupOf(view, GROUP).textContent).toContain("The times show when it was in use.");

    const matters = combo(view, "A new one in Stored faults", GROUP);
    expect(matters?.textContent).toContain("Tell me");
    // The maker's own level is nobody's choice: it is given back to them.
    await pick(matters, "critical");
    await pick(combo(view, "A new one in Seen this trip", GROUP), "critical");
    await pick(combo(view, "Keep one that is gone", GROUP), "year");
    await clickSettled(row("Keep its faults").querySelector('[role="switch"]'));
    expect(asked).toEqual([
      { action: "faults", id: "boiler", list: "stored", level: null },
      { action: "faults", id: "boiler", list: "pending", level: "critical" },
      { action: "faults", id: "boiler", keeps: "year" },
      { action: "away", id: "boiler", keepsSaid: false },
    ]);
    // Nothing is kept: then there is nothing to say for how long.
    expect(rowNames(groupOf(view, GROUP))).not.toContain("Keep one that is gone");
    unmountAll();
    // One that comes and goes is asked once for all that it says, and one that says no faults for none.
    const car = await hardware({ at: "boiler", devices: [{ ...boiler, comes: {} }], faults });
    expect(rowNames(groupOf(car.view, "When it is away"))).toContain("Keep what it last said");
    expect(rowNames(groupOf(car.view, GROUP))).not.toContain("Keep its faults");
    unmountAll();
    const gone = await hardware({ at: "boiler", devices: [boiler], refuse: { faults: { code: "UNAVAILABLE", message: "No faults now" } } });
    expect(gone.view.textContent).toContain("No faults now");
    unmountAll();
    expect(rowNames((await hardware({ at: "hall" })).view)).not.toContain("Keep its faults");
  });

  it("is named as it is typed, and keeps what was refused", async () => {
    const { view, asked, press } = await hardware({ at: "hall" });
    await fill(view.querySelector('input[name="name"]'), "Оранжерия");
    await press("Save");
    expect(asked).toEqual([{ action: "rename", id: "hall", name: "Оранжерия" }]);
    // One that is too long is not asked for, nor cut: what is wrong with it is said where it was typed.
    const long = "The coach that stands beside the door of the hall";
    await fill(view.querySelector('input[name="name"]'), long);
    await press("Save");
    expect(asked).toHaveLength(1);
    expect(view.querySelector<HTMLInputElement>('input[name="name"]')?.value).toBe(long);
    expect(view.textContent).toContain("A device's name is 1 to 40 characters on one line");
    unmountAll();
    const refused = await hardware({ at: "hall", refuse: { rename: { code: "CONFLICT", message: "Another is called so" } } });
    await fill(refused.view.querySelector('input[name="name"]'), "Greenhouse");
    await refused.press("Save");
    expect(refused.view.querySelector<HTMLInputElement>('input[name="name"]')?.value).toBe("Greenhouse");
    expect(refused.view.textContent).toContain("Another is called so");
  });

  it("says once that it became the household's, until whoever set Tavi up says whose it is", async () => {
    const takers = { accountsOn: true, people: [{ id: "operator", name: "Maya" }] };
    const SAID = "Hall answers as the household";
    const { view, asked } = await hardware({ at: "hall", takers });
    expect(view.textContent).toContain(SAID);
    expect(view.textContent).toContain("everyone in the room hears them");
    await clickSettled(button(view, "Make it mine"));
    expect(asked).toEqual([{ action: "belongs", id: "hall", to: "operator" }]);
    expect(view.textContent).not.toContain(SAID);
    const kept = await hardware({ at: "hall", takers });
    await clickSettled(button(kept.view, "Keep it for everyone"));
    expect(kept.asked).toEqual([{ action: "belongs", id: "hall", to: "household" }]);
    expect(kept.view.textContent).not.toContain(SAID);
    const busy = await hardware({
      at: "hall",
      takers,
      refuse: { belongs: { code: "CONFLICT", message: "Hall is answering somebody now" } },
    });
    await clickSettled(button(busy.view, "Make it mine"));
    expect(busy.view.textContent).toContain("Hall is answering somebody now");
    expect(busy.view.textContent).toContain(SAID);
    // With no accounts nothing changed, and there is nobody else to have it.
    const alone = (await hardware({ at: "hall" })).view.textContent;
    expect(alone).not.toContain(SAID);
    expect(alone).not.toContain("Whose is it?");
  });

  it("offers the household the reminders that were set at it, each by its name", async () => {
    const takers = { accountsOn: true, people: [{ id: "operator", name: "Maya" }] };
    const left = [
      { reminderId: "rem-1", text: "Take the bins out" },
      { reminderId: "rem-2", text: "Water the plants", prompt: "Look up which plants" },
    ];
    const { view, asked } = await hardware({ at: "hall", takers, left });
    expect(view.textContent).toContain("2 reminders of yours were set here");
    for (const { text } of left) expect(view.textContent).toContain(text);
    expect(view.textContent).toContain("Tavi does this: Look up which plants");
    // One of them is to stay the reader's own.
    const [bins] = [...view.querySelectorAll<HTMLInputElement>(".hardware-asks input")];
    await clickSettled(bins);
    await clickSettled(button(view, "Give it to the household"));
    expect(asked).toEqual([{ action: "give-reminders", id: "hall", reminders: ["rem-2"] }]);
    expect(view.textContent).toContain("1 reminder of yours was set here");
  });

  it("says why nothing was given", async () => {
    const takers = { accountsOn: true, people: [{ id: "operator", name: "Maya" }] };
    const left = [{ reminderId: "rem-1", text: "Take the bins out" }];
    const refuse = { "give-reminders": { code: "CONFLICT", message: "Hall is one person's now" } } as const;
    const { view } = await hardware({ at: "hall", takers, left, refuse });
    await clickSettled(button(view, "Give it to the household"));
    expect(view.textContent).toContain("Hall is one person's now");
    expect(view.textContent).toContain("Take the bins out");
  });

  it("says whose it is and what that comes to, and is given to somebody else", async () => {
    const takers = {
      accountsOn: true,
      people: [
        { id: "operator", name: "Maya" },
        { id: "p-ivo", name: "Ivo" },
      ],
    };
    const { view, asked } = await hardware({ at: "hall", takers });
    const row = () => [...view.querySelectorAll(".setting-row")].find((one) => one.textContent?.includes("Whose is it?"));
    const trigger = () => row()?.querySelector(".select-trigger");
    expect(trigger()?.textContent).toBe("Everyone at home");
    expect(row()?.textContent).toContain("Admins can read what is said to it");
    await pick(trigger(), "p-ivo");
    expect(asked).toEqual([{ action: "belongs", id: "hall", to: "p-ivo" }]);
    expect(trigger()?.textContent).toBe("Ivo");
    expect(row()?.textContent).toContain("everyone in the room hears it");
    const busy = await hardware({
      at: "hall",
      takers,
      refuse: { belongs: { code: "CONFLICT", message: "Hall is answering somebody now" } },
    });
    await pick(busy.view.querySelector('[aria-label="Whose is it?"]'), "operator");
    expect(busy.view.textContent).toContain("Hall is answering somebody now");
    expect(busy.view.querySelector('[aria-label="Whose is it?"]')?.textContent).toBe("Everyone at home");
  });

  it("shows what it is for as it is given away, and leaves that out unless it is kept", async () => {
    const takers = {
      accountsOn: true,
      people: [
        { id: "operator", name: "Maya" },
        { id: "p-ivo", name: "Ivo" },
      ],
    };
    const { view, asked } = await hardware({ at: "hall", takers, purpose: "The spare key is under the pot." });
    const whose = () => view.querySelector('[aria-label="Whose is it?"]');
    const dialog = () => document.querySelector("dialog") as HTMLElement;
    await pick(whose(), "p-ivo");
    expect(dialog().textContent).toContain("Change whose Hall is?");
    expect(dialog().textContent).toContain("The spare key is under the pot.");
    expect(dialog().querySelector('[role="switch"]')?.getAttribute("aria-checked")).toBe("false");
    // Nothing is given until that is answered.
    await clickSettled(button(dialog(), "Cancel"));
    expect([asked, whose()?.textContent]).toEqual([[], "Everyone at home"]);
    await pick(whose(), "p-ivo");
    await clickSettled(button(dialog(), "Change"));
    expect(asked).toEqual([{ action: "belongs", id: "hall", to: "p-ivo" }]);
    expect([dialog(), whose()?.textContent]).toEqual([null, "Ivo"]);
    unmountAll();
    const kept = await hardware({ at: "hall", takers, purpose: "Short answers." });
    // The line that offers it to whoever set Tavi up asks the same.
    await clickSettled(button(kept.view, "Make it mine"));
    await clickSettled(dialog().querySelector('[role="switch"]'));
    await clickSettled(button(dialog(), "Change"));
    expect(kept.asked).toEqual([{ action: "belongs", id: "hall", to: "operator", keepPurpose: true }]);
  });

  it("gives away one whose purpose is not the reader's to read, and says in the dialog why nothing was given", async () => {
    const takers = {
      accountsOn: true,
      people: [
        { id: "operator", name: "Maya" },
        { id: "p-ivo", name: "Ivo" },
      ],
    };
    const theirs = await hardware({
      at: "hall",
      takers,
      devices: [device("hall", "Hall", { belongsTo: "p-ivo" })],
      refuse: { purpose: { code: "NOT_AUTHORIZED", message: "Only its person can" } },
    });
    expect(theirs.view.querySelector("textarea")).toBeNull();
    await pick(theirs.view.querySelector('[aria-label="Whose is it?"]'), "household");
    const told = document.querySelector("dialog") as HTMLElement;
    expect(told.textContent).toContain("If they wrote what it is for, that is deleted");
    expect(told.querySelector('blockquote, [role="switch"]')).toBeNull();
    expect(theirs.asked).toEqual([]);
    await clickSettled(button(told, "Change"));
    expect(theirs.asked).toEqual([{ action: "belongs", id: "hall", to: "household" }]);
    unmountAll();
    const busy = { belongs: { code: "CONFLICT", message: "Hall is answering somebody now" } };
    const { view } = await hardware({ at: "hall", takers, purpose: "Short answers.", refuse: busy });
    await pick(view.querySelector('[aria-label="Whose is it?"]'), "p-ivo");
    const dialog = document.querySelector("dialog") as HTMLElement;
    await clickSettled(button(dialog, "Change"));
    expect(dialog.textContent).toContain("Hall is answering somebody now");
  });

  it("offers what somebody is to look at first, and leads to every part of it", async () => {
    const { view, follow, where } = await hardware({ at: "greenhouse" });
    const review = view.querySelector(".hardware-review") as HTMLElement;
    const first = [...view.querySelectorAll(".setting-group")].find(
      (group) => !review.contains(group) && !group.contains(review),
    ) as Element;
    expect(review.compareDocumentPosition(first) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const links = [...view.querySelectorAll('a[href^="/settings/hardware/greenhouse/"] .setting-name')].map((one) => one.textContent);
    // It has no screen that shows the home, and nothing to be set.
    expect(links).toEqual(["Voice", "Who can use it", "Rules", "About this device"]);
    await follow("Rules");
    expect(where.now).toBe("greenhouse/rules");
    expect(view.querySelector("h1")?.textContent).toBe("Rules");
    await follow("Greenhouse");
    expect(where.now).toBe("greenhouse");
  });

  it("says how many rules it has", async () => {
    const row = async (rules?: Parameters<typeof hardware>[0]) => rowIn((await hardware({ at: "hall", ...rules })).view, "Rules");
    const value = (one: HTMLElement) => one.querySelector(".setting-value")?.textContent;
    expect(value(await row({ rules: { rules: [], offers: [] } as never }))).toBe("None");
    expect(value(await row({ rules: { rules: [{}, {}], offers: [] } as never }))).toBe("2 rules");
  });

  it("has its volume and brightness on its page, and everything else on another", async () => {
    const lets = { level: "preference", leastLevel: "preference", restarts: false, pinned: false, waits: false, held: false } as const;
    const settings: ShownDeviceSetting[] = [
      { ...lets, board: null, id: "volume", type: "integer", min: 0, max: 100, unit: "%", wanted: 60 },
      { ...lets, board: null, id: "colour", title: "Glow", type: "string", values: ["warm", "cold"], default: "warm" },
    ];
    const { view, asked } = await hardware({ at: "hall", settings: { connected: true, settings } });
    const slider = rowOf(view, "Volume", "Everyday").querySelector('input[type="range"]') as HTMLInputElement;
    expect(slider.value).toBe("60");
    await drag(slider, 35);
    // It is set once it is let go, not at each step on the way.
    expect(asked).toEqual([]);
    await letGo(slider);
    expect(asked).toEqual([{ action: "set", id: "hall", setting: "volume", value: 35 }]);
    expect(view.textContent).not.toContain("Glow");
    expect(view.querySelector('a[href="/settings/hardware/hall/settings"]')).not.toBeNull();
  });

  describe("its room", () => {
    it("is one there is, a new one or none, of the device and of what it measures at once", async () => {
      const { view, asked, press, dialog } = await hardware({ at: "hall", home: homeOf([AIR]) });
      expect(says(view, "Room")[1]).toContain("Choose one, and its readings");
      await open(combo(view, "Room"));
      expect(offeredWords()).toEqual(["No room", "Garden", "Bath", "A new room…"]);
      await close();
      await pick(combo(view, "Room"), "Bath");
      await pickLast(combo(view, "Room"));
      const name = () => dialog().querySelector<HTMLInputElement>('input[name="room"]');
      // One that has stood nowhere yet may give the room its own name.
      expect(name()?.value).toBe("Hall");
      await fill(name(), "Terrace");
      await press("Add the room");
      expect(asked).toEqual([
        { action: "room", id: "hall", room: "Bath" },
        { action: "area", id: "hall", area: "Bath" },
        { action: "room", id: "hall", room: "Terrace" },
        { action: "area", id: "hall", area: "Terrace" },
      ]);
    });

    it.each([
      ["Balcony", "Balcony"],
      ["A place whose name is longer than a room's", ""],
    ])("may be a new one called as where it stands: %s", async (area, room) => {
      const { view, dialog } = await hardware({ at: "hall", devices: [{ ...HALL, area }], home: homeOf([AIR]) });
      expect(says(view, "Room")[1]).toContain(`It stands in “${area}”.`);
      await pickLast(combo(view, "Room"));
      expect(dialog().querySelector<HTMLInputElement>('input[name="room"]')?.value).toBe(room);
    });

    it("is where a device stands that measures nothing", async () => {
      const { view, asked } = await hardware({ at: "greenhouse", home: homeOf([]) });
      expect(combo(view, "Room")?.textContent).toBe("Garden");
      await pick(combo(view, "Room"), "");
      expect(asked).toEqual([{ action: "area", id: "greenhouse", area: null }]);
    });

    it("asks before it is left, where that deletes what is remembered", async () => {
      const home = homeOf([{ ...AIR, room: "Garden" }], { history: { kinds: ["temperature"], keep: "year" } });
      const { view, asked, inDialog, dialog } = await hardware({ at: "greenhouse", home });
      await pick(combo(view, "Room"), "");
      expect(dialog().textContent).toContain("Take it out of its room?");
      expect(asked).toEqual([]);
      await inDialog("Delete it");
      expect(asked).toEqual([
        { action: "room", id: "greenhouse", room: null },
        { action: "area", id: "greenhouse", area: null },
      ]);
    });

    it("is one for each reading where they are not all in one, or two are of a kind", async () => {
      const { view, asked } = await hardware({
        at: "hall",
        home: homeOf([
          { ...AIR, room: "Garden" },
          { ...AIR, id: "bottom" },
        ]),
      });
      expect(says(view, "Room")[1]).toBe("Where it stands.");
      expect(combo(view, "Room of Temperature (air)")?.textContent).toBe("Garden");
      expect(combo(view, "Room of Temperature (bottom)")?.textContent).toBe("No room");
      await pick(combo(view, "Room of Temperature (bottom)"), "Bath");
      expect(asked).toEqual([{ action: "room", id: "hall", reading: "bottom", room: "Bath" }]);
    });

    it("names what was left out of it, and what Tavi keeps in another unit", async () => {
      const moss: DeviceReading = { board: null, id: "moss", quantity: "moss", title: "Moss", unit: "%", is: "of:moss" };
      const steam: DeviceReading = { board: null, id: "steam", quantity: "temperatureC", title: "Steam", unit: "[degF]" };
      const { view, dialog, inDialog } = await hardware({ at: "hall", home: homeOf([moss, steam]) });
      expect(view.textContent).toContain("Tavi keeps them in another unit: Temperature (°F).");
      await pickLast(combo(view, "Room"));
      await fill(dialog().querySelector('input[name="room"]'), "Terrace");
      await inDialog("Add the room");
      // The room was saved: only what it left out is said, on the page.
      expect(view.querySelector("dialog")).toBeNull();
      expect(view.querySelector('[role="alert"]')).toBeNull();
      expect(view.textContent).toContain("Not in that room: Moss. The device has two of a kind");
      const all = await hardware({ at: "hall", home: homeOf([{ ...moss, room: "BATH" }]) });
      await pick(combo(all.view, "Room"), "Bath");
      expect(all.view.textContent).not.toContain("Not in that room");
    });
  });

  it("stands in the room that is chosen for what it measures", async () => {
    const { view, asked } = await hardware({ at: "hall", devices: [{ ...HALL, area: "Hall" }], home: homeOf([AIR]) });
    await pick(combo(view, "Room"), "Bath");
    expect(asked).toEqual([
      { action: "room", id: "hall", room: "Bath" },
      { action: "area", id: "hall", area: "Bath" },
    ]);
  });

  it("says why a room was refused, whole or half, and keeps asking where that deletes something", async () => {
    const no = { code: "UNAVAILABLE", message: "Not now." };
    const half = await hardware({ at: "hall", home: homeOf([AIR]), refuse: { area: no } });
    await pick(combo(half.view, "Room"), "Bath");
    expect(half.asked.map(({ action }) => action)).toEqual(["room", "area"]);
    expect(half.view.textContent).toContain("Not now.");
    const home = homeOf([{ ...AIR, room: "Garden" }], { history: { kinds: ["temperature"], keep: "year" } });
    const whole = await hardware({ at: "greenhouse", home, refuse: { room: no } });
    await pick(combo(whole.view, "Room"), "");
    await whole.inDialog("Delete it");
    expect(whole.dialog().textContent).toContain("Not now.");
    expect(whole.asked.map(({ action }) => action)).toEqual(["room"]);
  });

  it("knows what a board measures as soon as it is approved here", async () => {
    vi.useFakeTimers({ toFake: ["setInterval"] });
    try {
      const home = homeOf([]);
      const { view, asked, state } = await hardware({ at: "greenhouse", home });
      expect(says(view, "Room")[1]).toBe("Where it stands.");
      Object.assign(home, { readings: [AIR] });
      state.devices = [{ ...GREENHOUSE, manifests: [{ ...listed, state: "approved" }] }];
      await act(async () => await vi.advanceTimersByTimeAsync(LIVE_POLL_MS));
      await settle();
      await pick(combo(view, "Room"), "Bath");
      expect(asked).toEqual([
        { action: "room", id: "greenhouse", room: "Bath" },
        { action: "area", id: "greenhouse", area: "Bath" },
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("says who can use it, another device too", async () => {
    const itself = { holder: { kind: "device", id: "hall" }, name: "Hall", can: ["see", "read"] } as const;
    const nobody = await hardware({ at: "hall", permits: [itself] });
    expect(says(nobody.view, "Who can use it")[0]).toBe("Only its own chat");
    const other = { holder: { kind: "device", id: "greenhouse" }, name: "Greenhouse", can: ["see"] } as const;
    const one = await hardware({ at: "hall", permits: [itself, other] });
    expect(says(one.view, "Who can use it")[0]).toBe("1 other device");
    const ada = { holder: { kind: "person", id: "operator" }, name: "Ada", can: ["see"] } as const;
    const both = await hardware({ at: "hall", permits: [itself, other, ada] });
    expect(says(both.view, "Who can use it")[0]).toBe("1 person · 1 other device");
  });

  it("slides a volume with no thumb while nobody has said what it is, and has a figure below zero typed on any keyboard", async () => {
    const lets = { level: "preference", leastLevel: "preference", restarts: false, pinned: false, waits: false, held: false } as const;
    const settings: ShownDeviceSetting[] = [
      { ...lets, board: null, id: "volume", type: "integer", min: 0, max: 100, unit: "%" },
      // Those with no far end are typed: a phone's number keys have no minus.
      { ...lets, board: null, id: "offset", title: "Offset", type: "number", min: -10 },
      { ...lets, board: null, id: "gain", title: "Gain", type: "number", min: 0 },
    ];
    const { view, asked } = await hardware({ at: "hall", settings: { connected: true, settings } });
    const row = rowOf(view, "Volume", "Everyday");
    const volume = row.querySelector("input") as HTMLInputElement;
    expect([volume.type, volume.getAttribute("aria-valuetext")]).toEqual(["range", "not known"]);
    expect(row.querySelector(".setting-slider-unsaid")).not.toBeNull();
    // Let go at the end it is drawn at, it is set to that.
    await letGo(volume);
    expect(asked).toEqual([{ action: "set", id: "hall", setting: "volume", value: 0 }]);
    const all = await hardware({ at: "hall/settings", settings: { connected: true, settings } });
    expect(rowOf(all.view, "Set to", "Offset").querySelector("input")?.inputMode).toBe("");
    expect(rowOf(all.view, "Set to", "Gain").querySelector("input")?.inputMode).toBe("decimal");
  });

  describe("what a device watches", () => {
    const said = { since: "2026-12-28T08:00:00.000Z", heard: "2026-12-28T09:30:00.000Z", on: false, lost: false };
    const SINK: DeviceWatch = { board: null, id: "sink", is: "water", said };
    type Refusals = Record<string, { code: string; message: string }>;
    const watching = async (watches: DeviceWatch[], refuse: Refusals = {}) => await hardware({ at: "hall", watches, refuse });
    const LEAK = "Leak sensor";
    const beat = async (ms = LIVE_POLL_MS): Promise<void> => {
      await act(async () => await vi.advanceTimersByTimeAsync(ms));
      await settle();
    };

    it("is said as each sensor said last, and never as well of one that is not heard", async () => {
      const lost = { ...said, lost: true };
      const { view } = await watching([
        SINK,
        { board: null, id: "tub", is: "water", said: lost },
        { board: null, id: "boiler", is: "co", name: "Boiler", said: { ...lost, on: true } },
        { board: null, id: "way", is: "door", said: { ...lost, on: true } },
        { board: null, id: "pane", is: "window" },
        { board: null, id: "radar", is: "presence" },
      ]);
      const names = ["Leak sensor (sink)", "Leak sensor (tub)", "Boiler", "Door", "Window", "Presence sensor"];
      expect(names.map((name) => says(view, name, "Now")[0])).toEqual([
        "No leak.",
        expect.stringMatching(/^Not heard since .+ How it is now is not known\.$/u),
        expect.stringMatching(/^Carbon monoxide, since .+ Not heard since .+: it counts as an alarm until/u),
        expect.stringMatching(/^Not heard since /u),
        "Not heard yet. How it is now is not known.",
        "It senses whether somebody is there, which is not shown here.",
      ]);
      expect(view.textContent).toContain("This is no certified alarm.");
    });

    it("is not known while Tavi is not reached, and an alarm that sounded stays one", async () => {
      vi.useFakeTimers({ toFake: ["setInterval"] });
      try {
        const refuse: Refusals = {};
        const { view } = await watching([SINK, { board: null, id: "boiler", is: "co", said: { ...said, on: true } }], refuse);
        const both = () => [LEAK, "Carbon monoxide alarm"].map((name) => says(view, name, "Now")[0]);
        expect(both()).toEqual(["No leak.", expect.stringMatching(/^Carbon monoxide, since [^N]+$/u)]);
        refuse["watches"] = { code: "UNAVAILABLE", message: "Tavi is not there" };
        await beat();
        expect(both()).toEqual([expect.stringMatching(/^Not heard since /u), expect.stringMatching(/^Carbon .+ it counts as an alarm/u)]);
        delete refuse["watches"];
        await beat();
        expect(both()[0]).toBe("No leak.");
      } finally {
        vi.useRealTimers();
      }
    });

    it("is not known either once Tavi hangs, and is looked at at once when the page is shown again", async () => {
      vi.useFakeTimers({ toFake: ["setInterval", "Date"] });
      try {
        const refuse: Refusals = {};
        const { view } = await watching([SINK], refuse);
        const leak = () => says(view, LEAK, "Now")[0];
        expect(leak()).toBe("No leak.");
        // The computer slept, and no beat came meanwhile.
        vi.setSystemTime(Date.now() + 3_600_000);
        await act(async () => document.dispatchEvent(new Event("visibilitychange")));
        await settle();
        expect(leak()).toBe("No leak.");
        refuse["watches"] = { code: "HANGS", message: "" };
        await beat(3 * LIVE_POLL_MS);
        expect(leak()).toMatch(/^Not heard since /u);
      } finally {
        vi.useRealTimers();
      }
    });

    it("is not left standing as the page is shown again and Tavi says nothing", async () => {
      vi.useFakeTimers({ toFake: ["setInterval", "Date"] });
      try {
        const refuse: Refusals = {};
        const { view } = await watching([SINK], refuse);
        refuse["watches"] = { code: "HANGS", message: "" };
        vi.setSystemTime(Date.now() + 3_600_000);
        await act(async () => document.dispatchEvent(new Event("visibilitychange")));
        expect(says(view, LEAK, "Now")[0]).toMatch(/^Not heard since /u);
      } finally {
        vi.useRealTimers();
      }
    });

    it("has a room and a name, and a door may be a window", async () => {
      const { view, asked, press } = await watching([
        { ...SINK, board: "near" },
        { board: null, id: "way", is: "door", room: "Kitchen" },
      ]);
      expect(view.textContent).not.toContain("certified");
      await pick(combo(view, "Room", LEAK), "Kitchen");
      await fill(rowOf(view, "Its name", LEAK).querySelector("input"), "Under the sink");
      await press("Save");
      await pick(combo(view, "It is a", "Door"), "window");
      expect(asked).toEqual([
        { action: "place", id: "hall", sensor: "sink", board: "near", room: "Kitchen" },
        { action: "place", id: "hall", sensor: "sink", board: "near", name: "Under the sink" },
        { action: "place", id: "hall", sensor: "way", is: "window" },
      ]);
    });

    it("keeps a name that was refused, and says why", async () => {
      const { view, press } = await watching([SINK], { place: { code: "CONFLICT", message: "The home is full" } });
      const name = rowOf(view, "Its name", LEAK).querySelector("input") as HTMLInputElement;
      await fill(name, "Under the sink");
      await press("Save");
      expect(view.textContent).toContain("The home is full");
      expect(name.value).toBe("Under the sink");
    });
  });

  describe("about it", () => {
    it("says what it is in the household's words, and gives its maker's back", async () => {
      const { view, asked, press } = await hardware({ at: "hall/about", devices: [{ ...HALL, about: "Watches the coats." }] });
      const about = () => view.querySelector('input[name="about"]') as HTMLInputElement;
      expect(about().value).toBe("Watches the coats.");
      await fill(about(), " Watches the door. ");
      await press("Save");
      await fill(about(), "");
      await press("Save");
      expect(asked).toEqual([
        { action: "about", id: "hall", about: "Watches the door." },
        { action: "about", id: "hall", about: null },
      ]);
    });

    it("tells of each board, what its buttons ask, and what of its maker's was approved", async () => {
      const eye = { ...ear, part: "eye" };
      const { view, press, dialog } = await hardware({
        at: "greenhouse/about",
        devices: [
          {
            ...GREENHOUSE,
            manifests: [{ ...listed, state: "approved" }],
            parts: [
              ear,
              eye,
              { ...eye, part: "uno", cable: { port: "/dev/ttyACM0", baud: 115_200 } },
              { ...eye, part: "mega", cable: { port: "greenhouse/eye/m1", baud: 115_200 } },
            ],
            reports: [
              { board: "ear", readings: [], health: { uptime: 60, at: AT } },
              { board: "uno", readings: [] },
            ],
            buttons: [{ button: "top", say: "What is next?", lang: null, on: "hold" }],
          },
        ],
        review: { ...listed, state: "approved", texts: [], manifest: {}, alsoOn: [] },
        says: facts({ boards: [{ board: null, made: { firmware: "2.1.0" } }] }),
      });
      expect(says(view, "Firmware")[0]).toBe("2.1.0");
      expect(says(view, "ear")[1]).toBe("Connected now");
      expect(says(view, "eye")[1]).toMatch(/^Last connected /u);
      expect(says(view, "uno")[1]).toMatch(/ · On the cable at \/dev\/ttyACM0/u);
      expect(says(view, "mega")[1]).toContain(" · Plugged into greenhouse/eye, which calls it m1");
      // One on a cable is replaced by plugging another in.
      expect(view.querySelector('[aria-label="Replace eye with a new board"]')).not.toBeNull();
      expect(view.querySelector('[aria-label="Replace uno with a new board"]')).toBeNull();
      expect(view.textContent).toContain("The button top asks “What is next?” when it is held.");
      expect(view.querySelector(".hardware-review")?.textContent).toContain("Comfort coach");
      expect(button(view, "Approve")).toBeUndefined();
      await press("More for uno");
      await press("Take out uno");
      expect(dialog().textContent).toContain("once its port is given again");
    });

    it("says when what the device is could not be read", async () => {
      const { view } = await hardware({ at: "hall/about", refuse: { facts: { code: "UNAVAILABLE", message: "Tavi is busy" } } });
      expect(view.textContent).toContain("Tavi is busy");
      expect(button(view, "Retry")).toBeDefined();
    });

    it("puts a reading right by what a better instrument shows, and says by how much", async () => {
      const surface: DeviceReading = { ...AIR, id: "surface", measureMs: 5_000, correctedBy: "trim" };
      const { view, asked, press, dialog, inDialog } = await hardware({ at: "hall/about", home: homeOf([surface]) });
      expect(view.textContent).toContain("Readings from before stay as they were.");
      const other = () => dialog().querySelector("input");
      await press("Correct Temperature");
      expect(dialog().textContent).toContain("Temperature: this device shows 21.34\u00a0°C now.");
      await fill(other(), "22");
      expect(dialog().textContent).toContain("Once corrected, it will show about 0.66\u00a0°C more.");
      await fill(other(), "18,6");
      expect(dialog().textContent).toContain("Once corrected, it will show about 2.74\u00a0°C less.");
      await clickSettled(dialog().querySelector('button[type="submit"]'));
      expect(view.textContent).toContain("Temperature showed 21.34\u00a0°C. From now on it is corrected by -2.7\u00a0°C.");
      await press("Correct Temperature");
      await inDialog("Back to uncorrected");
      expect(view.textContent).toContain("Temperature is no longer corrected.");
      expect(asked).toEqual([
        { action: "measure", id: "hall", reading: "surface" },
        { action: "correct", id: "hall", reading: "surface", shows: 18.6 },
        { action: "measure", id: "hall", reading: "surface" },
        { action: "correct", id: "hall", reading: "surface", shows: null },
      ]);
      const refused = await hardware({
        at: "hall/about",
        home: homeOf([surface]),
        refuse: { correct: { code: "UNAVAILABLE", message: "hall is not connected now." } },
      });
      await refused.press("Correct Temperature");
      await fill(refused.dialog().querySelector("input"), "18.6");
      await clickSettled(refused.dialog().querySelector('button[type="submit"]'));
      expect(refused.dialog().textContent).toContain("hall is not connected now.");
      expect(refused.dialog().querySelector("input")?.value).toBe("18.6");
    });
  });

  it("goes back to the list once it is removed", async () => {
    const { view, press, inDialog, where } = await hardware({ at: "hall/about", devices: [HALL, device("attic", "Attic")] });
    await press("Remove…");
    await inDialog("Remove Hall");
    expect(where.now).toBeUndefined();
    expect(view.textContent).toContain("Hall is removed. Its chat stays.");
  });
});
