// @vitest-environment jsdom
import type { DeviceFacts, SidebarDevice, TaskListRow } from "@tavi/contracts";
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { DeviceProperties } from "../../../src/features/device/DeviceProperties.js";
import type { DeviceViewed } from "../../../src/features/device/DeviceViews.js";
import { EarlierChats } from "../../../src/features/device/EarlierChats.js";
import { DevicePage } from "../../../src/features/sessions/DevicePage.js";
import { LIVE_POLL_MS } from "../../../src/hooks/use-poll.js";
import type { SettingsClient } from "../../../src/lib/ipc.js";
import { setLocale } from "../../../src/lib/i18n.js";
import { button, clickSettled, fill, mountSettled, settle, unmountAll } from "../../support/dom.js";
import { AT, device, facts } from "../../support/hardware.js";
import { listing, taskRow } from "../../support/rows.js";
import { InWorkspace } from "../../support/workspace.js";

afterEach(async () => {
  unmountAll();
  await setLocale("en");
});

/** The rows on `page`, each as its name and what it says. */
const rows = (page: ParentNode): Readonly<Record<string, string>> =>
  Object.fromEntries(
    [...page.querySelectorAll(".setting-row")].map((row) => [
      row.querySelector(".setting-name")?.textContent ?? "",
      row.querySelector(".setting-value")?.textContent ?? "",
    ]),
  );
const groups = (page: ParentNode) => [...page.querySelectorAll(".setting-group > h2")].map((title) => title.textContent);

const VOICE = facts({
  id: "hall",
  name: "Hall",
  boards: [
    {
      board: null,
      since: AT,
      made: { model: "hall-voice", title: "Hall speaker", maker: "Example Works", firmware: "2.1.0", support: { until: "2029-06" } },
    },
  ],
  can: { hears: [{ mics: 2, trigger: "wake" }], speaks: true, power: ["usb"] },
});
const SENSOR = facts({
  id: "air",
  name: "Air",
  boards: [{ board: null, made: { model: "air", firmware: "1.0.3" } }],
  can: {
    measures: [{ board: null, id: "air", quantity: "temperatureC", unit: "Cel", min: -40, max: 85, everyS: 900 }],
    notices: ["presence.changed", "button.pressed", "maker.own"],
    watches: [{ board: null, id: "door", kind: "contact.door" }],
    sleeps: { everyS: 900 },
  },
  now: {
    reports: [
      {
        board: null,
        readings: [{ quantity: "temperatureC", value: 21.44, at: AT, stale: true }],
        health: { uptime: 7_200, rssi: -72, at: AT },
      },
    ] as unknown as NonNullable<DeviceFacts["now"]>["reports"],
    watches: [{ board: null, id: "door", is: "door", said: { on: false, since: AT, heard: AT, lost: false } }],
  },
});

const properties = async (says: DeviceFacts) =>
  await mountSettled(
    <InWorkspace timeZone="UTC">
      <DeviceProperties facts={says} />
    </InWorkspace>,
  );

