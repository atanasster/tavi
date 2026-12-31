import { HardwareCorrectedSchema, HardwareHomeSchema, HardwareMeasuredSchema, type HardwareReport } from "@tavi/contracts";
import { waitFor } from "@tavi/test-support";
import { describe, expect, it } from "vitest";

import { homeWith, PANEL, programOf } from "../support/device-calls.js";

/** Names that no line of Tavi's knows: what they are for is said by the manifest alone. */
const POOL = {
  manifest: 1,
  device: { model: "pool-stick" },
  readings: [
    {
      id: "surface",
      quantity: "temperatureC",
      unit: "Cel",
      correctedBy: "trim",
      refreshedBy: "dip",
      everyS: { min: 60, max: 3_600, setting: "rhythm" },
    },
    { id: "over_it", quantity: "humidityPct", unit: "%" },
    { id: "cloudy", quantity: "turbidity", title: "Cloudiness", unit: "[NTU]" },
    { id: "wet", quantity: "temperatureC", unit: "[degF]" },
  ],
  settings: [
    { id: "rhythm", level: "preference", type: "integer", min: 60, max: 3_600, default: 600, unit: "s" },
    { id: "trim", level: "behaviour", type: "number", min: -5, max: 5, step: 0.1, default: 0, unit: "Cel" },
  ],
  tools: [
    {
      name: "dip",
      description: "Measures the water now.",
      inputSchema: { type: "object", properties: {} },
      annotations: { readOnlyHint: true },
      exec: { class: "read", maxMs: 5_000 },
    },
  ],
};

