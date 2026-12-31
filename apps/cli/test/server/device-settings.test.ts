import type { ClientEvent } from "@tavi/contracts";
import { delay, type MadeSetting, manifestOf, waitFor } from "@tavi/test-support";
import { describe, expect, it } from "vitest";

import { deviceCommand } from "../support/door-home.js";
import { changesSettings, homeWith, programOf } from "../support/device-calls.js";

const SETTINGS: readonly MadeSetting[] = [
  { id: "greets", level: "behaviour", type: "boolean", default: true },
  { id: "camera_on", level: "preference", type: "boolean", default: false },
];
const HALL = manifestOf({
  device: { model: "hall" },
  channel: "speech",
  capabilities: { speaks: { rateHz: 16_000, duplex: "half" } },
  volume: true,
  settings: SETTINGS,
});
type Asked = Extract<ClientEvent, { readonly kind: "device.set" }>;

/** A setting is wanted in a chat, on the page and aloud, and is what the device says it is. */
describe("the settings of a device served by name", () => {
  const home = async (next: () => object) => {
    const mine = await homeWith("hall", "Hall", HALL, next, changesSettings);
    /** The device's program: it takes what it is asked, but nothing over 80, nor what it had before somebody changed it there. */
    const connects = async () => {
      const { client, set } = await programOf(mine.directory, "hall");
      let reports = 0;
      const changedThere = new Map<string, number>();
      const says = async (applied: { readonly id: string; readonly value: unknown; readonly status: string; readonly n?: number }) => {
        if (applied.status === "local") changedThere.set(applied.id, applied.n ?? 0);
        return await client.request("device", { action: "applied", ...applied } as never, `applied-${String((reports += 1))}`);
      };
      let took = 0;
      const answers = setInterval(() => {
        for (const { id, value, n } of set().slice(took)) {
          took += 1;
          if (value === undefined || n <= (changedThere.get(id) ?? -1)) continue;
          const inForce = typeof value === "number" ? Math.min(value, 80) : value;
          void says({ id, value: inForce, status: inForce === value ? "applied" : "clamped", n });
        }
      }, 5);
      const asked = () => set().map(({ id, value, n }: Asked) => ({ id, value, n }));
      return { client, says, asked, leaves: () => (clearInterval(answers), client.close()) };
    };
    const hardware = async (payload: object) =>
      (await mine.terminal.ask("hardware", { id: "hall", ...payload } as never)) as never as Shown;
    return { ...mine, connects, hardware };
  };
  interface Shown {
    readonly ok: boolean;
    readonly error?: { readonly code: string };
    readonly result: { readonly connected: boolean; readonly settings: readonly { readonly id: string }[] };
  }

  it("changes one from a chat once its person let it, and gives the figure that is in force", async () => {
    const values = { volume: 95 };
    const { connects, asks, approves, statusIs, requests, repositories, hardware } = await home(() => ({ device: "Hall", values }));
    const { asked, says, leaves } = await connects();
    await says({ id: "volume", value: 60, status: "applied" });
    const chat = await asks("set-1");
    await statusIs(chat, "waiting");
    expect(asked()).toEqual([]);
    await approves(chat, "always");
    await statusIs(chat, "completed");
    expect(asked()).toEqual([{ id: "volume", value: 95, n: 1 }]);
    expect(JSON.stringify(requests.at(-1))).toContain("It took the nearest that it allows.");
    const holder = { kind: "person", id: "operator" } as const;
    expect(await repositories.permits.list(holder)).toEqual([{ holder, device: "hall", can: ["see", "read", "configure"] }]);
    // What it is in force is what the page shows, beside what was wanted.
    expect(await hardware({ action: "settings" })).toMatchObject({
      ok: true,
      result: {
        connected: true,
        settings: [
          { id: "greets", level: "behaviour" },
          { id: "camera_on", level: "private" },
          { id: "volume", wanted: 95, said: { value: 80, status: "clamped" }, waits: false },
        ],
      },
    });
    leaves();
  });

  it("never turns a camera on from a chat, a page or the terminal", async () => {
    const { connects, asks, statusIs, requests, hardware } = await home(() => ({ device: "Hall", values: { camera_on: true } }));
    const { asked, leaves } = await connects();
    await statusIs(await asks("set-1"), "completed");
    expect(JSON.stringify(requests.at(-1))).toContain("is changed at the device itself");
    for (const asking of [{ value: true }, { value: true, level: "preference" }, { pinned: true }])
      expect(await hardware({ action: "set", setting: "camera_on", ...asking })).toMatchObject({ ok: false });
    expect(asked()).toEqual([]);
    leaves();
  });

  it("has what was chosen while it slept, and Tavi has what was chosen there meanwhile", async () => {
    const { connects, hardware } = await home(() => ({}));
    const first = await connects();
    await first.says({ id: "volume", value: 60, status: "applied" });
    first.leaves();
    await waitFor(async () => !(await hardware({ action: "settings" })).result.connected);
    for (const value of [30, 20]) expect(await hardware({ action: "set", setting: "volume", value })).toMatchObject({ ok: true });
    const second = await connects();
    await waitFor(() => second.asked().length > 0);
    expect(second.asked()).toEqual([{ id: "volume", value: 20, n: 2 }]);
    second.leaves();
    const third = await connects();
    await third.says({ id: "volume", value: 45, status: "local", n: 2 });
    expect((await hardware({ action: "settings" })).result.settings.at(-1)).toMatchObject({
      id: "volume",
      wanted: 45,
      said: { value: 45 },
    });
    // One that takes no such value says nothing that is kept.
    expect(await third.says({ id: "volume", value: true, status: "local" })).toMatchObject({ result: { recorded: false } });
    expect(await third.says({ id: "bass", value: 3, status: "local" })).toMatchObject({ result: { recorded: false } });
    third.leaves();
  });

  it("is shown and changed at the terminal", async () => {
    const { directory, connects } = await home(() => ({}));
    const { says, asked, leaves } = await connects();
    await says({ id: "volume", value: 60, status: "applied" });
    const run = deviceCommand(directory);
    const set = await run("setting", "hall", "volume", "95", "--pin");
    expect(set).toMatchObject({
      code: 0,
      out: expect.stringContaining('volume ("Volume"): 80 %, the nearest it allows\n  wanted: 95 %\n  pinned'),
    });
    expect(asked()).toEqual([{ id: "volume", value: 95, n: 1 }]);
    const all = await run("setting", "hall");
    for (const line of [
      'greets ("Greets"): the device has not said yet',
      'camera_on ("CameraOn"): ',
      "changed at the device alone, for privacy",
    ])
      expect(all.out).toContain(line);
    const refused = await run("setting", "hall", "camera_on", "true");
    expect([refused.code === 0, refused.err]).toEqual([false, expect.stringContaining("is changed at the device itself")]);
    expect((await run("setting", "hall", "bass")).err).toContain("no setting called bass");
    leaves();
  });

  it("is louder as somebody says so to it, without being asked twice for one thing said", async () => {
    const { connects, hardware } = await home(() => ({}));
    const { client, asked, says, leaves } = await connects();
    await says({ id: "volume", value: 40, status: "applied" });
    const say = async (text: string, key: string) =>
      await client.request("device", { action: "utterance", text, utteranceId: key } as never, key);
    const louder = await say("louder", "say-1");
    expect(louder).toMatchObject({ ok: true, result: { kind: "intent", intent: "volume", text: "Volume 5.", effects: [] } });
    await waitFor(() => asked().length === 1);
    expect(asked()).toEqual([{ id: "volume", value: 50, n: 1 }]);
    expect(await say("louder", "say-1")).toMatchObject({ ok: true });
    await waitFor(async () => (await hardware({ action: "settings" })).result.settings.some((one) => "wanted" in one && one.wanted === 50));
    expect(asked()).toHaveLength(1);
    // It goes no higher than 8 of ten, and that is what is said.
    expect(await say("volume nine", "say-2")).toMatchObject({ result: { text: "Volume 8.", effects: [] } });
    leaves();
  });

  it("is sent nothing by firmware that nobody has approved, whatever was chosen before", async () => {
    const { connects, hardware, directory } = await home(() => ({}));
    const first = await connects();
    await first.says({ id: "volume", value: 60, status: "applied" });
    first.leaves();
    await waitFor(async () => !(await hardware({ action: "settings" })).result.connected);
    await hardware({ action: "set", setting: "volume", value: 30 });
    // It is flashed, and names a manifest that Tavi has not seen.
    const { client, set } = await programOf(directory, "hall", undefined, "6f".repeat(32));
    await delay(100);
    expect(set()).toEqual([]);
    expect(await hardware({ action: "set", setting: "volume", value: 40 })).toMatchObject({ ok: false, error: { code: "CONFLICT" } });
    client.close();
  });
});