describe("a device's properties", () => {
  it("are of one that hears and speaks what it is, can do and runs", async () => {
    const page = await properties(VOICE);
    expect(rows(page)).toEqual({
      Connection: "Connected",
      Power: "USB",
      Hears: "2 microphones, after its wake word",
      Speaks: "Yes",
      Model: "Hall speaker (hall-voice)",
      Maker: "Example Works",
      Firmware: "2.1.0",
      "Updated until": "June 2029",
      "Let in on": expect.stringContaining("Sun 1 Mar"),
    });
    expect(page.textContent).toContain("As its maker says.");
  });

  it("are of a sensor its readings, greyed once too old, its door and its signal in words", async () => {
    const page = await properties(SENSOR);
    expect(groups(page)).toEqual(["Now", "What it can do", "Hardware"]);
    expect(rows(page)).toMatchObject({
      Door: expect.stringContaining("Closed"),
      Measures: "Temperature",
      Notices: "Door, Somebody near it, maker.own",
      Sleeps: "Wakes every 15 minutes",
      "Wi-Fi signal": "Weak (-72 dBm)",
      "Running for": "2 h",
    });
    expect(page.querySelector(".setting-value .muted")?.textContent).toContain("21.4");
    expect(page.textContent?.replaceAll("\u00a0", " ")).toContain("-40 °C to 85 °C · at least every 15 minutes");
  });

  it("are of one that comes and goes since when it is away, and its last figures as those of then", async () => {
    const now = {
      ...SENSOR.now,
      reports: (SENSOR.now?.reports ?? []).map((one) => ({ ...one, comes: true as const })),
      watches: [],
      awaySince: AT,
    };
    const page = await properties({ ...SENSOR, connected: false, can: { comes: true }, now });
    expect(rows(page)["Connection"]).toMatch(/^Away since /u);
    expect(rows(page)["Comes and goes"]).toBe("Yes");
    expect(page.textContent).toContain("It may have changed since");
    expect(page.textContent).not.toContain("too long ago to go by");
  });

  it("are of a screen its size and shape, and of several boards each by its name", async () => {
    const page = await properties(
      facts({
        boards: [
          { board: "ear", made: { firmware: "1.0" } },
          { board: "wing", made: { firmware: "2.0" } },
        ],
        can: {
          shows: [{ width: 1_280, height: 800, shape: "round", touch: true }],
          sees: 1,
          moves: ["head", "base"],
          buttons: ["a", "b"],
          tools: [{ name: "wave", title: "Wave" }, { name: "sit" }],
        },
      }),
    );
    expect(groups(page)).toEqual(["Now", "What it can do", "Hardware, on ear", "Hardware, on wing"]);
    expect(rows(page)).toMatchObject({
      Shows: "1,280 × 800, round, touch",
      Sees: "1 camera",
      Moves: "its head, around the room",
      Buttons: "a, b",
      Tools: "Wave, sit",
    });
  });

  it("are, of one that says nothing, that it has not said what it is", async () => {
    const page = await properties(facts({ connected: false }));
    expect(rows(page)).toEqual({ Connection: "Not connected" });
    expect(page.textContent).toContain("It has not said what it is.");
  });

  it("are said in Bulgarian too", async () => {
    await setLocale("bg");
    expect(rows(await properties(VOICE))).toMatchObject({ Чува: "2 микрофона, след думата за събуждане", Производител: "Example Works" });
  });
});

const HALL: SidebarDevice = { id: "hall", name: "Hall", room: "Hallway", connected: true, talks: true };
/** The page of the device `says` is of, over an owner that knows of it. */
async function opened(
  says: DeviceFacts | undefined,
  { admin = true, row, listed = HALL }: { admin?: boolean; row?: TaskListRow; listed?: SidebarDevice | null } = {},
) {
  const asked: Record<string, unknown>[] = [];
  const one = device("hall", "Hall", { area: "Hallway" });
  const setting = (id: string, extra: object = {}) => ({
    board: null,
    id,
    type: "boolean",
    level: "preference",
    leastLevel: "preference",
    held: false,
    pinned: false,
    value: true,
    ...extra,
  });
  const answers: Record<string, unknown> = {
    facts: says,
    show: { device: one, reviews: [], voices: [], tools: [], permits: [], whose: { accountsOn: true, people: [], answersAs: "household" } },
    purpose: { id: "hall", holder: listed?.mine === true ? "maya" : "household", revision: 0, current: null },
    home: { device: one, readings: [], rooms: [], comfortable: {}, otherwise: [], screens: [], reads: true },
    settings: {
      device: one,
      connected: false,
      settings: [
        ...["one", "two", "three", "four", "five", "six"].map((id) => setting(id)),
        setting("volume", { type: "integer", unit: "%", min: 0, max: 100, value: 40 }),
      ],
    },
    rules: { device: one, rules: [], offers: {} },
  };
  const client = {
    request: async (_command: string, payload: unknown) => {
      const { action } = payload as { action: string };
      asked.push(payload as Record<string, unknown>);
      const result = action in answers ? await answers[action] : { device: one };
      return result === undefined ? { ok: false, error: { code: "NOT_FOUND", message: "nothing known" } } : { ok: true, result };
    },
  } as unknown as SettingsClient;
  const did = { onView: vi.fn(), onOpenChat: vi.fn(), onOpenSettings: vi.fn(), onChanged: vi.fn() };
  const show = async (viewed?: DeviceViewed) => {
    const page = await mountSettled(
      <InWorkspace client={client} timeZone="UTC" admin={admin}>
        <DevicePage
          deviceId="hall"
          state={{
            connection: "ready",
            runs: [],
            directory: listing(row === undefined ? [] : [row], { devices: listed === null ? [] : [listed] }),
          }}
          viewed={viewed}
          {...did}
        />
      </InWorkspace>,
    );
    await settle();
    return page;
  };
  return { asked, answers, did, show };
}
const view = (page: ParentNode) => page.querySelector('[aria-current="page"]')?.textContent;

