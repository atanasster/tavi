import { canonicalJson, type DeviceHome, HardwareWatchesSchema, HOME_SHOWS, type HomeSensors } from "@tavi/contracts";
import { sha256Hex } from "@tavi/node-kit";
import { capture, waitFor } from "@tavi/test-support";
import { describe, expect, it, vi } from "vitest";

import { EXIT } from "../../src/cli/exit.js";
import type { ResolvedDataDirectory } from "../../src/cli/store.js";
import { deviceCliCommand } from "../../src/features/device/client.js";
import { type DeviceCliOptions, parseDevice } from "../../src/features/device/parse.js";
import { loadedSensorHub } from "../../src/features/device/sensors.js";
import { readSensorSetting, saveSensorSetting } from "../../src/features/sensor/setting.js";
import { homeWith, programOf } from "../support/device-calls.js";

/** Names that no line of Tavi's knows: what each watches is said by the manifest alone. */
const CELLAR = {
  manifest: 1,
  device: { model: "wet-foot" },
  events: [
    { id: "floor", kind: "safety.water" },
    { id: "hatch", kind: "contact.door" },
    { id: "who", kind: "presence.room" },
  ],
};
const PANEL = {
  manifest: 1,
  device: { model: "panel" },
  capabilities: {
    shows: {
      catalog: ["caption"],
      face: "procedural",
      width: 128,
      height: 128,
      shape: "rect",
      color: "rgb565",
      update: "fast",
      pointer: "none",
      buttons: 0,
      text: { scripts: ["latin"], lines: 6, columns: 16 },
    },
  },
};

