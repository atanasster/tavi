import { sha256Hex } from "@tavi/node-kit";
import { type MadeDevice, manifestOf, manifestText, waitFor } from "@tavi/test-support";
import { describe, expect, it, vi } from "vitest";

import { connectToDevice } from "../../src/features/device/endpoint-client.js";
import { namedDeviceFolder } from "../../src/features/device/named.js";
import { homeWith, programOf, running } from "../support/device-calls.js";
import { passesOn } from "../support/passing-chats.js";
import { SCREEN } from "../support/shared-home.js";

const BUTTON_BOX: MadeDevice = {
  device: { model: "button-box" },
  channel: "none",
  capabilities: { inputs: [{ id: "red" }] },
  suggests: [
    { on: "red", do: "stop", to: "mover" },
    { on: "red", do: "say", to: "speaker" },
    { on: "nothing", do: "stop" },
    { on: "red", do: "stop", to: "sensor" },
    { on: "red", do: "stop", to: "mover" },
  ],
};
const BOX = manifestOf(BUTTON_BOX);
const SPEAKS = { channel: "speech", capabilities: { speaks: { rateHz: 16_000, duplex: "half" } } } as const satisfies MadeDevice;
const SPEAKER: MadeDevice = {
  device: { model: "hall" },
  ...SPEAKS,
};
const HALL = manifestOf(SPEAKER);
/** That one, with a screen. */
const SHOWS = manifestOf({ ...SPEAKER, capabilities: { ...SPEAKS.capabilities, shows: SCREEN } });
const ROVER = manifestOf({
  device: { model: "rover" },
  channel: "none",
  tools: [
    {
      name: "drive",
      description: "Drives forward.",
      inputSchema: { type: "object", properties: {} },
      exec: { class: "move", maxMs: 5_000 },
    },
    {
      name: "level",
      description: "How level it stands.",
      inputSchema: { type: "object", properties: {} },
      exec: { class: "read" },
    },
    { name: "stop", description: "Stops the wheels.", inputSchema: { type: "object", properties: {} }, exec: { class: "gesture" } },
  ],
});

