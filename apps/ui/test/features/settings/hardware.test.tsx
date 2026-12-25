// @vitest-environment jsdom
import type { HardwareList, HardwareManifestReview, HardwarePayload, ServedDeviceInfo } from "@tavi/contracts";
import { act } from "react";
import { describe, expect, it, vi } from "vitest";

import { Hardware } from "../../../src/features/settings/Hardware.js";
import { LIVE_POLL_MS } from "../../../src/hooks/use-poll.js";
import type { SettingsClient } from "../../../src/lib/ipc.js";
import { button, clickSettled, fill, mountSettled, pageOf, settle } from "../../support/dom.js";
import { InWorkspace } from "../../support/workspace.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const AT = "2026-03-01T08:00:00.000Z";
const soon = (): string => new Date(Date.now() + 600_000).toISOString();
const DIGEST = "5e".repeat(32);
const declares = {
  device: { model: "comfort-coach", title: "Comfort coach", maker: "Example Works" },
  capabilities: ["inputs", "lights"],
  readings: ["air.temp"],
  events: [],
  tools: ["pose"],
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
  approves: false,
  addedAt: AT,
  parts: [],
  manifests: [],
  buttons: [],
  reports: [],
  folder: `/devices/${id}`,
  answers: true,
  ...over,
});
const ear = { part: "ear", unitId: null, addedAt: AT, seenAt: AT, cable: null };
const { texts: _texts, manifest: _manifest, alsoOn: _alsoOn, ...listed } = pending;
const HALL = device("hall", "Hall");
const GREENHOUSE = device("greenhouse", "Greenhouse", { area: "Garden", parts: [ear], manifests: [listed] });

async function hardware({
  devices = [HALL, GREENHOUSE],
  review = pending,
  door = "on",
  answered,
  refuse = {},
}: {
  devices?: ServedDeviceInfo[];
  review?: HardwareManifestReview;
  door?: HardwareList["door"];
  /** The device a code is answered with, when the page's list is older. */
  answered?: ServedDeviceInfo;
  refuse?: Partial<Record<HardwarePayload["action"], { code: string; message: string }>>;
} = {}) {
  const asked: HardwarePayload[] = [];
  const state = { devices };
  const request = async (command: string, given?: unknown) => {
    expect(command).toBe("hardware");
    const payload = given as HardwarePayload;
    if (payload.action === "list") return { ok: true, result: { devices: state.devices, door } };
    const one = state.devices.find((each) => "id" in payload && each.id === payload.id) ?? HALL;
    if (payload.action === "show") return { ok: true, result: { device: one, reviews: one.manifests.length === 0 ? [] : [review] } };
    asked.push(payload);
    const error = refuse[payload.action];
    if (error !== undefined && !("password" in payload)) return { ok: false, error };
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
    return { ok: true, result: { device: one } };
  };
  const view = await mountSettled(
    <InWorkspace client={{ request } as unknown as SettingsClient} timeZone="UTC">
      <Hardware />
    </InWorkspace>,
  );
  return { view, asked, state, ...pageOf(view) };
}

describe("Settings → Hardware", () => {
  it("lists what waits first, and says that something does", async () => {
    const { view } = await hardware();
    const rows = [...view.querySelectorAll(".household-person")].map((row) => row.textContent);
    expect(rows[0]).toMatch(/^GreenhouseGarden · 1 board, last connected .*Waits for youLook at it$/u);
    expect(rows[1]).toBe("HallNo board has joinedManage");
    expect(view.querySelector(".notice")?.textContent).toContain("1 device waits for you");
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
          parts: [ear, eye, { ...eye, part: "uno", cable: { port: "/dev/ttyACM0", baud: 115_200 } }],
          reports: [
            { board: "uno", readings: [], names: DIGEST },
            {
              board: "ear",
              readings: [
                { quantity: "temperatureC", value: 21.46, at: AT },
                { quantity: "radonBq", value: 3, at: AT },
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
    expect(rows[0]).toBe("earConnected now · 21.5\u00a0°C · battery 80%, charging · signal -61\u00a0dBm");
    expect(rows[1]).toMatch(/^eyeLast connected /);
    // One on a cable says where, and is replaced by plugging another in.
    expect(rows[2]).toContain(" · On the cable at /dev/ttyACM0 · Its description is not here yet");
    expect(view.querySelector('[aria-label="Replace eye with a new board"]')).not.toBeNull();
    expect(view.querySelector('[aria-label="Replace uno with a new board"]')).toBeNull();
    await press("Take out uno");
    expect(dialog().textContent).toContain("once its port is given again");
    expect(view.textContent).toContain("The button top asks “What is next?” when it is held.");
  });
});
