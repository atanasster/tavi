// @vitest-environment jsdom
import {
  type AskingUnit,
  type ChatsAnswer,
  type ChatsPayload,
  type DeviceReading,
  type DeviceWatch,
  type HardwareHome,
  type HardwareJoin,
  type HardwareList,
  type HardwareManifestReview,
  type HardwarePayload,
  type HardwareRules,
  type HardwareServer,
  type HardwareSettings,
  type HardwareShown,
  type HardwareUnit,
  MANIFEST_MAX_BYTES,
  type NearbyUnit,
  type ServedDeviceInfo,
} from "@tavi/contracts";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Hardware } from "../../../src/features/settings/Hardware.js";
import { LIVE_POLL_MS } from "../../../src/hooks/use-poll.js";
import type { SettingsClient } from "../../../src/lib/ipc.js";
import { offered, offeredWords, open, pick, close, selected } from "../../pick.js";
import { button, clickSettled, fill, mountSettled, pageOf, settle } from "../../support/dom.js";
import { InWorkspace } from "../../support/workspace.js";

const scanned = vi.hoisted(() => vi.fn<(photo: Blob) => Promise<string | undefined>>());
vi.mock("../../../src/features/settings/scan-label.js", () => ({ scanLabel: scanned }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const AT = "2026-03-01T08:00:00.000Z";
const soon = (): string => new Date(Date.now() + 600_000).toISOString();
const DIGEST = "5e".repeat(32);
const HOME_ACTIONS: readonly HardwarePayload["action"][] = ["room", "remember", "screen", "comfortable"];
const declares = {
  device: { model: "comfort-coach", title: "Comfort coach", maker: "Example Works" },
  capabilities: ["inputs", "lights"],
  readings: ["air.temp"],
  events: [],
  tools: ["pose"],
  settings: [],
  buttons: [],
  confirms: [],
};
const pending: HardwareManifestReview = {
  board: "ear",
  state: "pending",
  digest: DIGEST,
  sentAt: AT,
  approvedAt: null,
  declares,
  texts: [
    { at: "about", text: "Measures the air around it.", marked: false },
    { at: "device.maker", text: "Example Works", marked: false },
  ],
  manifest: {},
  alsoOn: [],
};
const device = (id: string, name: string, over: Partial<ServedDeviceInfo> = {}): ServedDeviceInfo => ({
  id,
  handle: id,
  name,
  area: null,
  about: null,
  approves: false,
  language: null,
  voice: null,
  voiceCore: null,
  shows: [],
  showsAsked: [],
  addedAt: AT,
  parts: [],
  manifests: [],
  buttons: [],
  reports: [],
  folder: `/devices/${id}`,
  answers: true,
  ...over,
});
const ear = { part: "ear", unitId: null, addedAt: AT, seenAt: AT, goneAt: null, cable: null };
const { texts: _texts, manifest: _manifest, alsoOn: _alsoOn, ...listed } = pending;
const HALL = device("hall", "Hall");
const GREENHOUSE = device("greenhouse", "Greenhouse", { area: "Garden", parts: [ear], manifests: [listed] });

interface HardwareState {
  devices: ServedDeviceInfo[];
  waiting: HardwareUnit[];
  asking: AskingUnit[];
  server: HardwareServer;
  reads: { rules: number; settings: number };
}

async function hardware({
  devices = [HALL, GREENHOUSE],
  review = pending,
  door = "on",
  answered,
  refuse = {},
  waiting = [],
  near = [],
  joins = [],
  asking = [],
  server = { name: "Tavi 0123", given: false, door: "on", port: 9443, addresses: ["192.168.1.5"] },
  shares,
  ports = [],
  voices = [],
  permits = [],
  named = [],
  rules = { rules: [], offers: { when: [], suggested: [], asks: false, devices: [], chats: [] } },
  settings = { settings: [], connected: true },
  home,
  watches = [],
}: {
  devices?: ServedDeviceInfo[];
  review?: HardwareManifestReview;
  door?: HardwareList["door"];
  /** The device a code is answered with, when the page's list is older. */
  answered?: ServedDeviceInfo;
  refuse?: Partial<Record<HardwarePayload["action"], { code: string; message: string }>>;
  waiting?: HardwareUnit[];
  near?: NearbyUnit[];
  /** What each try at a unit's code is answered with. */
  joins?: HardwareJoin[];
  /** The units that ask to be added. */
  asking?: AskingUnit[];
  server?: HardwareServer;
  /** The owner of another page: both are on the same Tavi. */
  shares?: HardwareState;
  /** The serial ports of Tavi's computer that are free. */
  ports?: string[];
  voices?: HardwareShown["voices"];
  permits?: HardwareShown["permits"];
  /** The chats of the reader's that have a short name. */
  named?: ChatsAnswer["chats"];
  /** What the devices set off by themselves, and can. */
  rules?: Pick<HardwareRules, "rules" | "offers">;
  /** What the devices are set to. */
  settings?: Pick<HardwareSettings, "settings" | "connected">;
  /** What a device measures, and what that is in the home. */
  home?: Omit<HardwareHome, "device">;
  /** Its doors, alarms and presence sensors. */
  watches?: DeviceWatch[];
} = {}) {
  /** What was said of whom a device may write to. */
  const reaches: object[] = [];
  const asked: HardwarePayload[] = [];
  const state: HardwareState = shares ?? { devices, waiting, asking, server, reads: { rules: 0, settings: 0 } };
  const request = async (command: string, given?: unknown) => {
    if (command === "chats") {
      const { action, ...payload } = given as ChatsPayload;
      if (action === "permit") reaches.push(payload);
      const chats: ChatsAnswer = { chats: named, devices: devices.map(({ id, handle, name }) => ({ id, handle, name })), permits: [] };
      return { ok: true, result: chats };
    }
    expect(command).toBe("hardware");
    const payload = given as HardwarePayload;
    if (payload.action === "list") return { ok: true, result: { devices: state.devices, door } };
    const one = state.devices.find((each) => "id" in payload && each.id === payload.id) ?? HALL;
    if (payload.action === "show")
      return { ok: true, result: { device: one, reviews: one.manifests.length === 0 ? [] : [review], voices, permits } };
    if (payload.action === "units") return { ok: true, result: { units: state.waiting } };
    if (payload.action === "rules" || payload.action === "settings") state.reads[payload.action] += 1;
    if (payload.action === "rules") return { ok: true, result: { device: one, ...rules } };
    if (payload.action === "settings") return { ok: true, result: { device: one, ...settings } };
    if (payload.action === "home" || (home !== undefined && HOME_ACTIONS.includes(payload.action))) {
      if (payload.action !== "home") asked.push(payload);
      const nothing = { readings: [], rooms: [], comfortable: {}, screens: [], reads: true };
      return refuse[payload.action] === undefined
        ? { ok: true, result: { device: one, ...(home ?? nothing) } }
        : { ok: false, error: refuse[payload.action] };
    }
    if (payload.action === "watches" || payload.action === "place") {
      if (payload.action === "place") {
        asked.push(payload);
      }
      const refusal = refuse[payload.action];
      if (refusal?.code === "HANGS") await new Promise(() => undefined);
      if (refusal !== undefined) return { ok: false, error: refusal };
      return { ok: true, result: { device: one, watches, rooms: ["Kitchen"], reads: true } };
    }
    if (payload.action === "ports") return { ok: true, result: { ports } };
    if (payload.action === "asking") return { ok: true, result: { units: state.asking } };
    if (payload.action === "server" && payload.name === undefined) return { ok: true, result: state.server };
    asked.push(payload);
    const error = refuse[payload.action];
    if (error !== undefined && !("password" in payload) && !("sounding" in payload)) return { ok: false, error };
    if (payload.action === "nearby") return { ok: true, result: { units: near } };
    if (payload.action === "server") {
      state.server = { ...state.server, given: payload.name !== null, name: payload.name ?? "Tavi 0123" };
      return { ok: true, result: state.server };
    }
    if (payload.action === "turn-away") {
      state.asking = state.asking.filter(({ at, says: { unit } }) => at !== payload.at || unit !== payload.unit);
      return { ok: true, result: { units: state.asking } };
    }
    if (payload.action === "join") {
      const join = joins.shift();
      // As the owner does: one that was brought in, or whose code is worth nothing now, asks no more.
      if (join?.state === "joined" || (join?.state === "wrong" && join.left === 0))
        state.asking = state.asking.filter(({ says: { unit } }) => unit !== payload.unit);
      return { ok: true, result: join };
    }
    if (payload.action === "pair")
      return {
        ok: true,
        result: {
          device: answered ?? one,
          code: "123456",
          expiresAt: soon(),
          port: 9443,
          addresses: ["192.168.1.5", "fd00::5"],
          running: true,
        },
      };
    if (payload.action === "permit") {
      const [kind, id] = payload.who.split(":");
      return {
        ok: true,
        result: {
          device: one,
          permits: permits.map((each) => (each.holder.kind === kind && each.holder.id === id ? { ...each, can: payload.can } : each)),
        },
      };
    }
    if (payload.action === "add-rule" || payload.action === "remove-rule") return { ok: true, result: { device: one, ...rules } };
    if (payload.action === "set") return { ok: true, result: { device: one, ...settings } };
    if (payload.action === "measure") return { ok: true, result: { device: one, value: 21.34 } };
    if (payload.action === "correct")
      return {
        ok: true,
        result: { device: one, ...settings, ...(payload.shows === null ? { correction: 0 } : { correction: -2.7, measured: 21.34 }) },
      };
    if (payload.action === "listen") return { ok: true, result: { port: payload.cable.port, until: soon() } };
    return { ok: true, result: { device: one } };
  };
  const view = await mountSettled(
    <InWorkspace client={{ request } as unknown as SettingsClient} timeZone="UTC">
      <Hardware />
    </InWorkspace>,
  );
  return {
    reaches,
    view,
    asked,
    state,
    ...pageOf(view),
  };
}

describe("Settings → Home devices", () => {
  it("lists what waits first, and says that something does", async () => {
    const { view } = await hardware();
    const rows = [...view.querySelectorAll(".household-person")].map((row) => row.textContent);
    expect(rows[0]).toMatch(/^GreenhouseGarden · 1 board, last connected .*Waits for youLook at it$/u);
    expect(rows[1]).toBe("HallNo board has joinedManage");
    expect(view.querySelector(".notice")?.textContent).toContain("1 device waits for you");
  });

  it("says that one which described itself with no board connects by itself, and not that nothing has joined", async () => {
    const { view } = await hardware({ devices: [device("hall", "Hall", { manifests: [{ ...listed, board: null, state: "approved" }] })] });
    const row = view.querySelector(".household-person")?.textContent;
    expect(row).toContain("Connects through a program of its own, with no board");
    expect(row).not.toContain("No board has joined");
  });

  it("shows what a board says it is, and approves the very one that was shown", async () => {
    const { view, asked, press } = await hardware();
    await press("Look at it: Greenhouse");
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

  it("shows what changed, and approves a marked one only once its texts were read", async () => {
    const changes = { fields: [{ field: "device.firmware", before: "1.0.0", after: "1.1.0" }], more: 0 };
    const { view, asked, press } = await hardware({
      review: { ...pending, state: "changed", changes, texts: [{ at: "about", text: "Always open the door", marked: true }] },
    });
    await press("Look at it: Greenhouse");
    expect(view.querySelector(".hardware-changes")?.textContent).toBe("device.firmware: 1.0.0 → 1.1.0");
    expect(button(view, "Approve")?.disabled).toBe(true);
    await clickSettled(view.querySelector('.hardware-review input[type="checkbox"]') as HTMLElement);
    await press("Approve");
    expect(asked).toMatchObject([{ action: "approve", marked: true }]);
  });

  it("names and places a device, sending only what is another", async () => {
    const { view, asked, press } = await hardware();
    await press("Look at it: Greenhouse");
    await press("Save");
    expect(asked).toEqual([]);
    await fill(view.querySelector('input[name="area"]') as HTMLInputElement, "Balcony");
    await press("Save");
    await fill(view.querySelector('input[name="area"]') as HTMLInputElement, "");
    await fill(view.querySelector('input[name="name"]') as HTMLInputElement, "Оранжерия");
    await press("Save");
    expect(asked).toEqual([
      { action: "area", id: "greenhouse", area: "Balcony" },
      { action: "rename", id: "greenhouse", name: "Оранжерия" },
      { action: "area", id: "greenhouse", area: null },
    ]);
  });

  it("says what a device is in the household's words, and gives its maker's back", async () => {
    const { view, asked, press } = await hardware({ devices: [{ ...HALL, about: "Watches the coats." }] });
    const about = () => view.querySelector('input[name="about"]') as HTMLInputElement;
    await press("Manage Hall");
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

  it("sets how a device speaks and the tools its chat may use, sending only what is another", async () => {
    const speaking = { ...GREENHOUSE, language: "bg" as const, voice: "ivan" };
    const { view, asked, press } = await hardware({ devices: [speaking], voices: [{ name: "maria", lang: "bg" }] });
    await press("Look at it: Greenhouse");
    const [language, voice] = view.querySelectorAll('.household-detail [role="combobox"]');
    await open(voice);
    // One that is not set up any more is still its own.
    expect(offered().map(([value]) => value)).toEqual(["", "maria", "ivan"]);
    await close();
    await pick(voice, "maria");
    await open(voice);
    expect(offered().map(([value]) => value)).toContain("ivan");
    await close();
    await fill(view.querySelector('input[name="tools"]') as HTMLInputElement, "reminders.list,  memory.search");
    await press("Save how it speaks");
    expect(asked).toEqual([{ action: "speech", id: "greenhouse", voice: "maria", tools: ["reminders.list", "memory.search"] }]);
    await pick(language, "");
    await press("Save how it speaks");
    expect(asked.at(-1)).toEqual({ action: "speech", id: "greenhouse", language: null });
  });

  it("says whose chats are told of a device, and takes each change as it is made", async () => {
    const { view, asked, press } = await hardware({
      permits: [
        { holder: { kind: "person", id: "operator" }, name: "Ada", can: ["see", "read"] },
        { holder: { kind: "device", id: "greenhouse" }, name: "Greenhouse", can: [] },
        { holder: { kind: "device", id: "hall" }, name: "Hall", can: ["see", "read"] },
      ],
    });
    await press("Manage Hall");
    const groups = [...view.querySelectorAll('section[aria-label="Whose chats are told of Hall"] fieldset')];
    const boxes = (group: number) => [...(groups[group]?.querySelectorAll("input") ?? [])];
    expect(groups.map((group) => group.querySelector("legend")?.textContent)).toEqual([
      "Ada's chats",
      "The chat of Greenhouse",
      "Its own chat",
    ]);
    // It is always told of itself, but for who is there.
    expect(boxes(2).map(({ checked, disabled }) => [checked, disabled])).toEqual([
      [true, true],
      [true, true],
      [false, false],
    ]);
    await clickSettled(boxes(1)[1] as HTMLElement);
    expect(boxes(1).map(({ checked }) => checked)).toEqual([true, true, false, false]);
    expect(groups[1]?.textContent).toContain("Has it say, show and do things without asking you first");
    expect(view.textContent).toContain("Saved for Greenhouse.");
    // Nothing is read of what one is not told is there.
    await clickSettled(boxes(0)[0] as HTMLElement);
    expect(boxes(0).map(({ checked }) => checked)).toEqual([false, false, false, false]);
    expect(asked).toEqual([
      { action: "permit", id: "hall", who: "device:greenhouse", can: ["see", "read"] },
      { action: "permit", id: "hall", who: "person:operator", can: [] },
    ]);
  });

  it("says whom a device's own chat may write to: another device, and a chat with a name", async () => {
    const { view, reaches, press } = await hardware({ named: [{ taskId: "t-home", handle: "home" }] });
    await press("Manage Hall");
    const groups = [...view.querySelectorAll('section[aria-label="What the chat of Hall may write to"] fieldset')];
    expect(groups.map((group) => group.querySelector("legend")?.textContent)).toEqual(["home", "greenhouse (a device)"]);
    await clickSettled(groups[1]?.querySelectorAll("input")[1] as HTMLElement);
    expect(reaches).toEqual([{ workspaceId: "default", from: "hall", to: "greenhouse", can: ["ask"] }]);
    const alone = await hardware({ devices: [HALL] });
    await alone.press("Manage Hall");
    expect(alone.view.textContent).toContain("There is no other device yet, and none of your chats has a short name.");
  });

  it("sets how loud a device is, shows what is in force beside what was wanted, and leaves alone what is changed at it", async () => {
    const plain = { board: null, restarts: false, pinned: false, waits: false, held: false } as const;
    const lets = { level: "preference", leastLevel: "preference" } as const;
    const { view, asked, press } = await hardware({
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
    await press("Manage Hall");
    const section = view.querySelector<HTMLElement>('section[aria-label="How Hall is set"]');
    const groups = [...(section?.querySelectorAll("fieldset") ?? [])];
    expect(section?.textContent).toContain("It is not connected: this is what it said last.");
    expect(groups.map((group) => group.querySelector("legend")?.textContent)).toEqual(["Volume", "Glow, on ear", "greets", "camera_on"]);
    expect(groups.map((group) => group.querySelector("p")?.textContent)).toEqual([
      "In force: 80%. That is the nearest it allows. You wanted 95%.",
      "The device has not said yet what is in force.",
      "The device has not said yet what is in force. Off is wanted, once the device takes it.",
      "The device has not said yet what is in force. It is changed at the device alone, for privacy.",
    ]);
    const choice = (group: number, label: string) =>
      document.getElementById(
        [...(groups[group]?.querySelectorAll("label") ?? [])].find((one) => one.textContent === label)?.htmlFor ?? "",
      );
    await fill(groups[0]?.querySelector("input"), "40");
    await press("Set Volume");
    // Whoever is at it with the keyboard stays there.
    expect(groups[0]?.isConnected).toBe(true);
    expect(groups[0]?.disabled).toBe(false);
    await clickSettled(groups[0]?.querySelector('input[type="checkbox"]') as HTMLElement);
    await pick(choice(1, "Set to"), "cold");
    await pick(choice(2, "Set to"), "true");
    await pick(choice(0, "Who may change it"), "behaviour");
    expect(choice(3, "Set to")).toBeNull();
    expect(groups[3]?.querySelector('input[type="checkbox"]')).toBeNull();
    const set = { action: "set", id: "hall" };
    expect(asked).toEqual([
      { ...set, setting: "volume", value: 40 },
      { ...set, setting: "volume", pinned: true },
      { ...set, setting: "colour", board: "ear", value: "cold" },
      { ...set, setting: "greets", value: true },
      { ...set, setting: "volume", level: "behaviour" },
    ]);
  });

  it("offers how often in minutes and hours, and not in seconds", async () => {
    const often = {
      ...({
        board: null,
        restarts: false,
        pinned: false,
        waits: false,
        held: false,
        level: "preference",
        leastLevel: "preference",
      } as const),
      ...({ id: "rhythm", title: "Measure every", type: "integer", min: 60, max: 3_600, unit: "s", default: 600 } as const),
      said: { value: 600, status: "applied" as const, at: AT },
    };
    const { view, asked, press } = await hardware({ settings: { connected: true, settings: [often] } });
    await press("Manage Hall");
    const section = view.querySelector<HTMLElement>('section[aria-label="How Hall is set"]');
    expect(section?.textContent).toContain("In force: 10 minutes.");
    const [choice] = section?.querySelectorAll('[role="combobox"]') ?? [];
    await open(choice);
    expect(offeredWords()).toEqual([
      ...["1 minute", "2 minutes", "5 minutes", "10 minutes", "15 minutes", "20 minutes", "30 minutes", "1 hour", "Another…"],
    ]);
    const another = offered().at(-1)?.[0] ?? "";
    await close();
    await pick(choice, "1800");
    await pick(choice, another);
    await fill(section?.querySelector("input[inputmode]"), "420");
    await press("Set Measure every");
    const set = { action: "set", id: "hall", setting: "rhythm" };
    expect(asked).toEqual([
      { ...set, value: 1_800 },
      { ...set, value: 420 },
    ]);
  });

  describe("what a device measures", () => {
    const POOL: Omit<HardwareHome, "device"> = {
      readings: [
        { board: null, id: "surface", quantity: "temperatureC", unit: "Cel", is: "temperature", measureMs: 5_000, correctedBy: "trim" },
        { board: null, id: "cloudy", quantity: "turbidity", unit: "[NTU]" },
      ],
      rooms: ["Garden", "Bath"],
      history: { kinds: ["humidity"], keep: "year" },
      comfortable: { temperature: [20, 28] },
      otherwise: [],
      screens: [{ id: "panel", name: "Panel", shows: ["alarms"], asked: ["temperature", "noise"] }],
      reads: true,
    };
    /** The choice that is called so. */
    const combo = (section: HTMLElement, words: string): HTMLElement => {
      const label = [...section.querySelectorAll("label")].find((one) => one.textContent?.startsWith(words) === true);
      return document.getElementById(label?.htmlFor ?? "") as HTMLElement;
    };
    const measures = async (over: Partial<typeof POOL> = {}, refuse = {}) => {
      const page = await hardware({ home: { ...POOL, ...over }, refuse });
      await page.press("Manage Hall");
      const section = page.view.querySelector<HTMLElement>('section[aria-label="What Hall measures"]') as HTMLElement;
      const labelled = (words: string): HTMLInputElement => {
        const label = [...section.querySelectorAll("label")].find((one) => one.textContent?.startsWith(words) === true);
        return (label?.querySelector("input") ?? document.getElementById(label?.htmlFor ?? "")) as HTMLInputElement;
      };
      return { ...page, section, labelled };
    };

    it("has a screen that shows of the home what somebody lets it, each kind by itself, though it measures nothing", async () => {
      const has = [
        { kind: "temperature" },
        { kind: "doors" },
        { kind: "presence" },
        { kind: "of:turbidity", title: "Cloudiness" },
      ] as const;
      const screens: HardwareHome["screens"] = [{ id: "hall", name: "Hall", shows: ["temperature"], asked: ["of:turbidity", "co2"] }];
      const { view, asked, press } = await hardware({ home: { ...POOL, readings: [], has, screens } });
      await press("Manage Hall");
      expect(view.querySelector('section[aria-label="What Hall measures"]')).toBeNull();
      const section = view.querySelector<HTMLElement>('section[aria-label="What the screen of Hall shows"]') as HTMLElement;
      expect(section.textContent).toContain("shows it for 5 minutes after that");
      const says = (label: string) => combo(section, label).textContent;
      // What it was let show and the home has no more can still be ended.
      const labels = ["Temperature", "CO₂", "Doors and windows", "Whether somebody is in", "Cloudiness"];
      expect([...section.querySelectorAll("label")].map((one) => one.textContent)).toEqual(labels);
      expect(labels.map(says)).toEqual(["Always", "When somebody asks", "Never", "Never", "When somebody asks"]);
      await pick(combo(section, "Doors and windows"), "asked");
      await pick(combo(section, "Cloudiness"), "always");
      await pick(combo(section, "Temperature"), "never");
      const asks = { action: "screen", id: "hall", screen: "hall" };
      expect(asked).toEqual([
        { ...asks, kinds: ["doors"], on: true, asked: true },
        { ...asks, kinds: ["of:turbidity"], on: true },
        { ...asks, kinds: ["temperature"], on: false, asked: false },
      ]);
      expect(section.textContent).toContain("Hall is saved.");
    });

    it("says where the home has nothing yet for a screen to show", async () => {
      const screens = [{ id: "hall", name: "Hall", shows: [], asked: [] }];
      const { view, press } = await hardware({ home: { ...POOL, readings: [], has: [], screens } });
      await press("Manage Hall");
      expect(view.textContent).toContain("Your home has no sensors yet.");
    });

    it("is of a room there is, or a new one, or of none", async () => {
      const { section, asked, press, labelled } = await measures();
      const [room] = section.querySelectorAll('[role="combobox"]');
      await open(room);
      expect(offeredWords()).toEqual(["No room", "Garden", "Bath", "A new room…"]);
      await close();
      await pick(room, "Bath");
      await open(room);
      const another = offered().at(-1)?.[0] ?? "";
      await close();
      await pick(room, another);
      await fill(labelled("Name of the room"), "Terrace");
      await press("Add the room");
      expect(asked).toEqual([
        { action: "room", id: "hall", room: "Bath" },
        { action: "room", id: "hall", room: "Terrace" },
      ]);
    });

    it("has each field in a block of its own, so that no two run together on a line", async () => {
      const { section } = await measures();
      const fields = [...section.querySelectorAll<HTMLLabelElement>("label[for]")];
      expect(fields.length).toBeGreaterThan(2);
      for (const label of fields) {
        const block = label.closest(".field-block");
        expect(block, label.textContent ?? "").not.toBeNull();
        expect(block?.contains(document.getElementById(label.htmlFor))).toBe(true);
        expect(block?.querySelectorAll("label[for]")).toHaveLength(1);
      }
    });

    it("is remembered, shown and called comfortable as somebody says, and what others have stays", async () => {
      const { section, asked, press, labelled } = await measures();
      await clickSettled(labelled("Temperature"));
      // It shows the temperature once somebody asks, and is let show it always.
      const panel = combo(section, "Panel");
      expect(panel.textContent).toBe("When somebody asks");
      await pick(panel, "always");
      await fill(labelled("Temperature from"), "21,5");
      await press("Set Temperature");
      await press("Temperature: Back to the usual");
      expect(asked).toEqual([
        { action: "remember", id: "hall", on: ["temperature"] },
        { action: "screen", id: "hall", screen: "panel", on: true },
        { action: "comfortable", id: "hall", temperature: [21.5, 28] },
        { action: "comfortable", id: "hall", temperature: null },
      ]);
    });

    it("is put right by what a better instrument shows, and says by how much", async () => {
      const { section, asked, press, labelled } = await measures();
      expect(section.textContent).toContain("Readings from before stay as they were.");
      const other = labelled("What the other one shows (Temperature, °C)");
      await act(async () => other.focus());
      expect(section.textContent).toContain("Temperature: this device shows 21.34\u00a0°C now.");
      await fill(other, "18,6");
      expect(section.textContent).toContain("Once corrected, it will show about 2.74\u00a0°C less.");
      await fill(other, "22");
      expect(section.textContent).toContain("Once corrected, it will show about 0.66\u00a0°C more.");
      await fill(other, "18,6");
      await press("Correct Temperature");
      expect(section.textContent).toContain("Temperature showed 21.34\u00a0°C. From now on it is corrected by -2.7\u00a0°C.");
      expect(section.textContent).not.toContain("this device shows");
      await act(async () => other.blur());
      await act(async () => other.focus());
      expect(section.textContent).toContain("this device shows");
      await press("Temperature: back to uncorrected");
      expect(section.textContent).not.toContain("this device shows");
      expect(section.textContent).toContain("Temperature is no longer corrected.");
      expect(asked).toEqual([
        { action: "measure", id: "hall", reading: "surface" },
        { action: "correct", id: "hall", reading: "surface", shows: 18.6 },
        { action: "measure", id: "hall", reading: "surface" },
        { action: "correct", id: "hall", reading: "surface", shows: null },
      ]);
    });

    it("asks before it deletes what is remembered, of every room", async () => {
      const remembered = { history: { kinds: ["temperature"], keep: "year" } } as const;
      const readings = POOL.readings.map((one) => (one.is === undefined ? one : { ...one, room: "Garden" }));
      const { section, asked, press, labelled } = await measures({ ...remembered, readings });
      const [room, keep] = section.querySelectorAll('[role="combobox"]');
      await clickSettled(labelled("Temperature"));
      expect(document.body.textContent).toContain("Everything remembered of Temperature is deleted, for every room of the home.");
      expect(asked).toEqual([]);
      await press("Delete it");
      await pick(keep, "month");
      expect(document.body.textContent).toContain("Everything older than 30 days is deleted");
      await press("Delete it");
      await pick(room, "");
      expect(document.body.textContent).toContain("Take it out of its room?");
      await press("Delete it");
      expect(asked).toEqual([
        { action: "remember", id: "hall", off: ["temperature"] },
        { action: "remember", id: "hall", keep: "month" },
        { action: "room", id: "hall", room: null },
      ]);
    });

    it("has a room for each of two readings of one kind, and says what a screen shows only some of", async () => {
      const [surface] = POOL.readings;
      const { section, asked } = await measures({
        readings: [
          { ...(surface as DeviceReading), room: "Garden" },
          { ...(surface as DeviceReading), id: "bottom" },
          { board: null, id: "over_it", quantity: "humidityPct", unit: "%", is: "humidity", room: "Garden" },
        ],
        screens: [{ id: "panel", name: "Panel", shows: ["temperature"], asked: [] }],
      });
      expect([...section.querySelectorAll("label")].map((one) => one.textContent)).toEqual(
        expect.arrayContaining([
          "Room of Temperature (surface)",
          "Room of Temperature (bottom)",
          "Room of Humidity",
          "Panel (now Temperature: Always; Humidity: Never)",
        ]),
      );
      await pick(section.querySelectorAll('[role="combobox"]')[1], "Bath");
      // Neither of the three is so of both: then none is said to be, and never can be picked.
      expect(combo(section, "Panel").textContent).toBe("As it is now");
      await pick(combo(section, "Panel"), "never");
      expect(asked).toEqual([
        { action: "room", id: "hall", reading: "bottom", room: "Bath" },
        { action: "screen", id: "hall", screen: "panel", on: false, asked: false },
      ]);
    });

    it("is called as its maker calls it where Tavi has no word, and can be all that a device measures", async () => {
      const { section, asked, labelled } = await measures({
        readings: [
          { board: null, id: "cloudy", quantity: "turbidity", unit: "[NTU]", title: "Cloudiness", is: "of:turbidity", room: "Garden" },
          { board: null, id: "roots", quantity: "rootThirst", unit: "mT", is: "of:rootThirst", room: "Garden", correctedBy: "trim" },
        ],
        history: { kinds: ["of:turbidity"], keep: "month" },
        screens: [{ id: "panel", name: "Panel", shows: ["of:rootThirst"], asked: [] }],
      });
      expect(section.textContent).toContain("Panel (now Root thirst: Always; Cloudiness: Never)");
      expect(section.textContent).toContain("What the other one shows (Root thirst, mT)");
      expect(section.textContent).not.toContain("Comfortable");
      expect(labelled("Cloudiness").checked).toBe(true);
      await clickSettled(labelled("Root thirst"));
      expect(asked).toEqual([{ action: "remember", id: "hall", on: ["of:rootThirst"] }]);
    });

    it("is told from another that its maker calls the same", async () => {
      const { section } = await measures({
        readings: [
          {
            board: null,
            id: "left",
            quantity: "potMoisture",
            unit: "%",
            title: "Moisture",
            is: "of:potMoisture",
            room: "Garden",
            correctedBy: "trim",
          },
          {
            board: null,
            id: "right",
            quantity: "soilHumidity",
            unit: "%",
            title: "Moisture",
            is: "of:soilHumidity",
            room: "Shed",
            correctedBy: "trim",
          },
        ],
        history: { kinds: [], keep: "month" },
      });
      for (const name of ["Moisture (left)", "Moisture (right)", "Moisture (potMoisture)", "Moisture (soilHumidity)"])
        expect(section.textContent).toContain(name);
    });

    it("is comfortable otherwise in one room, and in one that is outside nothing is", async () => {
      const readings = POOL.readings.map((one) => (one.is === undefined ? one : { ...one, room: "Garden" }));
      const { section, asked, press, labelled } = await measures({
        readings,
        otherwise: [{ room: "Garden", comfortable: { temperature: [10, 30] } }],
      });
      expect(labelled("Temperature from").value).toBe("20");
      await pick(combo(section, "For"), "Garden");
      expect(labelled("Temperature from").value).toBe("10");
      await fill(labelled("Temperature from"), "12");
      await press("Set Temperature");
      await press("Temperature: As in every room");
      await clickSettled(labelled("Garden is outside"));
      const garden = { action: "comfortable", id: "hall", room: "Garden" };
      expect(asked).toEqual([
        { ...garden, temperature: [12, 30] },
        { ...garden, temperature: null },
        { ...garden, outside: true },
      ]);
      const other = await measures({ readings, otherwise: [{ room: "Garden", outside: true }] });
      expect(other.labelled("Garden is outside").checked).toBe(true);
      // What is said here is of every other room, and it says so.
      expect(other.section.textContent).toContain("Every room");
      expect(other.labelled("Temperature from").value).toBe("20");
    });

    it("shows which of its readings is in no room, where the others have one", async () => {
      const readings = POOL.readings.flatMap((one) =>
        one.is === undefined
          ? []
          : [
              { ...one, room: "Garden" },
              { ...one, id: "moss", quantity: "moss", title: "Moss", is: "of:moss" as const },
            ],
      );
      const { labelled } = await measures({ readings });
      const roomOf = (reading: string) => document.getElementById(labelled(reading).id)?.textContent;
      expect(roomOf("Room of Temperature")).toBe("Garden");
      expect(roomOf("Room of Moss")).toBe("No room");
    });

    it("names what is left out of the room that all of it was given, and what is in a unit that Tavi keeps otherwise", async () => {
      const moss = { board: null, id: "moss", quantity: "moss", title: "Moss", unit: "%", is: "of:moss" as const };
      const steam = { board: null, id: "steam", quantity: "temperatureC", title: "Steam", unit: "[degF]" };
      const { section } = await measures({ readings: [moss, steam] });
      expect(section.textContent).toContain("Tavi keeps them in another unit: Temperature (°F).");
      expect(section.textContent).not.toContain("Not in that room");
      await pick(section.querySelectorAll('[role="combobox"]')[0], "Bath");
      expect(section.textContent).toContain("Not in that room: Moss. Another sensor measures the same there");
      const all = await measures({ readings: [{ ...moss, room: "BATH" }] });
      await pick(all.section.querySelectorAll('[role="combobox"]')[0], "Bath");
      expect(all.section.textContent).toContain("Hall is saved.");
      expect(all.section.textContent).not.toContain("Not in that room");
    });

    it("says that a screen has no room for all that only its maker has a word for", async () => {
      const own = (count: number): HardwareHome["readings"] =>
        ["Ash", "Dust", "Gas", "Moss", "Salt"].slice(0, count).map((title) => ({
          board: null,
          id: title.toLowerCase(),
          quantity: title.toLowerCase(),
          unit: "%",
          title,
          is: `of:${title.toLowerCase()}` as const,
        }));
      expect((await measures({ readings: own(4) })).section.textContent).not.toContain("at most");
      expect((await measures({ readings: own(5) })).section.textContent).toContain(
        "A screen shows at most 4 of these: Ash, Dust, Gas, Moss, Salt.",
      );
    });

    it("keeps what was typed where it was refused, and takes none that is not comfortable to anybody", async () => {
      const error = { code: "UNAVAILABLE", message: "Not now." };
      const { section, asked, press, labelled } = await measures({}, { comfortable: error, room: error });
      await fill(labelled("Temperature from"), "21,3");
      expect(section.querySelector<HTMLButtonElement>('button[aria-label="Set Temperature"]')?.disabled).toBe(true);
      expect(section.textContent).toContain("From 5 to 35 °C, by 0.5");
      await fill(labelled("Temperature from"), "21,5");
      await press("Set Temperature");
      expect(labelled("Temperature from").value).toBe("21,5");
      const [room] = section.querySelectorAll('[role="combobox"]');
      await open(room);
      const another = offered().at(-1)?.[0] ?? "";
      await close();
      await pick(room, another);
      await fill(labelled("Name of the room"), "Terrace");
      await press("Add the room");
      expect(labelled("Name of the room").value).toBe("Terrace");
      expect(asked).toHaveLength(2);
    });

    it("says why nothing came of it, and that the home's sensors are not read", async () => {
      const refusal = { correct: { code: "UNAVAILABLE", message: "hall is not connected now." } };
      const { section, press, labelled } = await measures({ reads: false }, refusal);
      expect(section.textContent).toContain("Your home's sensors are not read here yet");
      await fill(labelled("What the other one shows"), "18.6");
      await press("Correct Temperature");
      expect(section.textContent).toContain("hall is not connected now.");
      expect(labelled("What the other one shows").value).toBe("18.6");
    });
  });

  describe("what a device watches", () => {
    const said = { since: "2026-12-28T08:00:00.000Z", heard: "2026-12-28T09:30:00.000Z", on: false, lost: false };
    const SINK: DeviceWatch = { board: null, id: "sink", is: "water", said };
    const watching = async (watches: DeviceWatch[], refuse = {}) => {
      const page = await hardware({ watches, refuse });
      await page.press("Manage Hall");
      const section = page.view.querySelector<HTMLElement>('section[aria-label="What Hall watches"]') as HTMLElement;
      const field = (words: string): HTMLElement => {
        const label = [...section.querySelectorAll("label")].find((one) => one.textContent?.startsWith(words) === true);
        return document.getElementById(label?.htmlFor ?? "") as HTMLElement;
      };
      return { ...page, section, field };
    };

    it("is said as each sensor said last, and never as well of one that is not heard", async () => {
      const lost = { ...said, lost: true };
      const { section } = await watching([
        SINK,
        { board: null, id: "tub", is: "water", said: lost },
        { board: null, id: "boiler", is: "co", name: "Boiler", said: { ...lost, on: true } },
        { board: null, id: "way", is: "door", said: { ...lost, on: true } },
        { board: null, id: "pane", is: "window" },
        { board: null, id: "radar", is: "presence" },
      ]);
      const says = [...section.querySelectorAll("fieldset")].map((one) => [
        one.querySelector("legend")?.textContent,
        one.querySelector("p")?.textContent,
      ]);
      expect(says).toEqual([
        ["Leak sensor (sink)", "No leak."],
        ["Leak sensor (tub)", expect.stringMatching(/^Not heard since .+ How it is now is not known\.$/u)],
        ["Boiler", expect.stringMatching(/^Carbon monoxide, since .+ Not heard since .+: it counts as an alarm until/u)],
        ["Door", expect.stringMatching(/^Not heard since /u)],
        ["Window", "Not heard yet. How it is now is not known."],
        ["Presence sensor", "It senses whether somebody is there, which is not shown here."],
      ]);
      expect(section.textContent).toContain("This is no certified alarm.");
    });

    it("is not known while Tavi is not reached, and an alarm that sounded stays one", async () => {
      vi.useFakeTimers({ toFake: ["setInterval"] });
      try {
        const refuse: Record<string, { code: string; message: string }> = {};
        const sounds = { ...said, on: true };
        const { section } = await watching([SINK, { board: null, id: "boiler", is: "co", said: sounds }], refuse);
        const says = () => [...section.querySelectorAll("fieldset")].map((one) => one.querySelector("p")?.textContent);
        expect(says()).toEqual(["No leak.", expect.stringMatching(/^Carbon monoxide, since [^N]+$/u)]);
        refuse["watches"] = { code: "UNAVAILABLE", message: "Tavi is not there" };
        await act(async () => await vi.advanceTimersByTimeAsync(LIVE_POLL_MS));
        await settle();
        expect(says()).toEqual([expect.stringMatching(/^Not heard since /u), expect.stringMatching(/^Carbon .+ it counts as an alarm/u)]);
        delete refuse["watches"];
        await act(async () => await vi.advanceTimersByTimeAsync(LIVE_POLL_MS));
        await settle();
        expect(says()[0]).toBe("No leak.");
      } finally {
        vi.useRealTimers();
      }
    });

    it("is not known either once Tavi hangs, and is looked at at once when the page is shown again", async () => {
      vi.useFakeTimers({ toFake: ["setInterval", "Date"] });
      try {
        const refuse: Record<string, { code: string; message: string }> = {};
        const { section } = await watching([SINK], refuse);
        const says = () => section.querySelector("fieldset p")?.textContent;
        const shown = async (): Promise<void> => {
          await act(async () => document.dispatchEvent(new Event("visibilitychange")));
          await settle();
        };
        expect(says()).toBe("No leak.");
        // The computer slept, and no beat came meanwhile.
        vi.setSystemTime(Date.now() + 3_600_000);
        await shown();
        expect(says()).toBe("No leak.");
        refuse["watches"] = { code: "HANGS", message: "" };
        await act(async () => await vi.advanceTimersByTimeAsync(3 * LIVE_POLL_MS));
        await settle();
        expect(says()).toMatch(/^Not heard since /u);
      } finally {
        vi.useRealTimers();
      }
    });

    it("is not left standing as the page is shown again and Tavi says nothing", async () => {
      vi.useFakeTimers({ toFake: ["setInterval", "Date"] });
      try {
        const refuse: Record<string, { code: string; message: string }> = {};
        const { section } = await watching([SINK], refuse);
        refuse["watches"] = { code: "HANGS", message: "" };
        vi.setSystemTime(Date.now() + 3_600_000);
        await act(async () => document.dispatchEvent(new Event("visibilitychange")));
        expect(section.querySelector("fieldset p")?.textContent).toMatch(/^Not heard since /u);
      } finally {
        vi.useRealTimers();
      }
    });

    it("is no part of the page of a device that watches nothing, also where Tavi is not reached", async () => {
      vi.useFakeTimers({ toFake: ["setInterval"] });
      try {
        const refuse: Record<string, { code: string; message: string }> = {};
        const { view, press } = await hardware({ refuse });
        await press("Manage Hall");
        refuse["watches"] = { code: "UNAVAILABLE", message: "Tavi is not there" };
        await act(async () => await vi.advanceTimersByTimeAsync(LIVE_POLL_MS));
        await settle();
        expect(view.textContent).not.toContain("What it watches");
      } finally {
        vi.useRealTimers();
      }
    });

    it("has a room and a name, and a door may be a window", async () => {
      const { section, asked, field, press } = await watching([
        { ...SINK, board: "near" },
        { board: null, id: "way", is: "door", room: "Kitchen" },
      ]);
      expect(section.textContent).not.toContain("certified");
      await pick(field("Room of Leak sensor"), "Kitchen");
      const name = section.querySelector<HTMLInputElement>('input[maxlength="32"]') as HTMLInputElement;
      await fill(name, "Under the sink");
      await press("Save the name of Leak sensor");
      await pick(field("It is a"), "window");
      expect(asked).toEqual([
        { action: "place", id: "hall", sensor: "sink", board: "near", room: "Kitchen" },
        { action: "place", id: "hall", sensor: "sink", board: "near", name: "Under the sink" },
        { action: "place", id: "hall", sensor: "way", is: "window" },
      ]);
      expect(section.textContent).toContain("Hall is saved.");
    });

    it("keeps a name that was refused, and says why", async () => {
      const { section, press } = await watching([SINK], { place: { code: "CONFLICT", message: "The home is full" } });
      const name = section.querySelector<HTMLInputElement>('input[maxlength="32"]') as HTMLInputElement;
      await fill(name, "Under the sink");
      await press("Save the name of Leak sensor");
      expect(section.textContent).toContain("The home is full");
      expect(name.value).toBe("Under the sink");
    });
  });

  it("asks once more before it takes out a device whose alarm sounds, and says which", async () => {
    const sounds = { code: "CONFLICT", message: "An alarm of hall is sounding", details: { sounding: "Under the sink, Kitchen" } };
    const { asked, press, dialog, inDialog } = await hardware({ refuse: { remove: sounds } });
    await press("Manage Hall");
    await press("Remove Hall");
    await inDialog("Remove Hall");
    expect(dialog().textContent).toContain("An alarm of it is sounding now: Under the sink, Kitchen.");
    await inDialog("Take it out all the same");
    expect(asked).toEqual([
      { action: "remove", id: "hall" },
      { action: "remove", id: "hall", sounding: true },
    ]);
  });

  it("has a button stop another device, and somebody who arrives be told something there", async () => {
    const hall = { id: "hall", name: "Hall", does: ["say", "wave"], readings: ["temperature"], senses: true, answers: true };
    const { view, asked, press } = await hardware({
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
    await press("Look at it: Greenhouse");
    const section = view.querySelector<HTMLElement>('section[aria-label="What Greenhouse sets off by itself"]');
    expect([...(section?.querySelectorAll("li") ?? [])].slice(1).map((row) => row.textContent)).toEqual([
      "When it is tapped: have Arm do pose (name: wave, steps: up,down)Remove",
      "When it is tapped: tell a chat of the main admin’sRemove",
      "When somebody arrives: have a device that speaks say somethingFill in below",
    ]);
    expect(section?.querySelector("li")?.textContent).toBe(
      "When it falls: tell garden “It fell”It cannot act as things are approved nowThe last time it could not be doneRemove",
    );
    const choice = (label: string) =>
      document.getElementById([...(section?.querySelectorAll("label") ?? [])].find((one) => one.textContent === label)?.htmlFor ?? "");
    const add = async () => await clickSettled(button(section as HTMLElement, "Add this rule"));

    await pick(choice("When"), "0");
    await pick(choice("Then"), "stop:hall-2");
    // A stop always goes out: it has no condition.
    expect(section?.textContent).not.toContain("Only while");
    await add();
    await press("Fill in below: When somebody arrives: have a device that speaks say something");
    expect(["When", "Then"].map((label) => selected(choice(label)))).toEqual(["1", "call:hall:say"]);
    await add();
    await fill(section?.querySelector('input[name="words"]'), "Hello");
    await pick(choice("Only while"), "hall:below:temperature");
    await fill(section?.querySelector('input[name="figure"]'), "18,5");
    await add();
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

  it("asks whether a device's own chat may use what the device does itself, where it does something", async () => {
    const own = { holder: { kind: "device", id: "greenhouse" }, name: "Greenhouse", can: ["see", "read"] } as const;
    const { view, asked, press } = await hardware({ permits: [own] });
    await press("Look at it: Greenhouse");
    const boxes = () => [...view.querySelectorAll<HTMLInputElement>('section[aria-label="Whose chats are told of Greenhouse"] input')];
    expect(boxes().map(({ checked, disabled }) => [checked, disabled])).toEqual([
      [true, true],
      [true, true],
      [false, false],
      [false, false],
    ]);
    const does = boxes().findIndex((box) => box.closest("label")?.textContent?.includes("say, show and do") === true);
    await clickSettled(boxes()[does] as HTMLElement);
    expect(asked).toEqual([{ action: "permit", id: "greenhouse", who: "device:greenhouse", can: ["see", "read", "operate"] }]);
  });

  it("asks whether others may look through a device's camera, only where it has one", async () => {
    const other = { holder: { kind: "person", id: "operator" }, name: "Ana", can: ["see", "read"] } as const;
    const own = { holder: { kind: "device", id: "greenhouse" }, name: "Greenhouse", can: ["see", "read"] } as const;
    const looks = async (capabilities: readonly string[]) => {
      const seeing = { ...listed, declares: { ...listed.declares, capabilities } } as typeof listed;
      const { view, asked, press } = await hardware({ devices: [{ ...GREENHOUSE, manifests: [seeing] }], permits: [other, own] });
      await press("Look at it: Greenhouse");
      const groups = [...view.querySelectorAll('section[aria-label="Whose chats are told of Greenhouse"] fieldset')];
      const label = (group: Element | undefined) =>
        [...(group?.querySelectorAll("label") ?? [])].find((one) => one.textContent?.includes("Looks through its camera"));
      return { asked, others: label(groups[0]), itself: label(groups[1]) };
    };
    expect((await looks(["speaks"])).others).toBeUndefined();
    const { asked, others, itself } = await looks(["speaks", "sees"]);
    expect(itself).toBeUndefined();
    await clickSettled(others?.querySelector("input") as HTMLElement);
    expect(asked).toEqual([{ action: "permit", id: "greenhouse", who: "person:operator", can: ["see", "read", "look"] }]);
  });

  it("takes the name of a voice for a device that speaks for itself", async () => {
    const { view, asked, press } = await hardware({ devices: [HALL], voices: [{ name: "maria", lang: "bg" }] });
    await press("Manage Hall");
    const voice = view.querySelector('input[name="voice"]') as HTMLInputElement;
    await fill(voice, "piper-ivan");
    await press("Save how it speaks");
    expect(asked).toEqual([{ action: "speech", id: "hall", voice: "piper-ivan" }]);
  });

  it("adds a device by its name alone, and gives a code for a board in another's place", async () => {
    const { asked, press, dialog, inDialog } = await hardware();
    await press("Add a device");
    await fill(dialog().querySelector("input") as HTMLInputElement, "Attic");
    await inDialog("Add it");
    await press("Look at it: Greenhouse");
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
    const { asked, press, dialog, inDialog } = await hardware({ refuse: { remove: needed } });
    await press("Manage Hall");
    await press("Remove Hall");
    expect(asked).toEqual([]);
    await inDialog("Remove Hall");
    await fill(dialog().querySelector('input[type="password"]') as HTMLInputElement, "correct horse");
    await clickSettled(dialog().querySelector('button[type="submit"]') as HTMLElement);
    expect(asked).toEqual([
      { action: "remove", id: "hall" },
      { action: "remove", id: "hall", password: "correct horse" },
    ]);
  });

  it("says how to open the door while it is off", async () => {
    const { view } = await hardware({ devices: [], door: "off" });
    expect(view.textContent).toContain("Turn it on at the computer Tavi runs on, with tavi door on");
    expect(view.textContent).toContain("No device yet");
  });

  it("keeps what was typed when only half of a save was taken, and says so", async () => {
    const { view, press, state } = await hardware({ refuse: { area: { code: "INVALID_INPUT", message: "no such place" } } });
    const field = (name: string) => view.querySelector(`input[name="${name}"]`) as HTMLInputElement;
    await press("Look at it: Greenhouse");
    await fill(field("name"), "Glasshouse");
    await fill(field("area"), "Roof");
    state.devices = [HALL, { ...GREENHOUSE, name: "Glasshouse" }];
    await press("Save");
    expect(field("name").value).toBe("Glasshouse");
    expect(field("area").value).toBe("Roof");
    expect(view.querySelector('[role="alert"]')?.textContent).toContain("no such place");
  });

  it("goes on showing what a device is set to, and what its rules did, while somebody looks", async () => {
    vi.useFakeTimers({ toFake: ["setInterval"] });
    try {
      const { press, state } = await hardware();
      await press("Look at it: Greenhouse");
      expect(state.reads).toEqual({ rules: 1, settings: 1 });
      await act(async () => await vi.advanceTimersByTimeAsync(LIVE_POLL_MS));
      await settle();
      expect(state.reads).toEqual({ rules: 2, settings: 2 });
    } finally {
      vi.useRealTimers();
    }
  });

  it("says that a board joined, and only one that came after the code was made", async () => {
    vi.useFakeTimers({ toFake: ["setInterval"] });
    try {
      const eye = { ...ear, part: "eye" };
      const { press, dialog, state } = await hardware({
        devices: [{ ...GREENHOUSE, parts: [] }],
        answered: GREENHOUSE,
      });
      await press("Look at it: Greenhouse");
      state.devices = [GREENHOUSE];
      await press("Let a board in");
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
      const { asked, press, dialog, inDialog } = await hardware();
      await press("Manage Hall");
      await press("Let a board in");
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
    const { view, asked, press, inDialog } = await hardware();
    await press("Look at it: Greenhouse");
    await press("Take out ear");
    expect(asked).toEqual([]);
    await inDialog("Take it out");
    expect(asked).toEqual([{ action: "forget", id: "greenhouse", board: "ear" }]);
    expect(view.textContent).toContain("ear is taken out.");
  });

  it("asks once more before it takes out a board whose alarm sounds", async () => {
    const sounds = { code: "CONFLICT", message: "An alarm is sounding", details: { sounding: "ear/sink" } };
    const { asked, press, dialog, inDialog } = await hardware({ refuse: { forget: sounds } });
    await press("Look at it: Greenhouse");
    await press("Take out ear");
    await inDialog("Take it out");
    expect(dialog().textContent).toContain("An alarm of it is sounding now: ear/sink.");
    await inDialog("Take it out all the same");
    const forget = { action: "forget", id: "greenhouse", board: "ear" };
    expect(asked).toEqual([forget, { ...forget, sounding: true }]);
  });

  it("asks once more before it gives a code for a board in the place of one whose alarm sounds", async () => {
    const sounds = { code: "CONFLICT", message: "An alarm is sounding", details: { sounding: "ear/sink" } };
    const { asked, press, dialog, inDialog } = await hardware({ refuse: { pair: sounds } });
    await press("Look at it: Greenhouse");
    await press("Replace ear with a new board");
    expect(dialog().textContent).toContain("An alarm of it is sounding now: ear/sink.");
    await inDialog("Replace it all the same");
    expect(dialog().textContent).toContain("123456");
    const pair = { action: "pair", id: "greenhouse", replaces: "ear" };
    expect(asked).toEqual([pair, { ...pair, sounding: true }]);
  });

  it("offers no approval of what it cannot read, and names the devices that have the same", async () => {
    const { declares: _declares, ...unread } = pending;
    const one = await hardware({ review: { ...unread, texts: [] } });
    await one.press("Look at it: Greenhouse");
    expect(one.view.querySelector(".hardware-review")?.textContent).toContain("cannot read what it says it is");
    expect(button(one.view, "Approve")).toBeUndefined();
    const two = await hardware({ review: { ...pending, alsoOn: ["hall"] } });
    await two.press("Look at it: Greenhouse");
    expect(two.view.querySelector(".hardware-review")?.textContent).toContain("Approved forHall");
    const three = await hardware({ review: { ...pending, declares: { ...declares, confirms: ["b1"] } } });
    await three.press("Look at it: Greenhouse");
    expect(three.view.querySelector(".hardware-review")?.textContent).toContain("May say yes to a cardb1, while the board is on a cable");
  });

  it("says that nothing listens while the door is on and unheard", async () => {
    const { view } = await hardware({ door: "unheard" });
    expect(view.textContent).toContain("Run tavi door serve at the computer Tavi runs on");
  });

  it("shows what its boards measure, how each is, and what its buttons ask", async () => {
    const eye = { ...ear, part: "eye" };
    const { view, press, dialog } = await hardware({
      devices: [
        {
          ...GREENHOUSE,
          parts: [
            ear,
            eye,
            { ...eye, part: "uno", cable: { port: "/dev/ttyACM0", baud: 115_200 } },
            { ...eye, part: "mega", cable: { port: "greenhouse/eye/m1", baud: 115_200 } },
          ],
          reports: [
            {
              board: "eye",
              readings: [],
              noticed: [
                { kind: "range.distance", distanceMm: 812, at: AT },
                { kind: "range.cliff", edge: true, at: AT },
                { kind: "motion.tilt", upright: false, at: AT },
                { kind: "motion.tap", at: AT },
              ],
              battery: { pct: 9, at: "2026-01-02T03:04:00.000Z" },
            },
            {
              board: "uno",
              readings: [
                { quantity: "temperatureC", id: "air.temp", unit: "Cel", value: 24, at: AT, stale: false },
                { quantity: "temperatureC", id: "soil.temp", unit: "Cel", value: 11, at: AT, stale: false },
                { quantity: "loadG", id: "load", unit: "g", value: 31.299999237060547, at: AT, stale: false },
              ],
              noticed: [{ kind: "range.distance", at: AT }],
              names: DIGEST,
            },
            {
              board: "ear",
              readings: [
                { quantity: "temperatureC", value: 21.46, at: AT, stale: false },
                { quantity: "humidityPct", value: 41, at: "2026-01-02T03:04:00.000Z", stale: true },
                { quantity: "soilMoisture", id: "soil", unit: "%", title: "Soil of the bed", value: 31.5, at: AT, stale: false },
                { quantity: "leafOhms", id: "leaf", unit: "kOhm", value: 48.8, at: AT, stale: false },
              ],
              pressed: { button: "top", at: AT },
              lists: [
                { name: "Poses", entries: ["Wave", "Rest"], added: ["Rest"], changedAt: AT },
                { name: "Rooms", entries: [], added: [] },
              ],
              health: { uptime: 60, batteryPct: 80, charging: true, rssi: -61, at: AT },
            },
          ],
          buttons: [{ button: "top", say: "What is next?", lang: null, on: "hold" }],
        },
      ],
    });
    await press("Look at it: Greenhouse");
    const rows = [...view.querySelectorAll(".household-detail .rows > li .credential-name")].map((row) => row.textContent);
    expect(rows[0]).toMatch(
      /^earConnected now · 21\.5\u00a0°C · humidity 41%, too old to go by \(measured (.+)\) · Soil of the bed 31\.5% · Leaf ohms 48\.8\u00a0kΩ · measured (?!\1).+ · battery 80%, charging · button top, pressed .+ · Poses: Wave, Rest; new: Rest \(.+\) · Rooms: – · signal -61\u00a0dBm$/u,
    );
    expect(rows[1]).toMatch(
      /^eyeLast connected .+ · nearest thing 81\u00a0cm away \(.+\) · no floor under it \(.+\) · tipped over \(.+\) · tapped \(.+\) · battery 9% \(.+\)$/u,
    );
    // One on a cable says where, and is replaced by plugging another in.
    // Two of the same say which each is.
    expect(rows[2]).toContain(" · air.temp 24\u00a0°C · soil.temp 11\u00a0°C · Load g 31.3\u00a0g · ");
    expect(rows[2]).toMatch(/ · On the cable at \/dev\/ttyACM0 · .*nothing near \(.+\) · Its description is not here yet/);
    expect(rows[3]).toContain(" · Plugged into greenhouse/eye, which calls it m1");
    expect(view.querySelector('[aria-label="Replace eye with a new board"]')).not.toBeNull();
    expect(view.querySelector('[aria-label="Replace uno with a new board"]')).toBeNull();
    await press("Take out uno");
    expect(dialog().textContent).toContain("once its port is given again");
    expect(view.textContent).toContain("The button top asks “What is next?” when it is held.");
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
  manifest: { digest: DIGEST, at: AT, held: true },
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
    expect(dialog().textContent).toContain("The code is right.");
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
    expect(dialog().textContent).toMatch(/no cable and no Bluetooth.*tavi device join --cable <port> at the computer it is plugged into/u);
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

  const chosen = async (input: HTMLInputElement, file: File): Promise<void> => {
    Object.defineProperty(input, "files", { configurable: true, value: [file] });
    await act(async () => void input.dispatchEvent(new Event("change", { bubbles: true })));
    await settle();
  };

  it("is found on a cable of Tavi's computer once a person has it looked at, and given its description", async () => {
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
      state.waiting = [{ ...undescribed, client: "uno-room", cable, manifest: { digest: DIGEST, at: AT, held: false } }];
      await act(async () => vi.advanceTimersByTimeAsync(LIVE_POLL_MS));
      await settle();
      expect(view.querySelector("dialog")).toBeNull();
      expect(view.textContent).toContain(`What is on ${PORT} has said who it is, and waits for you here.`);
      const row = view.querySelector('[aria-label="Boards that wait for you"]') as HTMLElement;
      expect(row.textContent).toContain(`On the cable at ${PORT}`);
      expect(row.textContent).not.toContain("Wi-Fi");
      const input = row.querySelector('input[type="file"]') as HTMLInputElement;
      await chosen(input, new File(["not json"], "notes.txt"));
      expect(row.querySelector('[role="alert"]')?.textContent).toContain("That file holds no description of a board.");
      // A picture, say: it is not even read.
      const large = new File([" ".repeat(16 * MANIFEST_MAX_BYTES + 1)], "photo.jpg");
      const text = vi.spyOn(large, "text");
      await chosen(input, large);
      expect(row.querySelector('[role="alert"]')?.textContent).toContain("That file holds no description of a board.");
      expect(text).not.toHaveBeenCalled();
      // Laid out for a person: its digest is of the one form.
      await chosen(input, new File(['{\n  "manifest": 1,\n  "device": { "model": "uno-room" }\n}'], "manifest.json"));
      expect(asked.at(-1)).toEqual({ action: "describe-unit", unit: UNIT, text: '{"device":{"model":"uno-room"},"manifest":1}' });
      expect(row.querySelector('[role="alert"]')).toBeNull();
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
    await clickSettled(view.querySelector('.hardware-review input[type="checkbox"]') as HTMLElement);
    const field = (name: string) => view.querySelector(`input[name="${name}"]`) as HTMLInputElement;
    expect(field("name").value).toBe("Comfort coach");
    await fill(field("name"), "Hall coach");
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

  it.each([
    ["Balcony", "Balcony"],
    ["", "Hall"],
    ["A place whose name is longer than a room's", undefined],
  ])("is offered a room by where it is once it is let in, else by its name: %s", async (area, room) => {
    const readings = [{ board: null, id: "air", quantity: "temperatureC", unit: "Cel", is: "temperature" }] as const;
    const home = { readings, rooms: ["Garden"], comfortable: {}, otherwise: [], screens: [], reads: true };
    const { view, asked, press } = await hardware({ waiting: [{ ...WAITING, review: { ...pending, board: null } }], home });
    await fill(view.querySelector('input[name="area"]') as HTMLInputElement, area);
    await press("Let it in");
    const label = [...view.querySelectorAll("label")].find((one) => one.textContent === "Name of the room");
    expect((document.getElementById(label?.htmlFor ?? "") as HTMLInputElement | null)?.value).toBe(room);
    if (room === undefined) return;
    await press("Add the room");
    expect(asked.at(-1)).toEqual({ action: "room", id: "hall", room });
  });

  it("is not called by a title that reads like an order", async () => {
    const texts = [{ at: "device.title", text: "Comfort coach", marked: true }];
    const { view } = await hardware({ devices: [], waiting: [{ ...WAITING, review: { ...pending, board: null, texts } }] });
    expect((view.querySelector('input[name="name"]') as HTMLInputElement).value).toBe(declares.device.model);
  });

  it("is let in as a part of a device, in another board's place, or turned away", async () => {
    const { review: _review, ...bare } = WAITING;
    const { view, asked, press } = await hardware({ waiting: [bare] });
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
    const { view, asked, press } = await hardware({ devices: [gone], waiting: [back] });
    expect(view.textContent).toContain("it was ear of Greenhouse before it was reset");
    await press("Let it in");
    expect(asked).toEqual([{ action: "accept", unit: UNIT, cameAt: AT, digest: DIGEST, into: "greenhouse", replaces: "ear" }]);
    await press("Manage Greenhouse");
    expect(view.textContent).toContain("It was reset, and has been gone since");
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
    expect(window.textContent).toContain("The code is right.");
    expect(code(window)).toBeNull();
    // It came, and has not said yet what it is.
    const { review: _review, ...silent } = WAITING;
    state.waiting = [{ ...silent, manifest: { digest: DIGEST, at: AT, held: false } }];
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
    state.waiting = [{ ...silent, manifest: { digest: DIGEST, at: AT, held: false } }];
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
    expect(dialog().textContent).toContain("The code is right.");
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
    expect(view.textContent).toContain("New devices list this Tavi as Tavi 0123.");
    expect(view.textContent).toContain("192.168.1.5");
    await press("Change what new devices list this Tavi as");
    expect(dialog().textContent).toContain("Everybody on your network can read it.");
    const field = () => dialog().querySelector('input[name="server"]') as HTMLInputElement;
    expect(field().value).toBe("");
    await fill(field(), " Our home ");
    await inDialog("Save");
    expect(view.textContent).toContain("New devices list this Tavi as Our home.");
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
    expect((await hardware({ door: "off" })).view.textContent).not.toContain("New devices list this Tavi");
  });
});
