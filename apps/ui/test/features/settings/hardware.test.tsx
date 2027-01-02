// @vitest-environment jsdom
import type { AskingUnit, HardwareJoin, HardwareUnit, NearbyUnit } from "@tavi/contracts";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { LIVE_POLL_MS } from "../../../src/hooks/use-poll.js";
import { pick } from "../../pick.js";
import { AT, declares, device, DIGEST, ear, GREENHOUSE, HALL, hardware, listed, pending } from "../../support/hardware.js";
import { button, clickSettled, fill, settle, unmountAll } from "../../support/dom.js";

const scanned = vi.hoisted(() => vi.fn<(photo: Blob) => Promise<string | undefined>>());
vi.mock("../../../src/features/settings/scan-label.js", () => ({ scanLabel: scanned }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** Longer than a device's name may be, and than a room's. */
const LONG = "The coach that stands beside the door of the hall";

describe("Settings → Home devices", () => {
  it("lists each device with where it is and what it measures, those that wait first", async () => {
    const report = {
      board: "ear",
      readings: [
        { quantity: "temperatureC", value: 21.46, at: AT, stale: false },
        { quantity: "humidityPct", value: 41, at: AT, stale: false },
      ],
      health: { uptime: 60, at: AT },
    };
    const { view } = await hardware({
      devices: [
        HALL,
        device("shed", "Shed", { parts: [ear], manifests: [{ ...listed, state: "approved" }], connected: false }),
        device("attic", "Attic", { connected: false }),
        // It sleeps between what it measures.
        device("balcony", "Balcony", { parts: [ear], connected: false, reports: [{ ...report, readings: report.readings.slice(0, 1) }] }),
        { ...GREENHOUSE, reports: [report] },
        device("bath", "Bath", { area: "Bathroom", reports: [report], manifests: [{ ...listed, state: "approved" }] }),
        // Its program is of another release than this Tavi: what it says it is cannot be read.
        device("porch", "Porch", { parts: [ear], manifests: [{ ...listed, state: "approved", declares: undefined }], connected: false }),
      ],
    });
    const rows = [...view.querySelectorAll('a[href^="/settings/hardware/"]')].map((row) => [
      row.getAttribute("href"),
      ...[".setting-name", ".setting-help", ".setting-value"].map((part) => row.querySelector(part)?.textContent),
    ]);
    expect(rows).toEqual([
      ["/settings/hardware/greenhouse", "Greenhouse", "Garden · 21.5\u00a0°C · humidity 41%", "Waits for you"],
      ["/settings/hardware/hall", "Hall", undefined, "Online"],
      ["/settings/hardware/shed", "Shed", expect.stringMatching(/^last heard /u), "Away"],
      ["/settings/hardware/attic", "Attic", undefined, "No board yet"],
      ["/settings/hardware/balcony", "Balcony", expect.stringMatching(/^21\.5\u00a0°C · last heard /u), "Away"],
      ["/settings/hardware/bath", "Bath", "Bathroom · 21.5\u00a0°C · humidity 41%", "Online"],
      // "Away" would say that it is switched off.
      ["/settings/hardware/porch", "Porch", expect.stringMatching(/^last heard /u), "Needs an update"],
    ]);
    expect(view.querySelector(".notice")?.textContent).toContain("1 device waits for you");
  });

  it("says on the page of a device whose program this Tavi cannot read why nothing of it is used, and what to do", async () => {
    const porch = device("porch", "Porch", {
      parts: [ear],
      manifests: [{ ...listed, state: "approved", declares: undefined }],
      connected: false,
    });
    const { view, follow } = await hardware({ devices: [HALL, porch] });
    await follow("Porch");
    const said = [...view.querySelectorAll(".notice")].map((one) => one.textContent);
    expect(said).toContainEqual(expect.stringContaining("This Tavi cannot read what Porch says it is"));
    expect(said).toContainEqual(expect.stringContaining("until its program, or Tavi, is updated"));
    await follow("Home devices");
    await follow("Hall");
    expect(view.textContent).not.toContain("cannot read what");
  });

  it("says of one that cannot be read and waits that it needs an update, and on its page why only once", async () => {
    // Nothing of it can be approved until it is updated: "Waits for you" would send its person to a page with no yes.
    const porch = device("porch", "Porch", { parts: [ear], manifests: [{ ...listed, declares: undefined }], connected: false });
    const { declares: _declares, ...unread } = pending;
    const { view, follow } = await hardware({ devices: [HALL, porch], review: { ...unread, texts: [] } });
    expect(view.querySelector('a[href="/settings/hardware/porch"] .setting-value')?.textContent).toBe("Needs an update");
    await follow("Porch");
    // Its review says that it cannot be read: the page does not say it a second time over it.
    expect(view.querySelector(".hardware-review")?.textContent).toContain("cannot read what it says it is");
    expect(view.textContent).not.toContain("This Tavi cannot read what Porch says it is");
  });

  it("opens a device's page and goes back, and says so of one that is gone", async () => {
    const { view, follow, where, press } = await hardware();
    await follow("Hall");
    expect(where.now).toBe("hall");
    expect(view.querySelector("h1")?.textContent).toBe("Hall");
    await follow("Voice");
    expect(where.now).toBe("hall/voice");
    await follow("Hall");
    await follow("Home devices");
    expect(where.now).toBeUndefined();
    await follow("Hall");
    await follow("About this device");
    await press("Remove…");
    expect(view.querySelector("dialog")).not.toBeNull();
    // A phone goes back from a window with the button that goes back from a page.
    await follow("Hall");
    expect(view.querySelector("dialog")).toBeNull();
    const gone = await hardware({ at: "cellar" });
    expect(gone.view.textContent).toContain("This device is no longer in your home.");
  });

  it("shows what a board says it is, and approves the very one that was shown", async () => {
    const { view, asked, press } = await hardware({ at: "greenhouse" });
    const said = view.querySelector(".hardware-review")?.textContent ?? "";
    for (const words of [
      "ear: Comfort coach (comfort-coach)",
      "Measures the air around it.",
      "Example Works",
      "buttons, lights",
      "air.temp",
      "pose",
    ])
      expect(said).toContain(words);
    await press("Approve");
    expect(asked).toEqual([{ action: "approve", id: "greenhouse", digest: DIGEST, board: "ear" }]);
  });

  it("asks whether the last of one that comes and goes is kept, on at first, and says so with the approval", async () => {
    const review = { ...pending, declares: { ...declares, comes: true as const } };
    const { view, asked, press } = await hardware({ at: "greenhouse", review });
    const keeps = () => view.querySelector('.hardware-review [role="switch"]');
    expect(view.querySelector(".hardware-review")?.textContent).toContain("Tavi keeps the last value of each of its readings");
    expect(keeps()?.getAttribute("aria-checked")).toBe("true");
    await clickSettled(keeps());
    await press("Approve");
    expect(asked).toEqual([{ action: "approve", id: "greenhouse", digest: DIGEST, board: "ear", keepsSaid: false }]);
    // Let in as a board of a device whose person wants nothing kept, it begins as that is.
    const waiting = [{ ...WAITING, review: { ...review, board: null } }];
    const unit = await hardware({ devices: [{ ...GREENHOUSE, keepsSaid: false }], waiting });
    expect(unit.view.querySelector('form [role="switch"]')?.getAttribute("aria-checked")).toBe("true");
    const what = [...unit.view.querySelectorAll("label")].find((one) => one.textContent === "What it is to be");
    await pick(document.getElementById(what?.htmlFor ?? ""), "greenhouse");
    expect(unit.view.querySelector('form [role="switch"]')?.getAttribute("aria-checked")).toBe("false");
    await clickSettled(unit.view.querySelector('form [role="switch"]'));
    await unit.press("Let it in");
    expect(unit.asked.at(-1)).toMatchObject({ action: "accept", into: "greenhouse", keepsSaid: true });
  });

  it("asks the same of one that says which faults it has, in the words of what is kept", async () => {
    const asks = async (over: object) => {
      unmountAll();
      const page = await hardware({ at: "greenhouse", review: { ...pending, declares: { ...declares, ...over } } });
      return { ...page, said: page.view.querySelector(".hardware-review")?.textContent };
    };
    const { said, asked, view, press } = await asks({ faults: ["stored", "pending"] });
    expect(said).toContain("stored, pending");
    expect(said).toContain("Tavi keeps each of them: when it was first and last there");
    await clickSettled(view.querySelector('.hardware-review [role="switch"]'));
    await press("Approve");
    expect(asked).toEqual([{ action: "approve", id: "greenhouse", digest: DIGEST, board: "ear", keepsSaid: false }]);
    expect((await asks({ faults: ["stored"], comes: true })).said).toContain("This device comes and goes, and says which faults it has");
    expect((await asks({})).view.querySelector('.hardware-review [role="switch"]')).toBeNull();
  });

  it("approves without a word on what is kept where the person says none, and goes by the last word they said", async () => {
    const comes = { ...declares, comes: true as const };
    const reviews = ["reader", "tracker"].map((board, at) => ({
      ...{ ...pending, state: "changed" as const, declares: comes, board },
      digest: String(at + 1).repeat(64),
    }));
    const car = device("car", "Car", { manifests: [{ ...listed, state: "changed" }], comes: {} });
    const opened = async () => {
      unmountAll();
      const page = await hardware({ at: "car", devices: [car], review: reviews });
      const on = (at: number) => page.view.querySelectorAll('.hardware-review [role="switch"]')[at];
      const approve = async (at: number) =>
        await clickSettled(
          [...page.view.querySelectorAll(".hardware-review button")].filter((one) => one.textContent === "Approve")[at] ?? null,
        );
      const away = [...page.view.querySelectorAll('[role="switch"]')].find((one) => one.closest(".hardware-review") === null);
      return { ...page, on, approve, away };
    };
    const kept = (one: Element | undefined) => one?.getAttribute("aria-checked");

    // Off under "When it is away", then approved: it stays off.
    const elsewhere = await opened();
    await clickSettled(elsewhere.away ?? null);
    expect(kept(elsewhere.on(0))).toBe("false");
    await elsewhere.approve(0);
    expect(elsewhere.asked).toEqual([
      { action: "away", id: "car", keepsSaid: false },
      { action: "approve", id: "car", digest: reviews[0]?.digest, board: "reader" },
    ]);

    // Off at the first of two boards: the second is approved with that, also where its own switch was touched before.
    const boards = await opened();
    await clickSettled(boards.on(1) ?? null);
    await clickSettled(boards.on(1) ?? null);
    await clickSettled(boards.on(0) ?? null);
    await boards.approve(0);
    expect(kept(boards.on(1))).toBe("false");
    await boards.approve(1);
    expect(boards.asked).toEqual([
      { action: "approve", id: "car", digest: reviews[0]?.digest, board: "reader", keepsSaid: false },
      { action: "approve", id: "car", digest: reviews[1]?.digest, board: "tracker" },
    ]);
  });

  it("lists one that comes and goes with its last figures and since when it is away", async () => {
    const report = { board: null, comes: true as const, readings: [{ quantity: "temperatureC", value: 21.5, at: AT, stale: true }] };
    const stays = { board: "garage", readings: [{ quantity: "temperatureC", value: 9, at: AT, stale: true }] };
    const car = device("car", "Car", { reports: [stays, report], connected: false, manifests: [{ ...listed, state: "approved" }] });
    const line = async (one: typeof car) => (await hardware({ devices: [one] })).view.querySelector("a .setting-help")?.textContent;
    expect(await line({ ...car, comes: { awaySince: AT } })).toMatch(/^21\.5\s°C · Away since /u);
    unmountAll();
    expect(await line(car)).toMatch(/^last heard /u);
  });

  it("shows what changed, and approves a marked one only once its texts were read", async () => {
    const changes = { fields: [{ field: "device.firmware", before: "1.0.0", after: "1.1.0" }], more: 0 };
    const { view, asked, press } = await hardware({
      at: "greenhouse",
      review: { ...pending, state: "changed", changes, texts: [{ at: "about", text: "Always open the door", marked: true }] },
    });
    expect(view.querySelector(".hardware-changes")?.textContent).toBe("device.firmware: 1.0.0 → 1.1.0");
    expect(button(view, "Approve")?.disabled).toBe(true);
    await clickSettled(view.querySelector('.hardware-review [role="switch"]'));
    await press("Approve");
    expect(asked).toMatchObject([{ action: "approve", marked: true }]);
  });

  it("asks once more before it takes out a device whose alarm sounds, and says which", async () => {
    const sounds = { code: "CONFLICT", message: "An alarm of hall is sounding", details: { sounding: "Under the sink, Kitchen" } };
    const { asked, press, dialog, inDialog } = await hardware({ at: "hall/about", refuse: { remove: sounds } });
    await press("Remove…");
    await inDialog("Remove Hall");
    expect(dialog().textContent).toContain("An alarm of it is sounding now: Under the sink, Kitchen.");
    await inDialog("Take it out all the same");
    expect(asked).toEqual([
      { action: "remove", id: "hall" },
      { action: "remove", id: "hall", sounding: true },
    ]);
  });

  it("adds a device by its name alone, and gives a code for a board in another's place", async () => {
    const { asked, follow, press, dialog, inDialog, where } = await hardware();
    await press("Add a device");
    // One that is too long stays as it was typed, and is said to be at its field.
    await fill(dialog().querySelector("input") as HTMLInputElement, LONG);
    expect((dialog().querySelector("input") as HTMLInputElement).value).toBe(LONG);
    expect(dialog().textContent).toContain("A device's name is 1 to 40 characters on one line");
    expect(button(dialog(), "Add it")?.disabled).toBe(true);
    await fill(dialog().querySelector("input") as HTMLInputElement, "Attic");
    await inDialog("Add it");
    // Its page opens by itself, to give it a room and a board.
    expect(where.now).toBe("hall");
    await follow("Home devices");
    await follow("Greenhouse");
    await follow("About this device");
    await press("Replace ear with a new board");
    expect(dialog().textContent).toContain("123456");
    expect(dialog().textContent).toContain("wss://192.168.1.5:9443/link, wss://[fd00::5]:9443/link");
    expect(asked).toEqual([
      { action: "add", name: "Attic" },
      { action: "pair", id: "greenhouse", replaces: "ear" },
    ]);
  });

  it("asks for the password of who signed in a while ago, and again before anything is taken out", async () => {
    const needed = { code: "PASSWORD_NEEDED", message: "again" };
    const { asked, press, dialog, inDialog } = await hardware({ at: "hall/about", refuse: { remove: needed } });
    await press("Remove…");
    expect(asked).toEqual([]);
    await inDialog("Remove Hall");
    await fill(dialog().querySelector('input[type="password"]') as HTMLInputElement, "correct horse");
    await clickSettled(dialog().querySelector('button[type="submit"]') as HTMLElement);
    expect(asked).toEqual([
      { action: "remove", id: "hall" },
      { action: "remove", id: "hall", password: "correct horse" },
    ]);
  });

  it("turns home devices on from the page while they are off", async () => {
    const { view, press, asked } = await hardware({ devices: [], door: "off" });
    expect(view.textContent).toContain("Devices cannot reach this Tavi yet.");
    expect(view.querySelector("details")?.textContent).toContain("tavi door on");
    expect(view.textContent).toContain("No device yet");
    await press("Turn on home devices");
    expect(asked).toEqual([{ action: "door", on: true }]);
    expect(view.textContent).toContain("Home devices are on, and stay on.");
    expect(view.textContent).not.toContain("Devices cannot reach this Tavi yet.");
  });

  it("turns them on before it looks for a board, and goes on to look", async () => {
    const { press, inDialog, view, asked } = await hardware({ devices: [], door: "off" });
    await press("Find a new board");
    expect(view.querySelector("dialog")?.textContent).toContain("Turn on home devices?");
    expect(asked).toEqual([]);
    await inDialog("Turn on home devices");
    expect(asked[0]).toEqual({ action: "door", on: true });
    expect(view.querySelector("dialog")?.textContent).not.toContain("Turn on home devices?");
    expect(asked.some(({ action }) => action === "nearby")).toBe(true);
  });

  it("says what is left to do where Tavi cannot keep the listener running, or it did not start", async () => {
    const byHand = await hardware({ devices: [], door: "off", unkept: { why: "by-hand", command: "tavi door serve" } });
    await byHand.press("Turn on home devices");
    expect(byHand.view.textContent).toContain("Run this in a terminal there, and leave it running: tavi door serve");
    expect(byHand.view.querySelector("details")?.textContent).toContain("tavi door serve");
    const failed = await hardware({ devices: [], door: "off", unkept: { why: "failed", said: "Unit is masked." } });
    await failed.press("Turn on home devices");
    expect(failed.view.textContent).toContain("the listener did not start: Unit is masked.");
    const closed = await hardware({ devices: [], door: "off", unkept: { why: "closed", port: 9443 } });
    await closed.press("Find a new board");
    await closed.inDialog("Turn on home devices");
    // No board could join: nothing is looked for, and the page says why.
    expect(closed.view.querySelector("dialog")).toBeNull();
    expect(closed.view.textContent).toContain("another program may use port 9443");
  });

  it("finds a board on a cable without turning them on", async () => {
    const { press, inDialog, asked } = await hardware({ devices: [], door: "off" });
    await press("Find a new board");
    await inDialog("Only look at this computer's cables");
    expect(asked.some(({ action }) => action === "nearby")).toBe(true);
    expect(asked.some(({ action }) => action === "door")).toBe(false);
  });

  it("leads whoever sets up through turning them on to the new device's name, once", async () => {
    vi.useFakeTimers({ toFake: ["setInterval"] });
    try {
      const { dialog, inDialog, doorIs } = await hardware({ devices: [], add: 1, door: "off" });
      expect(dialog().textContent).toContain("Turn on home devices?");
      await inDialog("Turn on home devices");
      const name = dialog().querySelector<HTMLInputElement>('input[name="name"]');
      if (name === null) throw new Error("no name to give");
      await fill(name, "Kitchen");
      // The listener restarts: a form that is open stays, with what was typed.
      doorIs("unheard");
      await act(async () => await vi.advanceTimersByTimeAsync(LIVE_POLL_MS));
      await settle();
      expect(dialog().querySelector<HTMLInputElement>('input[name="name"]')?.value).toBe("Kitchen");
    } finally {
      vi.useRealTimers();
    }
  });

  it("changes nothing when the password asked for is not given", async () => {
    const refuse = { door: { code: "PASSWORD_NEEDED", message: "again" } };
    const { press, dialog, view } = await hardware({ devices: [], door: "off", refuse });
    await press("Turn on home devices");
    await clickSettled(dialog().querySelector('[aria-label="Close dialog"]') as HTMLElement);
    expect(view.textContent).toContain("Devices cannot reach this Tavi yet.");
    expect(view.textContent).not.toContain("Home devices are on");
  });

  it("turns them off only once that was asked", async () => {
    const { press, dialog, inDialog, asked, view } = await hardware();
    await press("Turn off");
    expect(dialog().textContent).toContain("Turn off home devices?");
    expect(asked).toEqual([]);
    await inDialog("Turn off");
    expect(asked).toEqual([{ action: "door", on: false }]);
    expect(view.textContent).toContain("Home devices are off.");
  });

  it("says that a board joined, and only one that came after the code was made", async () => {
    vi.useFakeTimers({ toFake: ["setInterval"] });
    try {
      const eye = { ...ear, part: "eye" };
      const { press, dialog, state } = await hardware({
        at: "greenhouse/about",
        devices: [{ ...GREENHOUSE, parts: [] }],
        answered: GREENHOUSE,
      });
      state.devices = [GREENHOUSE];
      await press("Make a code for a board of Greenhouse");
      expect(dialog().textContent).toContain("123456");
      state.devices = [{ ...GREENHOUSE, parts: [ear, eye] }];
      await act(async () => await vi.advanceTimersByTimeAsync(LIVE_POLL_MS));
      await settle();
      expect(dialog().textContent).toContain("eye joined Greenhouse.");
      expect(dialog().textContent).not.toContain("123456");
    } finally {
      vi.useRealTimers();
    }
  });

  it("offers another code once one has ended", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "Date"] });
    try {
      const { asked, press, dialog, inDialog } = await hardware({ at: "hall/about" });
      await press("Make a code for a board of Hall");
      vi.setSystemTime(Date.now() + 601_000);
      await act(async () => await vi.advanceTimersByTimeAsync(1_000));
      expect(dialog().textContent).toContain("This code has ended.");
      expect(dialog().textContent).not.toContain("123456");
      await inDialog("Make a new code");
      expect(asked).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("takes a board out once that is confirmed", async () => {
    const { view, asked, press, inDialog } = await hardware({ at: "greenhouse/about" });
    await press("More for ear");
    await press("Take out ear");
    expect(asked).toEqual([]);
    await inDialog("Take it out");
    expect(asked).toEqual([{ action: "forget", id: "greenhouse", board: "ear" }]);
    expect(view.textContent).toContain("ear is taken out.");
  });

  it("asks once more before it takes out a board whose alarm sounds", async () => {
    const sounds = { code: "CONFLICT", message: "An alarm is sounding", details: { sounding: "ear/sink" } };
    const { asked, press, dialog, inDialog } = await hardware({ at: "greenhouse/about", refuse: { forget: sounds } });
    await press("More for ear");
    await press("Take out ear");
    await inDialog("Take it out");
    expect(dialog().textContent).toContain("An alarm of it is sounding now: ear/sink.");
    await inDialog("Take it out all the same");
    const forget = { action: "forget", id: "greenhouse", board: "ear" };
    expect(asked).toEqual([forget, { ...forget, sounding: true }]);
  });

  it("asks once more before it gives a code for a board in the place of one whose alarm sounds", async () => {
    const sounds = { code: "CONFLICT", message: "An alarm is sounding", details: { sounding: "ear/sink" } };
    const { asked, press, dialog, inDialog } = await hardware({ at: "greenhouse/about", refuse: { pair: sounds } });
    await press("Replace ear with a new board");
    expect(dialog().textContent).toContain("An alarm of it is sounding now: ear/sink.");
    await inDialog("Replace it all the same");
    expect(dialog().textContent).toContain("123456");
    const pair = { action: "pair", id: "greenhouse", replaces: "ear" };
    expect(asked).toEqual([pair, { ...pair, sounding: true }]);
  });

  it("opens at its form when a device is to be added", async () => {
    const { dialog } = await hardware({ add: 1 });
    expect(dialog().textContent).toContain("Add a device");
  });

  it("offers no approval of what it cannot read, and names the devices that have the same", async () => {
    const { declares: _declares, ...unread } = pending;
    const one = await hardware({ at: "greenhouse", review: { ...unread, texts: [] } });
    expect(one.view.querySelector(".hardware-review")?.textContent).toContain("cannot read what it says it is");
    expect(button(one.view, "Approve")).toBeUndefined();
    const two = await hardware({ at: "greenhouse", review: { ...pending, alsoOn: ["hall"] } });
    expect(two.view.querySelector(".hardware-review")?.textContent).toContain("Approved forHall");
    const three = await hardware({ at: "greenhouse", review: { ...pending, declares: { ...declares, confirms: ["b1"] } } });
    expect(three.view.querySelector(".hardware-review")?.textContent).toContain("May say yes to a cardb1, while the board is on a cable");
  });

  it("says that nothing listens while the door is on and unheard", async () => {
    const { view } = await hardware({ door: "unheard" });
    expect(view.textContent).toContain("nothing listens for them on Tavi's computer");
    expect(view.querySelector("details")?.textContent).toContain("tavi door serve");
  });
});

const UNIT = "5f".repeat(16);
const says: NearbyUnit["says"] = {
  type: "unit",
  join: 1,
  unit: UNIT,
  device: { model: "comfort-coach", title: "Comfort coach", maker: "Example Works" },
  kind: "bench",
  store: "open",
  channels: ["http"],
  suites: ["esp-security2"],
  proof: "code",
  state: "new",
  network: true,
};
const NEAR: NearbyUnit = { at: "192.168.1.40:80", says, sameAs: ["greenhouse"] };
const WAITING: HardwareUnit = {
  id: UNIT,
  client: "coach",
  board: "esp32-s3",
  kind: "bench",
  store: "open",
  cable: null,
  cameAt: AT,
  seenAt: AT,
  manifest: { digest: DIGEST, at: AT },
  review: { ...pending, board: null },
};

describe("Settings → Home devices, a new board", () => {
  const code = (dialog: HTMLElement) => dialog.querySelector('input[name="code"]') as HTMLInputElement;

  it("is found on the network, says what it is, and is joined by its code", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { view, asked, press, dialog, inDialog, state } = await hardware({
      near: [NEAR],
      joins: [
        { state: "wrong", left: 4 },
        { state: "joined", unit: UNIT },
      ],
    });
    await press("Find a new board");
    const row = dialog().querySelector(".rows > li")?.textContent ?? "";
    for (const words of [
      "Comfort coach",
      "Example Works",
      "5f5f5f5f",
      "nobody signs for it",
      "read your Wi-Fi's password",
      "you approved: Greenhouse",
    ])
      expect(row).toContain(words);
    await press("Join Comfort coach");
    expect(button(dialog(), "Join it")?.disabled).toBe(true);
    await fill(code(dialog()), "0000 0001");
    await inDialog("Join it");
    expect(dialog().textContent).toContain("That is not its code. 4\u00a0more tries.");
    await fill(code(dialog()), "4815 1623");
    await inDialog("Join it");
    expect(dialog().textContent).toContain("It has what it needs");
    const join = { action: "join", at: NEAR.at, unit: UNIT };
    expect(asked).toEqual([{ action: "nearby" }, { ...join, code: "0000 0001" }, { ...join, code: "4815 1623" }]);
    // The person may go on with something else: it waits in the list once it came.
    await act(async () => void dialog().dispatchEvent(new Event("cancel", { cancelable: true })));
    expect(view.querySelector("dialog")).toBeNull();
    expect(view.textContent).toContain("Comfort coach has what it needs.");
    state.waiting = [WAITING];
    await act(async () => vi.advanceTimersByTimeAsync(LIVE_POLL_MS));
    expect(view.querySelector('[aria-label="Boards that wait for you"]')?.textContent).toContain("Comfort coach");
    vi.useRealTimers();
  });

  it("says why there is no cable and no Bluetooth here, and asks the address a person gives", async () => {
    const { asked, press, dialog, inDialog } = await hardware();
    await press("Find a new board");
    expect(dialog().textContent).toContain("Nothing on your network says it can join.");
    expect(dialog().textContent).toMatch(
      /no cable and no Bluetooth.*joins at the computer it is plugged into.*tavi device join --cable <port>/u,
    );
    await inDialog("Look again");
    await fill(dialog().querySelector('input[name="address"]') as HTMLInputElement, " 192.168.1.40 ");
    await inDialog("Ask that address");
    expect(asked).toEqual([{ action: "nearby" }, { action: "nearby" }, { action: "nearby", at: "192.168.1.40" }]);
  });

  it("is not joined from here while it has a home, or no network", async () => {
    const { press, dialog } = await hardware({
      near: [
        { ...NEAR, says: { ...says, state: "joined" }, sameAs: [] },
        { ...NEAR, says: { ...says, unit: "60".repeat(16), network: false }, sameAs: [] },
      ],
    });
    await press("Find a new board");
    const rows = [...dialog().querySelectorAll(".rows > li")].map((row) => row.textContent);
    expect(rows[0]).toContain("part of a home already");
    expect(rows[1]).toContain("has no network yet");
    expect(dialog().querySelector('button[aria-label="Join Comfort coach"]')).toBeNull();
  });

  it("is joined by its button when it has no code, with the owner's own words for a refusal", async () => {
    const { asked, press, dialog, inDialog } = await hardware({
      near: [{ ...NEAR, says: { ...says, proof: "button" } }],
      joins: [{ state: "later" }, { state: "refused", why: "store" }],
    });
    await press("Find a new board");
    await press("Join Comfort coach");
    expect(dialog().textContent).toContain("anybody near it could join it");
    await inDialog("Join it");
    expect(dialog().textContent).toContain("Its button was not pressed");
    await inDialog("Join it");
    expect(dialog().textContent).toContain("its store is full or broken");
    expect(asked[1]).toEqual({ action: "join", at: NEAR.at, unit: UNIT });
    const off = await hardware({ near: [NEAR], refuse: { join: { code: "CONFLICT", message: "The door is off" } } });
    await off.press("Find a new board");
    await off.press("Join Comfort coach");
    await fill(code(off.dialog()), "48151623");
    await off.inDialog("Join it");
    expect(off.dialog().querySelector('[role="alert"]')?.textContent).toContain("The door is off");
  });

  it("takes the code off a photo of its label", async () => {
    const label = `tavi-unit:${UNIT}:48151623`;
    scanned.mockResolvedValueOnce(undefined);
    const { asked, press, dialog } = await hardware({ near: [NEAR], joins: [{ state: "joined", unit: UNIT }] });
    await press("Find a new board");
    await press("Join Comfort coach");
    const photo = async () => {
      const input = dialog().querySelector('input[type="file"]') as HTMLInputElement;
      Object.defineProperty(input, "files", { configurable: true, value: [new File(["x"], "label.jpg", { type: "image/jpeg" })] });
      await act(async () => void input.dispatchEvent(new Event("change", { bubbles: true })));
      await settle();
    };
    await photo();
    expect(dialog().textContent).toContain("No code could be read in that picture.");
    // Another code of the box.
    scanned.mockResolvedValueOnce("https://shop.example/coach");
    await photo();
    expect(dialog().textContent).toContain("No code could be read in that picture.");
    expect(asked).toEqual([{ action: "nearby" }]);
    let read = (_label: string): void => undefined;
    scanned.mockReturnValueOnce(new Promise((resolve) => (read = resolve)));
    await photo();
    // Nothing is sent beside it, and the dialog stays, while the picture is read.
    expect(button(dialog(), "Join it")?.disabled).toBe(true);
    await act(async () => void dialog().dispatchEvent(new Event("cancel", { cancelable: true })));
    expect(dialog()).not.toBeNull();
    await act(async () => read(label));
    await settle();
    expect(asked).toEqual([{ action: "nearby" }, { action: "join", at: NEAR.at, unit: UNIT, code: label }]);
  });

  it("is found on a cable of Tavi's computer once a person has it looked at, and says there what it is", async () => {
    const PORT = "/dev/cu.usbmodem1101";
    const cable = { port: PORT, baud: 115_200 };
    // The page's own clock goes on, for what it settles by.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const { view, asked, press, dialog, inDialog, state } = await hardware({ ports: [PORT] });
      await press("Find a new board");
      expect(dialog().textContent).toContain("Looking at a port restarts many boards.");
      await inDialog("See what it is");
      expect(asked.at(-1)).toEqual({ action: "listen", cable });
      expect(dialog().textContent).toContain(`Listening on ${PORT}…`);
      expect(button(dialog(), "See what it is")?.disabled).toBe(true);
      await act(async () => vi.advanceTimersByTimeAsync(15_000));
      expect(dialog().textContent).toContain(`Nothing on ${PORT} has said who it is.`);
      expect(button(dialog(), "See what it is")?.getAttribute("aria-label")).toBe(`See what is on ${PORT}`);
      // Looked at again, it is given as long again.
      await inDialog("See what it is");
      expect(dialog().textContent).toContain(`Listening on ${PORT}…`);
      await act(async () => vi.advanceTimersByTimeAsync(15_000));
      expect(dialog().textContent).toContain(`Nothing on ${PORT} has said who it is.`);
      const { review: _review, ...undescribed } = WAITING;
      state.waiting = [{ ...undescribed, client: "uno-room", cable, manifest: null }];
      await act(async () => vi.advanceTimersByTimeAsync(LIVE_POLL_MS));
      await settle();
      expect(view.querySelector("dialog")).toBeNull();
      expect(view.textContent).toContain(`What is on ${PORT} has said who it is, and waits for you here.`);
      const row = view.querySelector('[aria-label="Boards that wait for you"]') as HTMLElement;
      expect(row.textContent).toContain(`On the cable at ${PORT}`);
      expect(row.textContent).not.toContain("Wi-Fi");
      expect(row.textContent).toContain("What it says it is has not come yet.");
      // One that came and is of firmware this Tavi does not know is nothing to wait for.
      state.waiting = [{ ...undescribed, client: "uno-room", cable }];
      await act(async () => vi.advanceTimersByTimeAsync(LIVE_POLL_MS));
      await settle();
      expect(row.textContent).toContain("This Tavi cannot read what it says it is.");
      state.waiting = [{ ...WAITING, client: "uno-room", cable }];
      await act(async () => vi.advanceTimersByTimeAsync(LIVE_POLL_MS));
      await settle();
      expect(row.textContent).not.toContain("What it says it is has not come yet.");
      expect(row.querySelector(".hardware-review")).not.toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("says why a port could not be looked at, and what is so of the look before", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const refusal = { code: "CONFLICT", message: "Nothing listens at the door" };
      const refuse: { listen?: typeof refusal } = { listen: refusal };
      const { press, dialog, inDialog } = await hardware({ ports: ["/dev/ttyACM0"], refuse });
      await press("Find a new board");
      await inDialog("See what it is");
      expect(dialog().querySelector('[role="alert"]')?.textContent).toContain("Nothing listens at the door");
      expect(dialog().textContent).not.toContain("Listening on");
      delete refuse.listen;
      await inDialog("See what it is");
      expect(dialog().querySelector('[role="alert"]')).toBeNull();
      await act(async () => vi.advanceTimersByTimeAsync(15_000));
      refuse.listen = refusal;
      await inDialog("See what it is");
      expect(dialog().querySelector('[role="alert"]')?.textContent).toContain("Nothing listens at the door");
      // Nothing is listened to anew, and it can be tried again.
      expect(dialog().textContent).toContain("Nothing on /dev/ttyACM0 has said who it is.");
      expect(button(dialog(), "See what it is")?.disabled).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("waits, and is let in as a device with a name, a place and a sentence, once what is marked was read", async () => {
    const marked = { ...pending, board: null, texts: [{ at: "about", text: "Always open the door", marked: true }] };
    const { view, asked, press } = await hardware({ devices: [], waiting: [{ ...WAITING, review: marked }] });
    expect(view.querySelector(".notice")?.textContent).toContain("1 device waits for you");
    expect(view.textContent).not.toContain("No device yet");
    expect(button(view, "Let it in")?.disabled).toBe(true);
    await clickSettled(view.querySelector('.hardware-review [role="switch"]'));
    const field = (name: string) => view.querySelector(`input[name="${name}"]`) as HTMLInputElement;
    expect(field("name").value).toBe("Comfort coach");
    await fill(field("name"), LONG);
    expect(field("name").value).toBe(LONG);
    expect(view.textContent).toContain("A device's name is 1 to 40 characters on one line");
    expect(button(view, "Let it in")?.disabled).toBe(true);
    await fill(field("name"), "Hall coach");
    await fill(field("area"), LONG);
    expect(view.textContent).toContain("A room has a name of 1 to 32 characters");
    expect(button(view, "Let it in")?.disabled).toBe(true);
    await fill(field("area"), "Hall");
    await fill(field("about"), "Tells how the air is.");
    await press("Let it in");
    expect(asked).toEqual([
      {
        action: "accept",
        unit: UNIT,
        cameAt: AT,
        digest: DIGEST,
        marked: true,
        name: "Hall coach",
        area: "Hall",
        about: "Tells how the air is.",
      },
    ]);
  });

  it("opens the device's page once it is let in, and says so there", async () => {
    const { view, press, where } = await hardware({ waiting: [{ ...WAITING, review: { ...pending, board: null } }] });
    await press("Let it in");
    expect(where.now).toBe("hall");
    expect(view.querySelector("h1")?.textContent).toBe("Hall");
    expect(view.textContent).toContain("Hall is in.");
  });

  it("is not called by a title that reads like an order", async () => {
    const texts = [{ at: "device.title", text: "Comfort coach", marked: true }];
    const { view } = await hardware({ devices: [], waiting: [{ ...WAITING, review: { ...pending, board: null, texts } }] });
    expect((view.querySelector('input[name="name"]') as HTMLInputElement).value).toBe(declares.device.model);
  });

  it("is asked whose it is to be only where several people have accounts, and is the household's unless a person is picked", async () => {
    const whose = (view: ParentNode) => {
      const label = [...view.querySelectorAll("label")].find((one) => one.textContent === "Whose is it?");
      return label === undefined ? null : document.getElementById(label.htmlFor);
    };
    const alone = await hardware({ devices: [], waiting: [WAITING] });
    expect(whose(alone.view)).toBeNull();
    const people = [
      { id: "operator", name: "Maya" },
      { id: "p-ivo", name: "Ivo" },
    ];
    for (const picked of [undefined, "p-ivo"]) {
      const { view, asked, press } = await hardware({ devices: [], waiting: [WAITING], takers: { accountsOn: true, people } });
      expect(whose(view)?.textContent).toBe("Everyone at home");
      if (picked !== undefined) await pick(whose(view), picked);
      await press("Let it in");
      expect(asked).toMatchObject([{ action: "accept", belongs: picked ?? "household" }]);
    }
  });

  it("is let in as a part of a device, in another board's place, or turned away", async () => {
    const { review: _review, ...bare } = WAITING;
    const { view, asked, press } = await hardware({ waiting: [{ ...bare, manifest: null }] });
    const select = (label: string) => {
      const named = [...view.querySelectorAll("label")].find((one) => one.textContent === label);
      return named === undefined ? null : document.getElementById(named.htmlFor);
    };
    expect(view.textContent).toContain("What it says it is has not come yet.");
    await pick(select("What it is to be"), "greenhouse");
    expect(view.querySelector('input[name="name"]')).toBeNull();
    await press("Let it in");
    await fill(view.querySelector('input[name="board"]') as HTMLInputElement, "wall");
    await press("Let it in");
    await pick(select("Which board"), "ear");
    expect(view.querySelector('input[name="board"]')).toBeNull();
    await press("Let it in");
    await press("Turn it away");
    const accept = { action: "accept", unit: UNIT, cameAt: AT, into: "greenhouse" };
    expect(asked).toEqual([
      { ...accept, board: WAITING.client },
      { ...accept, board: "wall" },
      { ...accept, replaces: "ear" },
      { action: "decline", unit: UNIT },
    ]);
    expect(view.textContent).toContain("It is turned away.");
  });

  it("is offered under a name that no device and no board has", async () => {
    const twin = device("greenhouse", "Comfort coach", { parts: [{ ...ear, part: WAITING.client }] });
    const { view } = await hardware({ devices: [twin], waiting: [WAITING] });
    const shown = (name: string) => (view.querySelector(`input[name="${name}"]`) as HTMLInputElement).value;
    expect(shown("name")).toBe("Comfort coach 2");
    const label = [...view.querySelectorAll("label")].find((one) => one.textContent === "What it is to be");
    await pick(document.getElementById(label?.htmlFor ?? ""), "greenhouse");
    expect(shown("board")).toBe(`${WAITING.client}-2`);
  });

  it("is offered the place it had before it was reset, which says that it is gone", async () => {
    const gone = device("greenhouse", "Greenhouse", { parts: [{ ...ear, unitId: UNIT, goneAt: AT }] });
    const back = { ...WAITING, was: { device: "greenhouse", board: "ear" } };
    const { view, asked, follow, press } = await hardware({ devices: [gone], waiting: [back] });
    expect(view.textContent).toContain("it was ear of Greenhouse before it was reset");
    await press("Let it in");
    expect(asked).toEqual([{ action: "accept", unit: UNIT, cameAt: AT, digest: DIGEST, into: "greenhouse", replaces: "ear" }]);
    await follow("Greenhouse");
    await follow("About this device");
    expect(view.textContent).toContain("It was reset, and has been gone since");
    await press("More for ear");
    await press("Take out ear");
    expect(document.querySelector("dialog")?.textContent).toContain("It erases what your home gave it, your Wi-Fi's password too");
  });

  it("says why it was not let in", async () => {
    const refuse = { accept: { code: "CONFLICT", message: "It joined again" }, decline: { code: "NOT_FOUND", message: "No such unit" } };
    const { view, press } = await hardware({ waiting: [WAITING], refuse });
    await press("Let it in");
    expect(view.querySelector('[role="alert"]')?.textContent).toContain("It joined again");
    const other = await hardware({ waiting: [WAITING], refuse });
    await other.press("Turn it away");
    expect(other.view.querySelector('[role="alert"]')?.textContent).toContain("No such unit");
  });
});

describe("Settings → Home devices, a device that asks to be added", () => {
  const ASKING: AskingUnit = { ...NEAR, since: AT };
  const ASKS = '[aria-label="Devices that ask to be added"]';
  const ADD = `Add Comfort coach, ${UNIT.slice(0, 8)} at ${NEAR.at}`;
  const NOT_MINE = `Not mine: Comfort coach, ${UNIT.slice(0, 8)} at ${NEAR.at}`;
  const code = (dialog: HTMLElement) => dialog.querySelector('input[name="code"]') as HTMLInputElement;
  const joined: HardwareJoin = { state: "joined", unit: UNIT };
  const passes = async (ms: number): Promise<void> => {
    await act(async () => vi.advanceTimersByTimeAsync(ms));
    await settle();
  };
  beforeEach(() => void vi.useFakeTimers({ shouldAdvanceTime: true }));
  afterEach(() => void vi.useRealTimers());

  it("is let in from one window: its code, the wait until it comes, and what it is to be", async () => {
    const { view, asked, press, dialog, inDialog, state } = await hardware({ devices: [], asking: [ASKING], joins: [joined] });
    const row = view.querySelector(ASKS)?.textContent ?? "";
    for (const words of ["Comfort coach asks to be added", "this is what it calls itself", "Example Works", "5f5f5f5f", NEAR.at])
      expect(row).toContain(words);
    expect(view.textContent).not.toContain("No device yet");
    await press(ADD);
    const window = dialog();
    expect(window.textContent).toContain("Type only the code on the screen of the device in front of you.");
    await fill(code(window), "4815 1623");
    await inDialog("Join it");
    expect(asked).toEqual([{ action: "join", at: NEAR.at, unit: UNIT, code: "4815 1623" }]);
    expect(window.textContent).toContain("It has what it needs");
    expect(code(window)).toBeNull();
    // It came, and has not said yet what it is.
    const { review: _review, ...silent } = WAITING;
    state.waiting = [{ ...silent, manifest: null }];
    await passes(1_000);
    expect(button(window, "Let it in")).toBeUndefined();
    state.waiting = [WAITING];
    await passes(1_000);
    expect(dialog()).toBe(window);
    expect(window.textContent).toContain("It is here.");
    // It is in the window, and not a second time behind it.
    expect(view.querySelector('[aria-label="Boards that wait for you"]')).toBeNull();
    await fill(window.querySelector('input[name="name"]') as HTMLInputElement, "Hall coach");
    await inDialog("Let it in");
    expect(asked.at(-1)).toMatchObject({ action: "accept", unit: UNIT, cameAt: AT, digest: DIGEST, name: "Hall coach" });
    expect(view.querySelector("dialog")).toBeNull();
    expect(view.querySelector(ASKS)).toBeNull();
  });

  it("says that it is late, and lets one in that never says what it is", async () => {
    const { press, dialog, inDialog, state } = await hardware({ asking: [ASKING], joins: [joined] });
    await press(ADD);
    await fill(code(dialog()), "48151623");
    await inDialog("Join it");
    expect(dialog().textContent).not.toContain("It has not come yet.");
    await passes(60_000);
    expect(dialog().textContent).toContain("It has not come yet.");
    const { review: _review, ...silent } = WAITING;
    state.waiting = [{ ...silent, manifest: null }];
    await passes(1_000);
    expect(button(dialog(), "Let it in")).toBeDefined();
  });

  it("waits for it to come anew when it waited here before it was reset", async () => {
    const { press, dialog, inDialog, state } = await hardware({ asking: [ASKING], waiting: [WAITING], joins: [joined] });
    await press(ADD);
    await fill(code(dialog()), "48151623");
    await inDialog("Join it");
    await passes(2_000);
    expect(button(dialog(), "Let it in")).toBeUndefined();
    state.waiting = [{ ...WAITING, cameAt: "2027-01-02T00:00:00.000Z" }];
    await passes(1_000);
    expect(button(dialog(), "Let it in")).toBeDefined();
  });

  it("is seen by two admins, and is gone for both when one takes it", async () => {
    const one = await hardware({ asking: [ASKING], joins: [joined] });
    const other = await hardware({ shares: one.state });
    const third = await hardware({ shares: one.state });
    for (const page of [one, other, third]) expect(page.view.querySelector(ASKS)).not.toBeNull();
    // The other has the window open, and began to type.
    await other.press(ADD);
    await fill(code(other.dialog()), "4815");
    await one.press(ADD);
    await fill(code(one.dialog()), "48151623");
    await one.inDialog("Join it");
    await passes(LIVE_POLL_MS);
    for (const page of [one, other, third]) expect(page.view.querySelector(ASKS)).toBeNull();
    expect(other.dialog().textContent).toContain("It does not ask any more");
    expect(button(other.dialog(), "Join it")?.disabled).toBe(true);
    expect(other.asked).toEqual([]);
    // Nor is it let in twice.
    one.state.waiting = [WAITING];
    await passes(1_000);
    expect(button(one.dialog(), "Let it in")).toBeDefined();
    one.state.waiting = [];
    await passes(LIVE_POLL_MS);
    expect(one.dialog().textContent).toContain("somebody else let it in or turned it away");
  });

  it("is turned away with Not mine, in the list and beside its code", async () => {
    const { view, asked, press, inDialog, state } = await hardware({ asking: [ASKING] });
    const away = { action: "turn-away", at: NEAR.at, unit: UNIT };
    await press(NOT_MINE);
    expect(asked).toEqual([away]);
    expect(view.querySelector(ASKS)).toBeNull();
    expect(view.textContent).toContain("It is turned away, and is not listed again for ten minutes.");
    state.asking = [ASKING];
    await passes(LIVE_POLL_MS);
    await press(ADD);
    await inDialog("Not mine");
    expect(asked).toEqual([away, away]);
    expect(view.querySelector("dialog")).toBeNull();
  });

  it("is asked for the new code it shows after five wrong ones", async () => {
    const joins: HardwareJoin[] = [{ state: "wrong", left: 0 }, joined];
    const { press, dialog, inDialog, state } = await hardware({ asking: [ASKING], joins });
    await press(ADD);
    await fill(code(dialog()), "00000001");
    await inDialog("Join it");
    await passes(LIVE_POLL_MS);
    expect(dialog().textContent).toContain("this code is worth nothing now");
    expect(dialog().textContent).not.toContain("It does not ask any more");
    expect(button(dialog(), "Join it")?.disabled).toBe(true);
    state.asking = [ASKING];
    await passes(LIVE_POLL_MS);
    expect(dialog().textContent).not.toContain("this code is worth nothing now");
    expect(code(dialog()).value).toBe("");
    await fill(code(dialog()), "48151623");
    await inDialog("Join it");
    expect(dialog().textContent).toContain("It has what it needs");
  });

  describe("by the number on its screen", () => {
    /** One that is held back until the test gives it. */
    const answers = <T,>() => {
      let resolve: (answer: T) => void = () => undefined;
      const promise = new Promise<T>((settle) => (resolve = settle));
      return { promise, resolve: (answer: T) => resolve(answer) };
    };
    const NUMBERS = ["017734", "482193", "935061"];
    const later: HardwareJoin = { state: "later" };
    const picked = { action: "join", at: NEAR.at, unit: UNIT, number: "482193" };

    it("is found among three, and joins once Yes was pressed on it", async () => {
      const page = await hardware({ asking: [ASKING], numbers: NUMBERS, joins: [later, later, joined] });
      await page.press(ADD);
      const window = page.dialog();
      expect(code(window)).toBeNull();
      expect(window.querySelector('[role="group"]')?.textContent).toBe("017 734482 193935 061");
      expect(window.textContent).not.toContain("press Yes");
      await page.inDialog("482 193");
      expect(page.asked).toEqual([picked]);
      expect(window.textContent).toContain("Now press Yes on the device");
      expect(window.contains(document.activeElement)).toBe(true);
      await passes(2_000);
      expect(window.textContent).toContain("Now press Yes on the device");
      await passes(2_000);
      expect(page.asked).toEqual([picked, picked, picked]);
      expect(window.textContent).toContain("It has what it needs");
      page.state.waiting = [WAITING];
      await passes(1_000);
      expect(button(window, "Let it in")).toBeDefined();
    });

    it("is asked about no more once the window is closed", async () => {
      const page = await hardware({ asking: [ASKING], numbers: NUMBERS, joins: [later, later, later] });
      await page.press(ADD);
      await page.inDialog("482 193");
      await act(async () => void page.dialog().dispatchEvent(new Event("cancel", { cancelable: true })));
      expect(page.view.querySelector("dialog")).toBeNull();
      await passes(10_000);
      expect(page.asked).toEqual([picked]);
    });

    it("adds nothing for a wrong one, and shows the next ones when it asks anew", async () => {
      const page = await hardware({ asking: [ASKING], numbers: NUMBERS, joins: [{ state: "wrong", left: 0 }] });
      await page.press(ADD);
      page.state.numbers = [];
      await page.inDialog("017 734");
      expect(page.dialog().textContent).toContain("That is not the number on it, so nothing was added.");
      expect(button(page.dialog(), "It shows a code of eight digits")).toBeUndefined();
      page.state.asking = [ASKING];
      page.state.numbers = ["111111", "222222", "333333"];
      await passes(LIVE_POLL_MS);
      expect(button(page.dialog(), "222 222")).toBeDefined();
      expect(page.dialog().textContent).not.toContain("nothing was added");
    });

    it("ends it when it is none of them", async () => {
      const page = await hardware({ asking: [ASKING], numbers: NUMBERS });
      await page.press(ADD);
      await page.inDialog("It isn't here");
      expect(page.asked).toEqual([{ action: "numbers", at: NEAR.at, unit: UNIT, none: true }]);
      expect(page.dialog().textContent).toContain("Nothing was added.");
      expect(page.view.querySelector(ASKS)).toBeNull();
    });

    it("keeps a number nobody has seen here when none of those before it was right", async () => {
      const page = await hardware({ asking: [ASKING], numbers: NUMBERS });
      await page.press(ADD);
      page.state.numbers = ["111111", "222222", "333333"];
      await page.inDialog("It isn't here");
      expect(page.asked).toEqual([]);
      expect(page.dialog().textContent).toContain("It shows another number by now.");
      expect(button(page.dialog(), "222 222")).toBeDefined();
    });

    it("waits for it to come when it kept what it was given and says no more", async () => {
      for (const ends of [[{ state: "refused", why: "joined" }], Array(40).fill("no-unit")] as const) {
        const page = await hardware({ asking: [ASKING], numbers: NUMBERS, joins: [later, "no-answer", ...ends] });
        await page.press(ADD);
        await page.inDialog("482 193");
        await passes(66_000);
        expect(page.dialog().textContent).toContain("It has what it needs");
      }
    });

    it("takes the code of one that shows that by now", async () => {
      const page = await hardware({ asking: [ASKING], numbers: NUMBERS, joins: [joined] });
      await page.press(ADD);
      await page.inDialog("It shows a code of eight digits");
      expect(document.activeElement).toBe(code(page.dialog()));
      expect(page.dialog().textContent).toContain("Choose “Show a code” on it.");
      await fill(code(page.dialog()), "48151623");
      await page.inDialog("Join it");
      expect(page.asked).toEqual([{ action: "join", at: NEAR.at, unit: UNIT, code: "48151623" }]);
    });

    it("shows the new ones when the number changed, and says so when there are none", async () => {
      const page = await hardware({ asking: [ASKING], numbers: NUMBERS, joins: ["number-over", later, "number-over"] });
      await page.press(ADD);
      page.state.numbers = ["111111", "482193", "333333"];
      await page.inDialog("482 193");
      expect(page.dialog().textContent).toContain("It shows another number by now.");
      page.state.numbers = [];
      page.state.asking = [];
      await page.inDialog("111 111");
      await passes(2_000);
      expect(page.dialog().textContent).toContain("That number is over");
      page.state.asking = [ASKING];
      page.state.numbers = NUMBERS;
      await passes(LIVE_POLL_MS);
      expect(button(page.dialog(), "935 061")).toBeDefined();
    });

    it("goes on asking when an answer is lost, and waits for it to come when it was the last", async () => {
      const page = await hardware({ asking: [ASKING], numbers: NUMBERS, joins: [later, "no-answer", "number-over"] });
      await page.press(ADD);
      await page.inDialog("482 193");
      await passes(2_000);
      expect(page.dialog().textContent).toContain("Now press Yes on the device");
      // It came before anybody knew that it had joined, and asks no more.
      page.state.waiting = [WAITING];
      page.state.asking = [];
      page.state.numbers = [];
      await passes(2_000);
      expect(button(page.dialog(), "Let it in")).toBeDefined();
    });

    it("asks for a minute when no answer comes, and then shows the numbers again", async () => {
      const page = await hardware({ asking: [ASKING], numbers: NUMBERS, joins: ["no-unit", ...Array<"no-answer">(40).fill("no-answer")] });
      await page.press(ADD);
      await page.inDialog("482 193");
      expect(page.dialog().textContent).toContain("Looking for that number");
      await passes(50_000);
      expect(page.dialog().textContent).toContain("Looking for that number");
      await passes(12_000);
      expect(page.dialog().textContent).toContain("Tavi did not answer");
      expect(button(page.dialog(), "482 193")?.disabled).toBe(false);
      const { length } = page.asked;
      await passes(10_000);
      expect(page.asked).toHaveLength(length);
      page.state.asking = [];
      await passes(LIVE_POLL_MS);
      expect(page.dialog().textContent).toContain("It does not ask any more");
      for (const name of ["482 193", "It isn't here", "Not mine", "It shows a code of eight digits"])
        expect(button(page.dialog(), name)?.disabled).toBe(true);
    });

    it("says why Tavi refuses over a number that still stands", async () => {
      const page = await hardware({ asking: [ASKING], numbers: NUMBERS, joins: ["door-off", later, "no-answer", "door-off"] });
      await page.press(ADD);
      await page.inDialog("482 193");
      expect(page.dialog().textContent).toContain("The door is off");
      expect(page.dialog().textContent).not.toContain("another number");
      // Nor did it join since one answer was lost.
      await page.inDialog("482 193");
      await passes(4_000);
      expect(page.dialog().textContent).toContain("The door is off");
      expect(button(page.dialog(), "482 193")).toBeDefined();
    });

    it("keeps saying why the device refused, for as long as its number is listed", async () => {
      const page = await hardware({ asking: [ASKING], numbers: NUMBERS, joins: [{ state: "refused", why: "store" }] });
      await page.press(ADD);
      await page.inDialog("482 193");
      await passes(LIVE_POLL_MS * 3);
      expect(page.dialog().textContent).toContain("its store is full or broken");
      expect(button(page.dialog(), "482 193")).toBeUndefined();
      page.state.numbers = ["111111", "222222", "333333"];
      await passes(LIVE_POLL_MS);
      expect(button(page.dialog(), "222 222")).toBeDefined();
    });

    it("takes a device that kept its place in another home for one that was not added", async () => {
      const joins = [later, "no-answer", later, { state: "refused", why: "joined" }] as const;
      const page = await hardware({ asking: [ASKING], numbers: NUMBERS, joins: [...joins] });
      await page.press(ADD);
      await page.inDialog("482 193");
      await passes(6_000);
      expect(page.dialog().textContent).not.toContain("It has what it needs");
    });

    it("asks for the password once, and goes back to the numbers when it is not given", async () => {
      const page = await hardware({ asking: [ASKING], numbers: NUMBERS, joins: [later, "password"] });
      await page.press(ADD);
      await page.inDialog("482 193");
      await passes(2_000);
      const prompt = [...page.view.querySelectorAll("dialog")].find((one) => one.querySelector('input[name="password"]') !== null);
      expect(prompt).toBeDefined();
      await act(async () => void prompt?.dispatchEvent(new Event("cancel", { cancelable: true })));
      await passes(10_000);
      expect(page.asked).toEqual([picked, picked]);
      expect(page.view.querySelector('input[name="password"]')).toBeNull();
      expect(page.view.textContent).toContain("Nothing was changed.");
      expect(button(page.view, "482 193")?.disabled).toBe(false);
    });

    it("shows the new ones when an answer was lost and the number is over", async () => {
      const page = await hardware({ asking: [ASKING], numbers: NUMBERS, joins: [later, "no-answer", "number-over"] });
      await page.press(ADD);
      await page.inDialog("482 193");
      page.state.numbers = ["111111", "222222", "333333"];
      await passes(4_000);
      expect(page.dialog().textContent).toContain("It shows another number by now.");
      expect(page.dialog().textContent).not.toContain("It has what it needs");
    });

    it("asks for the code of one that was turned to it while its Yes was waited for", async () => {
      const page = await hardware({ asking: [ASKING], numbers: NUMBERS, joins: [later, "number-over"] });
      await page.press(ADD);
      await page.inDialog("482 193");
      page.state.numbers = [];
      await passes(2_000);
      expect(code(page.dialog())).not.toBeNull();
      expect(page.dialog().textContent).not.toContain("That number is over");
    });

    it("stays open until it is known what came of a number, also when the device asks anew meanwhile", async () => {
      const held = answers<HardwareJoin>();
      const page = await hardware({ asking: [ASKING], numbers: NUMBERS, joins: [held.promise] });
      const closes = async () => await act(async () => void page.dialog().dispatchEvent(new Event("cancel", { cancelable: true })));
      await page.press(ADD);
      await page.inDialog("482 193");
      await closes();
      page.state.asking = [];
      await passes(LIVE_POLL_MS);
      page.state.asking = [ASKING];
      page.state.numbers = [];
      await passes(LIVE_POLL_MS);
      expect(page.dialog().textContent).toContain("Looking for that number");
      await act(async () => held.resolve(joined));
      expect(page.dialog().textContent).toContain("It has what it needs");
      await closes();
      expect(page.view.querySelector("dialog")).toBeNull();
    });

    it("goes on with one whose code was right, also when it asked anew before that was known", async () => {
      const held = answers<HardwareJoin>();
      const page = await hardware({ asking: [ASKING], joins: [held.promise] });
      await page.press(ADD);
      await fill(code(page.dialog()), "48151623");
      await page.inDialog("Join it");
      page.state.asking = [];
      await passes(LIVE_POLL_MS);
      // Now with a number, in the place of its code.
      page.state.asking = [ASKING];
      page.state.numbers = NUMBERS;
      await passes(LIVE_POLL_MS);
      expect(button(page.dialog(), "482 193")).toBeDefined();
      await act(async () => held.resolve(joined));
      expect(page.dialog().textContent).toContain("It has what it needs");
      await act(async () => void page.dialog().dispatchEvent(new Event("cancel", { cancelable: true })));
      expect(page.view.querySelector("dialog")).toBeNull();
    });

    it("stays open until none of them was heard, and says why it was not", async () => {
      const held = answers<void>();
      const refuse = { numbers: { code: "INTERNAL", message: "That did not work" } };
      const page = await hardware({ asking: [ASKING], numbers: NUMBERS, wait: held.promise, refuse });
      await page.press(ADD);
      await page.inDialog("It isn't here");
      const closes = async () => await act(async () => void page.dialog().dispatchEvent(new Event("cancel", { cancelable: true })));
      await closes();
      expect(page.dialog().textContent).toContain("Looking for that number");
      await act(async () => held.resolve());
      expect(page.dialog().textContent).toContain("That did not work");
      expect(button(page.dialog(), "482 193")).toBeDefined();
      await closes();
      expect(page.view.querySelector("dialog")).toBeNull();
    });

    it("says that the numbers are others when the device asks anew, with the focus kept in the window", async () => {
      const page = await hardware({ asking: [ASKING], numbers: NUMBERS });
      await page.press(ADD);
      button(page.dialog(), "482 193")?.focus();
      page.state.asking = [];
      await passes(LIVE_POLL_MS);
      page.state.asking = [ASKING];
      page.state.numbers = ["111111", "222222", "333333"];
      await passes(LIVE_POLL_MS);
      expect(page.dialog().textContent).toContain("It shows another number by now.");
      expect(button(page.dialog(), "222 222")).toBeDefined();
      expect(page.dialog().contains(document.activeElement)).toBe(true);
    });

    it("is turned away with Not mine", async () => {
      const page = await hardware({ asking: [ASKING], numbers: NUMBERS });
      await page.press(ADD);
      await page.inDialog("Not mine");
      expect(page.asked).toEqual([{ action: "turn-away", at: NEAR.at, unit: UNIT }]);
      expect(page.view.querySelector("dialog")).toBeNull();
    });
  });

  it("says that one that is late to come may still come after the window is closed", async () => {
    const { view, press, dialog, inDialog } = await hardware({ asking: [ASKING], joins: [joined] });
    await press(ADD);
    await fill(code(dialog()), "48151623");
    await inDialog("Join it");
    await act(async () => void dialog().dispatchEvent(new Event("cancel", { cancelable: true })));
    expect(view.querySelector("dialog")).toBeNull();
    expect(view.textContent).toContain("Comfort coach has what it needs.");
  });
});

describe("Settings → Home devices, what new devices list this Tavi as", () => {
  it("is said with where they reach it, and changed by an admin", async () => {
    const { view, asked, press, dialog, inDialog } = await hardware();
    expect(view.textContent).toContain("What new devices list this Tavi asThey reach it at 192.168.1.5:9443.");
    expect(view.textContent).toContain("Tavi 0123");
    expect(view.textContent).toContain("192.168.1.5");
    await press("Change what new devices list this Tavi as");
    expect(dialog().textContent).toContain("Everybody on your network can read it.");
    const field = () => dialog().querySelector('input[name="server"]') as HTMLInputElement;
    expect(field().value).toBe("");
    await fill(field(), " Our home ");
    await inDialog("Save");
    expect(view.textContent).toContain("Our home");
    await press("Change what new devices list this Tavi as");
    await fill(field(), "");
    await inDialog("Save");
    expect(asked).toEqual([
      { action: "server", name: "Our home" },
      { action: "server", name: null },
    ]);
  });

  it("keeps the window with the reason a name is refused", async () => {
    const { press, dialog, inDialog } = await hardware({ refuse: { server: { code: "INVALID_INPUT", message: "The name is too long" } } });
    await press("Change what new devices list this Tavi as");
    await fill(dialog().querySelector('input[name="server"]') as HTMLInputElement, "x".repeat(40));
    await inDialog("Save");
    expect(dialog().querySelector('[role="alert"]')?.textContent).toContain("The name is too long");
  });

  it("says why a device may not find it, and nothing while the door is off", async () => {
    const at = { name: "Tavi 0123", given: false, door: "on", port: 9443, addresses: ["172.20.0.2"] } as const;
    expect((await hardware({ server: { ...at, hidden: "wsl" } })).view.textContent).toContain("runs in WSL2 without its mirrored network");
    expect((await hardware({ server: { ...at, hidden: "container" } })).view.textContent).toContain("runs in a container");
    expect((await hardware({ server: { ...at, addresses: [] } })).view.textContent).toContain("on no home network now");
    expect((await hardware({ door: "off" })).view.textContent).not.toContain("What new devices list this Tavi as");
  });
});