describe("a device's page", () => {
  it("opens one that people talk to on its settings, with the most used of its own", async () => {
    const { asked, did, show } = await opened(VOICE);
    const page = await show();
    expect(view(page)).toBe("Settings");
    expect(groups(page)).toEqual(["This device", "Its own settings", "More"]);
    const own = [...page.querySelectorAll(".setting-group")][1]!;
    // Loudness first, and six at most.
    expect(own.querySelector(".setting-name")?.textContent).toBe("Volume");
    expect(own.querySelectorAll(".setting-row")).toHaveLength(6);
    expect(own.textContent).toContain("connected");
    const name = page.querySelector<HTMLInputElement>('input[name="name"]')!;
    await fill(name, "Hallway speaker");
    await clickSettled(button(page, "Save"));
    expect(asked).toContainEqual({ action: "rename", id: "hall", name: "Hallway speaker" });
    expect(did.onChanged).toHaveBeenCalled();
    await clickSettled(page.querySelector('a[href="/settings/hardware/hall/rules"]'));
    expect(did.onOpenSettings).toHaveBeenCalledWith("hardware", "hall/rules");
    await clickSettled(button(page, "Properties"));
    expect(did.onView).toHaveBeenCalledWith({ id: "hall", view: "properties" });
  });

  it("opens a sensor on its properties, and any on the view that was asked for", async () => {
    const sensor = await opened(SENSOR);
    expect(view(await sensor.show())).toBe("Properties");
    unmountAll();
    expect(view(await sensor.show({ id: "hall", view: "settings" }))).toBe("Settings");
    unmountAll();
    // What was asked of another device says nothing of this one.
    expect(view(await sensor.show({ id: "other", view: "settings" }))).toBe("Properties");
  });

  it("opens one that nobody has approved on what waits, and leads to where that is done", async () => {
    const unknown = facts({ id: "hall", can: { speaks: true }, waits: [{ board: null, state: "pending", firmware: "2.0.0" }] });
    const { did, show } = await opened(unknown);
    const page = await show();
    expect(view(page)).toBe("Properties");
    expect(page.textContent).toContain("Firmware 2.0.0 waits for you to look at.");
    await clickSettled(button(page, "Look at it…"));
    expect(did.onOpenSettings).toHaveBeenCalledWith("hardware", "hall");
  });

  it("tells a member of the household's what it is, and in words what it does not tell", async () => {
    const { now: _now, ...rest } = VOICE;
    const { asked, show } = await opened({ ...rest, closed: true }, { admin: false, listed: { ...HALL, closed: true } });
    const page = await show();
    expect(page.textContent).toContain("Only admins can read what is said to this device.");
    expect(rows(page)).toMatchObject({
      Connection: "Connected",
      Readings: "Only admins see what it measures and when it was used.",
      Power: "USB",
      Firmware: "2.1.0",
    });
    expect(page.querySelectorAll("a, textarea")).toHaveLength(0);
    expect(view(page)).toBeUndefined();
    expect(asked.map(({ action }) => action)).toEqual(["facts"]);
  });

  it("leads to its chat, says when nobody has talked to it, and nothing of that of a box of buttons", async () => {
    const talked = await opened(VOICE, { row: taskRow("said", "Said", { section: "devices", place: { kind: "device", id: "hall" } }) });
    const page = await talked.show();
    await clickSettled(page.querySelector('a[href="/tasks/said"]'));
    expect(talked.did.onOpenChat).toHaveBeenCalledWith("said");
    unmountAll();
    expect((await (await opened(VOICE)).show()).textContent).toContain("Nobody has talked to this device here.");
    unmountAll();
    const { talks: _talks, ...box } = HALL;
    expect((await (await opened(SENSOR, { listed: box })).show()).textContent).not.toContain("Nobody has talked");
  });

  it("stays on the view it opened on, whatever it is told of the device later", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    try {
      const { answers, show } = await opened(undefined);
      const page = await show();
      expect(view(page)).toBe("Settings");
      answers["facts"] = SENSOR;
      await act(async () => vi.advanceTimersByTime(LIVE_POLL_MS));
      await settle();
      expect(view(page)).toBe("Settings");
    } finally {
      vi.useRealTimers();
    }
  });

  it("says of a door that it is shut only while Tavi answers", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    try {
      const { answers, show } = await opened(SENSOR);
      const page = await show();
      expect(rows(page)).toMatchObject({ Connection: "Connected", Door: expect.stringContaining("Closed") });
      answers["facts"] = new Promise<never>(() => undefined);
      for (let beat = 0; beat < 4; beat += 1) await act(async () => vi.advanceTimersByTime(LIVE_POLL_MS));
      expect(rows(page)["Door"]).not.toContain("Closed");
      expect(rows(page)).not.toHaveProperty("Connection");
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps what can be set when what it is could not be read, and says when it is not here any more", async () => {
    const page = await (await opened(undefined)).show();
    expect(view(page)).toBe("Settings");
    unmountAll();
    expect((await (await opened(VOICE, { listed: null })).show()).textContent).toContain("This device is not here any more.");
  });
});