describe("the devices that a device may reach", () => {
  it("are told to it as a person lets it reach them, and no other is", async () => {
    const home = await homeWith(
      "box",
      "Box",
      manifestOf({ ...BUTTON_BOX, channel: SPEAKS.channel, capabilities: { ...BUTTON_BOX.capabilities, ...SPEAKS.capabilities } }),
      () => ({}),
      (requests) => passesOn(requests),
    );
    await home.adds("hall", "Hall", HALL);
    await home.adds("rover", "Rover", ROVER);
    const { peers: told } = await programOf(home.directory, "box");
    const now = async (peers: readonly unknown[]) => await waitFor(() => JSON.stringify(told().at(-1)) === JSON.stringify(peers));
    const person = async (payload: object) => expect(await home.terminal.ask("hardware", payload)).toMatchObject({ ok: true });
    await now([]);

    await person({ action: "permit", id: "hall", who: "device:box", can: ["see", "read", "operate"] });
    const hall = { handle: "hall", kind: "speaker", takes: ["read", "say"] };
    await now([hall]);
    // What a rule does there and nothing else.
    await person({
      action: "add-rule",
      id: "box",
      rule: { when: { kind: "button.pressed", button: "red" }, does: { do: "stop", device: "rover" } },
    });
    const rover = { handle: "rover", kind: "mover", takes: ["stop"] };
    await now([hall, rover]);
    // Its wheels stop where it likes: a person is asked of a gesture each time, whatever was let.
    await person({ action: "permit", id: "rover", who: "device:box", can: ["see", "operate"] });
    await now([hall, { ...rover, takes: ["stop", "level"] }]);
    await person({ action: "permit", id: "rover", who: "device:box", can: [] });
    await person({ action: "permit", id: "hall", who: "device:box", can: [] });
    await now([rover]);
    const chats = async (can: string[]) =>
      expect(
        await home.terminal.ask("chats", {
          action: "permit",
          from: "box",
          to: "hall",
          can,
        }),
      ).toMatchObject({ ok: true });
    await chats(["send", "ask", "wake"]);
    await now([{ ...hall, takes: ["send", "ask"] }, rover]);
    // It has no chat any more, and what was let is no use to it.
    const mute = manifestText({ ...SPEAKER, channel: "none", capabilities: {} });
    await home.runtime.devices.describe("hall", null, mute);
    await home.runtime.devices.approve("hall", null, sha256Hex(mute));
    await now([{ handle: "hall", takes: [] }, rover]);
    await chats([]);
    await now([rover]);
    const [rule] = ((await home.terminal.ask("hardware", { action: "rules", id: "box" })).result as { rules: { id: string }[] }).rules;
    await person({ action: "remove-rule", id: "box", rule: rule?.id });
    await now([]);
    await person({ action: "permit", id: "rover", who: "device:box", can: ["see"] });
    await now([rover]);
    // Which faults it has is all that this one lets it hear.
    await person({ action: "permit", id: "rover", who: "device:box", can: ["faults"] });
    await now([]);
    await person({ action: "permit", id: "rover", who: "device:box", can: ["see"] });
    await now([rover]);
    await home.runtime.devices.remove("rover");
    await now([]);
    expect(JSON.stringify(told())).not.toMatch(/Rover|Hall|operator/u);
  });

  it("are read for one device after another, however many there are to tell", async () => {
    const home = await homeWith("kitchen", "Kitchen", HALL, () => ({}));
    const ids = ["kitchen", "hall", "attic", "cellar", "porch"];
    for (const id of ids.slice(1)) await home.adds(id, id, HALL);
    const { permits } = home.repositories;
    const { list } = permits;
    let [now, most] = [0, 0];
    const asked = new Set<string>();
    const read = vi.spyOn(permits, "list").mockImplementation(async (holder) => {
      if (holder === undefined) return await list.call(permits);
      asked.add(holder.id);
      most = Math.max(most, (now += 1));
      return await list.call(permits, holder).finally(() => (now -= 1));
    });
    running.push(() => read.mockRestore());
    await Promise.all(ids.map(async (id) => await programOf(home.directory, id)));
    await waitFor(() => asked.size === ids.length);
    asked.clear();
    await home.runtime.devices.rename("hall", "The hall");
    await waitFor(() => asked.size === ids.length && now === 0);
    expect(most).toBe(1);
  });

  it("are taken in one after another, however many come back at once", async () => {
    const home = await homeWith("kitchen", "Kitchen", SHOWS, () => ({}));
    const ids = ["kitchen", "hall", "attic", "cellar", "porch"];
    for (const id of ids.slice(1)) await home.adds(id, id, SHOWS);
    const { devices } = home.runtime;
    const { manifests } = devices;
    let [now, most] = [0, 0];
    const read = vi.spyOn(devices, "manifests").mockImplementation(async (id) => {
      most = Math.max(most, (now += 1));
      return await manifests(id).finally(() => (now -= 1));
    });
    running.push(() => read.mockRestore());
    const screens = await Promise.all(ids.map(async (id) => await connectToDevice(namedDeviceFolder(home.directory, id), "display")));
    for (const screen of screens) running.push(() => screen.close());
    const answers = await Promise.all(
      screens.map(async (screen) => await screen.request("device", { action: "display", capabilities: SCREEN }, "display")),
    );
    expect(answers.map(({ ok }) => ok)).toEqual(ids.map(() => true));
    expect(read).toHaveBeenCalled();
    expect(most).toBe(1);
  });

  it("watch nothing once they left while they waited to be taken in", async () => {
    const home = await homeWith("kitchen", "Kitchen", SHOWS, () => ({}));
    for (const id of ["hall", "attic"]) await home.adds(id, id, HALL);
    const { devices, deviceCards } = home.runtime;
    const { manifests } = devices;
    const { promise: held, resolve: letGo } = Promise.withResolvers<void>();
    const read = vi.spyOn(devices, "manifests").mockImplementation(async (id) => {
      if (id === "kitchen") await held;
      return await manifests(id);
    });
    running.push(() => read.mockRestore());
    const [first, leaving, last] = await Promise.all([
      connectToDevice(namedDeviceFolder(home.directory, "kitchen"), "display"),
      connectToDevice(namedDeviceFolder(home.directory, "hall")),
      connectToDevice(namedDeviceFolder(home.directory, "attic")),
    ]);
    running.push(
      () => first.close(),
      () => last.close(),
    );
    const shown = first.request("device", { action: "display", capabilities: SCREEN }, "display");
    await waitFor(() => read.mock.calls.some(([id]) => id === "kitchen"));
    const watched = leaving.request("device", { action: "watch" }, "watch").catch(() => undefined);
    await vi.waitFor(async () => expect((await last.request("device", { action: "status" } as never, "asks")).ok).toBeDefined());
    await leaving.close();
    const waits = last.request("device", { action: "watch" }, "watch");
    letGo();
    expect((await shown).ok).toBe(true);
    expect((await waits).ok).toBe(true);
    await watched;
    expect(deviceCards.watched("attic")).toBe(true);
    expect(deviceCards.watched("hall")).toBe(false);
  });

  it("are told as a person always allows its chat one on a card", async () => {
    const home = await homeWith("kitchen", "Kitchen", HALL, () => ({ device: "hall", tool: "say", input: { text: "Dinner" } }));
    await home.adds("hall", "Hall", HALL);
    const { client, peers } = await programOf(home.directory, "kitchen");
    const permit = { action: "permit", id: "hall", who: "device:kitchen", can: ["see"] };
    expect(await home.terminal.ask("hardware", permit)).toMatchObject({ ok: true });
    const hall = { handle: "hall", kind: "speaker", takes: [] as string[] };
    await waitFor(() => JSON.stringify(peers().at(-1)) === JSON.stringify([hall]));
    const { result } = await client.request("device", { action: "utterance", text: "tell the hall", utteranceId: "one" } as never, "one");
    const { taskId } = result as { readonly taskId: string };
    await home.statusIs(taskId, "waiting");
    await home.approves(taskId, "always");
    await waitFor(() => JSON.stringify(peers().at(-1)) === JSON.stringify([{ ...hall, takes: ["say"] }]));
  });

  it("are offered for what its maker suggests, by their kind", async () => {
    const home = await homeWith(
      "box",
      "Box",
      BOX,
      () => ({}),
      (requests) => passesOn(requests),
    );
    await home.adds("hall", "Hall", HALL);
    await home.adds("rover", "Rover", ROVER);
    // It says how full its battery is and which faults it has, and measures nothing.
    await home.adds(
      "remote",
      "Remote",
      manifestOf({
        device: { model: "remote" },
        channel: "none",
        capabilities: { power: { source: "battery", gauge: true } },
        faults: [{ id: "own", title: "Its own", level: "warn" }],
      }),
    );
    const red = { kind: "button.pressed", button: "red" };
    expect(await home.terminal.ask("hardware", { action: "rules", id: "box" })).toMatchObject({
      ok: true,
      result: {
        rules: [],
        offers: {
          suggested: [
            { when: red, do: "stop", to: "mover", devices: ["rover"] },
            { when: red, do: "say", to: "speaker", devices: ["hall"] },
            { when: red, do: "stop", to: "sensor", devices: [] },
          ],
        },
      },
    });
  });
});