describe("a door, an alarm and presence of a device's own, in a home", () => {
  const home = async () => {
    const mine = await homeWith("cellar", "Cellar", CELLAR, () => ({}));
    const { client } = await programOf(mine.directory, "cellar");
    let count = 0;
    const says = async (state: string, on: boolean, by = client) =>
      await by.request(
        "device",
        { action: "sensor", kind: "device.state", eventId: `said-${String((count += 1))}`, data: { state, on } } as never,
        `says-${String(count)}`,
      );
    /** Home's own line, which every chat of the home is told. */
    const line = () => loadedSensorHub(mine.runtime)?.digest();
    const place = async (home: HomeSensors) => {
      const { io } = capture();
      const { revision } = await readSensorSetting(mine.directory, "sensor.home", io);
      expect(await saveSensorSetting(mine.directory, "sensor.home", home, revision, io)).toBe(EXIT.ok);
    };
    return { ...mine, client, says, line, place };
  };

  it("sounds in Home wherever it is, stays an alarm as its device goes, and ends as its sensor says so", async () => {
    const { client, says, line, runtime, directory } = await home();
    const woken = vi.spyOn(runtime.heartbeat, "alarmSounded");
    expect(line()).toBeUndefined();
    expect(await says("floor", false)).toMatchObject({ ok: true, result: { kind: "noted" } });
    // It is dry, which is no news; and who is there is told by a permit of its own.
    expect(await says("who", true)).toMatchObject({ ok: true });
    await waitFor(() => runtime.tools.has("sensors.snapshot"));
    expect(line()).toBeUndefined();
    await says("floor", true);
    await waitFor(() => line() === "Sounding: a water leak alarm.");
    // Everybody's heartbeat looks at once.
    await waitFor(() => woken.mock.calls.length === 1);
    expect(woken).toHaveBeenCalledWith("default");
    await says("hatch", true);
    await waitFor(() => line() === "Sounding: a water leak alarm. A door or window is open.");
    expect(loadedSensorHub(runtime)?.world.presence().state).toBe("unknown");
    client.close();
    const { client: again } = await programOf(directory, "cellar");
    expect(line()).toContain("Sounding: a water leak alarm.");
    await says("hatch", false, again);
    await says("floor", false, again);
    await waitFor(() => line() === undefined);
  });

  it("is not heard from the start until its sensors speak, and is taken out while it sounds only by who knows that", async () => {
    const { says, runtime, line, terminal, directory } = await home();
    const world = () => loadedSensorHub(runtime)?.world.ambient();
    // The owner knows of them by what was approved, before a word of theirs.
    await waitFor(() => runtime.tools.has("sensors.snapshot"));
    expect(world()?.unheard).toEqual([
      { source: "device:cellar/floor", is: "water" },
      { source: "device:cellar/hatch", is: "contact" },
    ]);
    expect(line()).toBeUndefined();
    await says("floor", false);
    await waitFor(() => world()?.unheard.length === 1);
    await says("floor", true);
    await waitFor(() => line() === "Sounding: a water leak alarm.");
    const remove = async (more: object) => await terminal.ask("hardware", { action: "remove", id: "cellar", ...more });
    expect(await remove({})).toMatchObject({ ok: false, error: { code: "CONFLICT", message: expect.stringContaining("floor") as string } });
    // From a terminal, as from a page.
    const taken = async (...more: string[]) => {
      const { io, stderr } = capture();
      const parsed = parseDevice(["remove", "cellar", ...more]) as { readonly device: DeviceCliOptions };
      const code = await deviceCliCommand({ ...parsed.device, dataDirectory: directory } as ResolvedDataDirectory<DeviceCliOptions>, io);
      return { isDone: code === EXIT.ok, err: stderr() };
    };
    expect(await taken()).toMatchObject({ isDone: false, err: expect.stringContaining("floor") as string });
    expect(await taken("--sounding")).toEqual({ isDone: true, err: "" });
    await waitFor(() => line() === undefined);
    expect(world()?.unheard).toEqual([]);
  });

  it("has a room and a name from a page, by which it is told, and never tells there who is in", async () => {
    const { says, terminal, line } = await home();
    const ask = async (payload: object) => {
      const { ok, result } = await terminal.ask("hardware", { id: "cellar", ...payload });
      expect(ok).toBe(true);
      return HardwareWatchesSchema.parse(result);
    };
    await says("floor", false);
    await says("who", true);
    const looked = await ask({ action: "watches" });
    expect(looked).toMatchObject({ rooms: [], reads: true });
    expect(looked.watches).toEqual([
      { board: null, id: "floor", is: "water", said: { on: false, lost: false, since: expect.any(String), heard: expect.any(String) } },
      { board: null, id: "hatch", is: "door" },
      { board: null, id: "who", is: "presence" },
    ]);
    await ask({ action: "place", sensor: "floor", room: "Kitchen", name: "Under the sink" });
    const { watches, rooms } = await ask({ action: "place", sensor: "hatch", room: "Kitchen", is: "window" });
    expect(rooms).toEqual(["Kitchen"]);
    expect(watches).toMatchObject([
      { is: "water", room: "Kitchen", name: "Under the sink", said: { on: false } },
      { is: "window", room: "Kitchen" },
      { is: "presence" },
    ]);
    await says("floor", true);
    await waitFor(() => line()?.includes("a water leak alarm") === true);
    const refused = await terminal.ask("hardware", { action: "remove", id: "cellar" });
    expect(refused).toMatchObject({ ok: false, error: { code: "CONFLICT", details: { sounding: "Under the sink, Kitchen" } } });
  });

  it("ends with what its device was before it was made of boards", async () => {
    const { says, line, runtime } = await home();
    await says("floor", true);
    await waitFor(() => line() === "Sounding: a water leak alarm.");
    await runtime.devices.admit("cellar", "ear", "a".repeat(64));
    await waitFor(() => line() === undefined);
    expect(loadedSensorHub(runtime)?.world.ambient().unheard).toEqual([]);
  });

  it("does not end by the word of new firmware, which may have made a door of the leak sensor, before that is known", async () => {
    const { says, line, directory, runtime } = await home();
    await says("floor", true);
    await waitFor(() => line() === "Sounding: a water leak alarm.");
    const next = canonicalJson({ ...CELLAR, events: [{ id: "floor", kind: "contact.door" }] });
    const { client } = await programOf(directory, "cellar", undefined, sha256Hex(next));
    expect(await says("floor", false, client)).toMatchObject({ ok: false, error: { code: "NOT_AUTHORIZED" } });
    await runtime.devices.describe("cellar", null, next);
    expect(await says("floor", false, client)).toMatchObject({ ok: false });
    expect(line()).toBe("Sounding: a water leak alarm.");
  });

  it("is on a screen that shows alarms once it has a place, and one whose sensor was never heard is not said to be fine", async () => {
    const { directory, says, adds, runtime, place } = await home();
    await adds("panel", "Panel", PANEL);
    await runtime.devices.show("panel", { always: HOME_SHOWS.filter((kind) => kind !== "presence-day") });
    const { client } = await programOf(directory, "panel");
    const homes: DeviceHome[] = [];
    client.onEvent(({ event }) => {
      if ((event as { kind: string }).kind === "device.home") homes.push(event as never as DeviceHome);
    });
    await place({
      rooms: [{ name: "Cellar" }],
      sensors: [
        { sensor: "device:cellar/floor", is: "water", room: "Cellar", name: "Under the boiler" },
        { sensor: "device:cellar/hatch", is: "window", room: "Cellar" },
        { sensor: "device:cellar/who", is: "presence", room: "Cellar" },
      ],
    });
    await waitFor(() => homes.at(-1)?.alarms.length === 1);
    expect(homes.at(-1)).toMatchObject({
      doors: [{ name: "Cellar", window: true, open: false, lost: 0 }],
      alarms: [{ name: "Under the boiler", is: "water", state: "lost", heard: 0 }],
    });
    await says("floor", true);
    await waitFor(() => homes.at(-1)?.alarms[0]?.state === "alarm");
    await says("floor", false);
    await waitFor(() => homes.at(-1)?.alarms[0]?.state === "fine");
    await says("who", true);
    await waitFor(() => homes.at(-1)?.rooms[0]?.who === "somebody");
    await runtime.devices.remove("cellar");
    await waitFor(() => homes.at(-1)?.alarms[0]?.state === "lost");
    expect(homes.at(-1)?.alarms[0]).toMatchObject({ heard: 0 });
  });
});