describe("a device among the home's sensors, from a page", () => {
  const home = async () => {
    const mine = await homeWith("pool", "Pool", POOL, () => ({}));
    const ask = async (payload: object) => (await mine.terminal.ask("hardware", { id: "pool", ...payload } as never)) as never as Answer;
    /** Its program: its water is so warm, it shows that with what it is trimmed by, and dips when it is asked. */
    const connects = async (water: number, does: "done" | "failed" = "done", isSaid = true) => {
      const { client, set, called } = await programOf(mine.directory, "pool");
      let count = 0;
      const tells = async (payload: object) => {
        const heard = await client.request("device", payload as never, `tells-${String((count += 1))}`);
        expect(heard, JSON.stringify(heard)).toMatchObject({ ok: true });
      };
      let trim = 0;
      let read = 0;
      await tells({ action: "applied", id: "trim", value: trim, status: "applied" });
      const shows = async () =>
        await tells({
          action: "sensor",
          source: "stick",
          kind: "device.reading",
          eventId: `read-${String((read += 1))}`,
          data: { reading: "surface", value: water + trim },
        });
      const seen = { set: 0, called: 0 };
      const working = setInterval(() => {
        for (const { id, value, n } of set().slice(seen.set)) {
          seen.set += 1;
          if (id === "trim") trim = value as number;
          void tells({ action: "applied", id, value, status: "applied", n });
        }
        for (const { id } of called().slice(seen.called)) {
          seen.called += 1;
          void (async () => {
            await tells({ action: "accept", id });
            if (does === "done") await shows();
            await tells({ action: "result", id, outcome: does });
          })();
        }
      }, 5);
      if (isSaid) await shows();
      return { trimmed: () => trim, dips: () => called().map(({ tool }) => tool), leaves: () => (clearInterval(working), client.close()) };
    };
    return { ...mine, ask, connects };
  };
  interface Answer {
    readonly ok: boolean;
    readonly result: { readonly device: { readonly reports: readonly HardwareReport[] } } & Record<string, unknown>;
    readonly error?: { readonly code: string; readonly i18n?: { readonly key: string } };
  }
  const refusal = (key: string) => ({ ok: false, error: { i18n: { key } } });

  it("has its readings in a room, remembered and with what is comfortable, and says what a room cannot have", async () => {
    const { ask, repositories } = await home();
    const before = HardwareHomeSchema.parse((await ask({ action: "home" })).result);
    expect(before).toMatchObject({ rooms: [], comfortable: {}, screens: [] });
    expect(before.readings).toEqual([
      {
        board: null,
        id: "surface",
        quantity: "temperatureC",
        unit: "Cel",
        is: "temperature",
        measureMs: 5_000,
        every: "rhythm",
        correctedBy: "trim",
      },
      { board: null, id: "over_it", quantity: "humidityPct", unit: "%", is: "humidity" },
      { board: null, id: "cloudy", quantity: "turbidity", unit: "[NTU]", title: "Cloudiness", is: "of:turbidity" },
      { board: null, id: "wet", quantity: "temperatureC", unit: "[degF]" },
    ]);
    expect((await ask({ action: "room", room: " Garden " })).result["readings"]).toMatchObject([
      { room: "Garden" },
      { room: "Garden" },
      { room: "Garden" },
      {},
    ]);
    const kept = async () => (await repositories.workspaceSettings.get("default")).settings.home;
    expect(await kept()).toEqual({
      rooms: [{ id: "r1", name: "Garden" }],
      things: [
        { id: "device:pool/surface", kind: "sensor", room: "Garden", has: [{ is: "temperature" }] },
        { id: "device:pool/over_it", kind: "sensor", room: "Garden", has: [{ is: "humidity" }] },
        {
          ...{ id: "device:pool/cloudy", kind: "sensor", room: "Garden" },
          has: [{ is: "of:turbidity", measure: { title: "Cloudiness", unit: "[NTU]", digits: 1 } }],
        },
      ],
    });
    await ask({ action: "remember", on: ["temperature", "temperature"], keep: "year" });
    const all = await ask({ action: "comfortable", temperature: [24, 28] });
    expect(HardwareHomeSchema.parse(all.result)).toMatchObject({
      history: { kinds: ["temperature"], keep: "year" },
      comfortable: { temperature: [24, 28] },
      rooms: ["Garden"],
    });
    // One room by itself: a range of its own, and then that it is outside, until it is said not to be.
    const otherwise = async (asked: object) => (await ask({ action: "comfortable", room: "Garden", ...asked })).result["otherwise"];
    expect(await otherwise({ humidity: [40, 80] })).toEqual([{ room: "Garden", comfortable: { humidity: [40, 80] } }]);
    expect(await otherwise({ outside: true })).toEqual([{ room: "Garden", comfortable: { humidity: [40, 80] }, outside: true }]);
    expect(await otherwise({ outside: false, humidity: null })).toEqual([]);
    expect(await ask({ action: "comfortable", room: "Shed", outside: true })).toMatchObject(refusal("error.home.notInRoom"));
    // A room that is named another way is the one there is, and one that the readings left stays a room.
    expect((await ask({ action: "room", room: "garden" })).result["rooms"]).toEqual(["Garden"]);
    expect((await ask({ action: "room", room: "Terrace" })).result["rooms"]).toEqual(["Garden", "Terrace"]);
    // What one turns on takes nothing away that another did.
    expect((await ask({ action: "remember", on: ["humidity"] })).result["history"]).toEqual({
      kinds: ["temperature", "humidity"],
      keep: "year",
    });
    await ask({ action: "remember", off: ["humidity", "temperature"] });
    await ask({ action: "comfortable", temperature: null });
    expect(await kept()).toMatchObject({ rooms: [{ name: "Garden" }, { name: "Terrace" }] });
    expect(Object.keys((await kept()) ?? {}).toSorted()).toEqual(["rooms", "things"]);
    expect((await ask({ action: "room", room: null })).result["readings"]).toMatchObject([
      { id: "surface" },
      { id: "over_it" },
      { id: "cloudy" },
      {},
    ]);
    expect((await kept())?.things).toEqual([]);
    expect(await ask({ action: "room", room: "" })).toMatchObject(refusal("error.home.badRoom"));
  });

  it("keeps all that is changed of the home at one moment", async () => {
    const { ask } = await home();
    const all = await Promise.all([
      ask({ action: "room", room: "Garden" }),
      ask({ action: "remember", on: ["temperature"] }),
      ask({ action: "remember", on: ["humidity"] }),
      ask({ action: "comfortable", temperature: [24, 28] }),
    ]);
    expect(all).toMatchObject([{ ok: true }, { ok: true }, { ok: true }, { ok: true }]);
    const { rooms, history, comfortable } = HardwareHomeSchema.parse((await ask({ action: "home" })).result);
    expect({ rooms, kinds: history?.kinds.toSorted(), comfortable }).toEqual({
      ...{ rooms: ["Garden"], kinds: ["humidity", "temperature"] },
      comfortable: { temperature: [24, 28] },
    });
  });

  it("is shown on a screen that shows this of every room, beside what else that shows", async () => {
    const { ask, adds } = await home();
    await adds("panel", "Panel", PANEL);
    await ask({ id: "panel", action: "shows", shows: ["alarms"], asked: ["temperature", "noise"] });
    const screens = async (on: boolean) => (await ask({ action: "screen", screen: "panel", on })).result["screens"];
    expect(await screens(true)).toEqual([
      { id: "panel", name: "Panel", shows: ["temperature", "humidity", "alarms", "of:turbidity"], asked: ["noise"] },
    ]);
    expect(await screens(false)).toEqual([{ id: "panel", name: "Panel", shows: ["alarms"], asked: ["noise"] }]);
    expect(await ask({ action: "screen", screen: "attic", on: true })).toMatchObject(refusal("error.hardware.unknown"));
  });

  it("stands in one of the home's rooms, by any of its names, which is added where it is new and goes on through another name", async () => {
    const { ask, repositories, terminal } = await home();
    const area = async (): Promise<unknown> => {
      const listed = (await terminal.ask("hardware", { action: "list" })) as unknown as {
        readonly result: { readonly devices: readonly { readonly id: string; readonly area: unknown }[] };
      };
      return listed.result.devices.find(({ id }) => id === "pool")?.area;
    };
    expect(await ask({ action: "area", area: " Garden " })).toMatchObject({ ok: true });
    expect(await area()).toBe("Garden");
    const kept = async () => await repositories.workspaceSettings.get("default");
    const { settings, revision } = await kept();
    expect(settings.home?.rooms).toEqual([{ id: "r1", name: "Garden" }]);
    await repositories.workspaceSettings.set({
      workspaceId: "default",
      settings: { ...settings, home: { rooms: [{ id: "r1", name: "Yard", also: ["Garden"] }], things: [] } },
      expectedRevision: revision,
      actor: "operator",
      now: "2026-12-30T10:00:00.000Z",
    });
    expect(await ask({ action: "area", area: "garden" })).toMatchObject({ ok: true });
    expect(await area()).toBe("Yard");
    expect((await kept()).settings.home?.rooms).toHaveLength(1);
  });

  it("shares a room with another of its kind", async () => {
    const { ask, adds } = await home();
    await adds("tub", "Tub", { ...POOL, device: { model: "tub-stick" } });
    await ask({ action: "room", room: "Bath" });
    expect((await ask({ id: "tub", action: "room", room: "bath" })).result["readings"]).toMatchObject([
      { room: "Bath" },
      { room: "Bath" },
      { room: "Bath" },
      {},
    ]);
  });

  it("is put right by what a better thermometer shows, measured first, and is as its maker has it again", async () => {
    const { ask, connects } = await home();
    const { trimmed, dips, leaves } = await connects(21.34);
    expect(HardwareMeasuredSchema.parse((await ask({ action: "measure", reading: "surface" })).result).value).toBe(21.34);
    const first = HardwareCorrectedSchema.parse((await ask({ action: "correct", reading: "surface", shows: 18.6 })).result);
    expect(first).toMatchObject({ measured: 21.34, correction: -2.7 });
    expect(trimmed()).toBe(-2.7);
    // What is in force counts: by the same thermometer nothing more is added.
    expect((await ask({ action: "correct", reading: "surface", shows: 18.6 })).result["correction"]).toBe(-2.7);
    expect(dips()).toEqual(["dip", "dip", "dip"]);
    // Too much is said, and changes nothing.
    expect(await ask({ action: "correct", reading: "surface", shows: 10 })).toMatchObject(refusal("error.home.tooFar"));
    expect(trimmed()).toBe(-2.7);
    expect((await ask({ action: "correct", reading: "surface", shows: null })).result["correction"]).toBe(0);
    expect(trimmed()).toBe(0);
    expect(await ask({ action: "correct", reading: "over_it", shows: 40 })).toMatchObject(refusal("error.home.notCorrected"));
    expect(await ask({ action: "measure", reading: "depth" })).toMatchObject(refusal("error.rules.noReading"));
    leaves();
    await waitFor(async () => (await ask({ action: "settings" })).result["connected"] === false);
    expect(await ask({ action: "correct", reading: "surface", shows: 20 })).toMatchObject(refusal("error.home.away"));
  });

  it("is measured while its room is looked at on another device's lit screen, of what that may show", async () => {
    const { ask, adds, connects, directory } = await home();
    await adds("panel", "Panel", PANEL);
    await ask({ action: "room", room: "Garden" });
    // What was heard a moment ago is not measured again.
    const { dips, leaves } = await connects(21, "done", false);
    const { client } = await programOf(directory, "panel");
    let count = 0;
    const looks = async (light: string, home?: readonly object[]) =>
      expect(
        await client.request(
          "device",
          { action: "seen", things: [], light, ...(home === undefined ? {} : { home }) } as never,
          `looks-${String((count += 1))}`,
        ),
      ).toMatchObject({ ok: true });
    // Nobody has let it show anything of the home yet.
    await looks("lit", [{ room: "Garden" }]);
    expect((await ask({ action: "screen", screen: "panel", on: true })).ok).toBe(true);
    await looks("lit", [{ room: "Garden", reading: "humidity" }]);
    await looks("dimmed", [{ room: "Garden" }]);
    expect((await ask({ action: "settings" })).ok).toBe(true);
    expect(dips()).toEqual([]);
    await looks("lit", [{ room: "Garden" }]);
    await waitFor(() => dips().length === 1);
    await looks("lit");
    leaves();
  });

  it("corrects nothing by a measurement that failed", async () => {
    const { ask, connects } = await home();
    const { trimmed, leaves } = await connects(21, "failed");
    expect(await ask({ action: "correct", reading: "surface", shows: 20 })).toMatchObject(refusal("error.home.notMeasured"));
    expect(trimmed()).toBe(0);
    leaves();
  });
});