describe("what a device is for", () => {
  const PURPOSE = 'textarea[name="chatInstructions"], .chat-panel-editor textarea';
  const area = (page: ParentNode) => page.querySelector<HTMLTextAreaElement>(PURPOSE)!;

  it("is said on its page, from an example too, and warned of when it is long", async () => {
    const { asked, answers, show } = await opened(VOICE);
    const page = await show();
    expect(page.querySelector(".chat-panel-editor h5 label")?.textContent).toBe("Purpose");
    expect(page.textContent).toContain("Everybody at home gets answers shaped by it.");
    await clickSettled(button(page, "In the kitchen"));
    expect(area(page).value).toContain("This device is in the kitchen.");
    expect(page.textContent).not.toContain("This is long for a device");
    await fill(area(page), "x".repeat(1_001));
    expect(page.textContent).toContain("This is long for a device");
    await fill(area(page), "Short answers.");
    const saved = { revision: 1, text: "Short answers.", author: "operator:ui", recordedAt: AT };
    answers["purpose"] = { id: "hall", holder: "household", revision: 1, current: saved, revisions: [saved] };
    await clickSettled(button(page.querySelector(".chat-panel-editor")!, "Save"));
    expect(asked).toContainEqual({
      action: "purpose",
      id: "hall",
      text: "Short answers.",
      expectedRevision: 0,
      expectedHolder: "household",
    });
    expect(area(page).value).toBe("Short answers.");
  });

  it("is a member's to say of their own, with its name, and nothing else of it", async () => {
    const { asked, did, show } = await opened(VOICE, { admin: false, listed: { ...HALL, mine: true } });
    const page = await show();
    expect(view(page)).toBe("Settings");
    expect(groups(page)).toEqual(["This device"]);
    expect(area(page)).not.toBeNull();
    expect(page.textContent).not.toContain("Everybody at home gets answers");
    await fill(page.querySelector('input[name="name"]'), "My lamp");
    await clickSettled(button(page, "Save"));
    expect(asked).toContainEqual({ action: "rename", id: "hall", name: "My lamp" });
    expect(did.onChanged).toHaveBeenCalled();
    // Its rules, voice and boards are an admin's to ask for.
    expect(new Set(asked.map(({ action }) => action))).toEqual(new Set(["facts", "purpose", "rename"]));
  });

  it("is not shown of somebody else's own, which is theirs to say", async () => {
    const { asked, answers, show } = await opened(VOICE);
    const { device: one } = answers["show"] as { readonly device: object };
    answers["show"] = {
      device: one,
      reviews: [],
      voices: [],
      tools: [],
      permits: [],
      whose: { accountsOn: true, people: [], answersAs: "p-ivo" },
    };
    expect(area(await show())).toBeNull();
    expect(asked.map(({ action }) => action)).not.toContain("purpose");
  });
});

describe("a device's earlier chats", () => {
  it("are all it had but the one on screen", async () => {
    const asked: unknown[] = [];
    const found = [taskRow("now", "Now"), taskRow("then", "Then")];
    const onOpen = vi.fn();
    const client = {
      request: async (_command: string, payload: unknown) => {
        asked.push(payload);
        return { ok: true, result: { action: "list", rows: found, truncated: false } };
      },
    } as unknown as SettingsClient;
    const page = await mountSettled(
      <InWorkspace client={client} timeZone="UTC">
        <EarlierChats id="hall" shown="now" onOpen={onOpen} />
      </InWorkspace>,
    );
    expect(asked[0]).toMatchObject({ action: "list", of: { kind: "device", id: "hall" }, archived: "any" });
    expect([...page.querySelectorAll("li a")].map((link) => link.textContent)).toEqual(["Then"]);
    await clickSettled(page.querySelector("li a"));
    expect(onOpen).toHaveBeenCalledWith("then");
  });
});
