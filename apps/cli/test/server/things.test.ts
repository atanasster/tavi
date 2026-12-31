import type { Home, ThingsList, ThingsSet } from "@tavi/contracts";
import { capture, fakeLamp, fakePlug, fakeSwitch, fakeThings, temporaryDirectories, waitFor } from "@tavi/test-support";
import { afterEach, describe, expect, it } from "vitest";

import { EXIT } from "../../src/cli/exit.js";
import { THINGS_POWER_TOOL_ID, THINGS_SET_TOOL_ID, THINGS_TOOL_ID } from "../../src/features/things/ids.js";
import { main } from "../../src/main.js";
import { homeWith, PANEL, usesTool } from "../support/device-calls.js";
import { householdOf, SAM, withSam } from "../support/household.js";
import { DEVICE, sharedHomeOf } from "../support/shared-home.js";

/** Lights and plugs that others made, switched by a real owner through a way in with no radio behind it. */

const directories = temporaryDirectories({ prefix: "tavi-things-" });
const running: (() => unknown)[] = [];
afterEach(async () => {
  for (const stop of running.splice(0).reverse()) await stop();
  directories.cleanup();
});

const ID = (n: number): string => `fake:home/${String(n)}`;
const fakes = () =>
  fakeThings("fake:home", [
    fakeLamp(ID(1)),
    fakeLamp(ID(2)),
    fakeSwitch(ID(3)),
    fakeLamp(ID(4)),
    fakePlug(ID(5)),
    fakePlug(ID(6)),
    fakePlug(ID(7)),
  ]);
type Ask = (payload: Record<string, unknown>) => Promise<unknown>;
/** Four lamps in two rooms, a kettle whose use nobody said, a heater and a fridge. */
const places = async (ask: Ask): Promise<void> => {
  await waitFor(async () => ((await ask({ action: "list" })) as ThingsList).things.length === 7);
  for (const [id, more] of [
    [1, { room: "Living room", name: "floor lamp" }],
    [2, { room: "Living room", name: "shelf" }],
    [3, { room: "Living room", name: "ceiling" }],
    [4, { room: "Bedroom", name: "bedside" }],
    [5, { room: "Kitchen", name: "kettle" }],
    [6, { room: "Living room", name: "radiator", holds: "heater" }],
    [7, { room: "Kitchen", name: "fridge", holds: "alwaysOn" }],
  ] as const)
    await ask({ action: "change", id: ID(id), ...more });
};
const answered = async (
  asked: Promise<{ readonly ok: boolean; readonly result?: unknown; readonly error?: unknown }>,
): Promise<unknown> => {
  const answer = await asked;
  if (!answer.ok) throw new Error(JSON.stringify(answer.error));
  return answer.result;
};

describe("the lights and plugs of a home, in a chat of its admin", () => {
  const home = async (next: () => object, tool: string = THINGS_SET_TOOL_ID) => {
    const fake = fakes();
    const mine = await homeWith("hall", "Hall", PANEL, next, (requests, says) => usesTool(requests, tool, says), undefined, undefined, {
      thingProviders: [fake.provider],
    });
    const ask: Ask = async (payload) => await answered(mine.terminal.ask("things", payload));
    await places(ask);
    /** What the model was told of its last call. */
    const told = (): string => JSON.stringify(mine.requests.at(-1)?.messages.findLast(({ role }) => role === "tool"));
    const on = async (): Promise<readonly number[]> => {
      const { things } = (await ask({ action: "list" })) as ThingsList;
      return things.flatMap(({ id, has }) =>
        has.some(({ trait, value }) => trait === "onOff" && value === true) ? [Number(id.slice(10))] : [],
      );
    };
    return { ...mine, fake, ask, told, on };
  };

  it("turns off the lights of one room together, and says which did not answer", async () => {
    const { asks, fake, statusIs, told, on } = await home(() => ({ room: "the living room", trait: "onOff", value: false }));
    fake.silent.add(ID(2));
    await statusIs(await asks("lights-off"), "completed");
    // In one call to all three, with nobody asked, and nothing of the other room or of its plugs.
    expect(fake.sent).toEqual([{ to: [ID(1), ID(2), ID(3)], trait: "onOff", value: false }]);
    expect(told()).toContain("floor lamp");
    expect(told()).toMatch(/didNotAnswer[^\]]*shelf/);
    expect(await on()).toEqual([2, 4, 5, 6, 7]);
  });

  it("asks once about a plug nobody said the use of, and no more after always, on or off", async () => {
    let value = false;
    const { approves, asks, fake, statusIs } = await home(() => ({ thing: "kettle", trait: "onOff", value }));
    const chat = await asks("kettle-off");
    await statusIs(chat, "waiting");
    expect(fake.sent).toEqual([]);
    await approves(chat, "always");
    await statusIs(chat, "completed");
    value = true;
    await statusIs(await asks("kettle-on"), "completed");
    expect(fake.sent.map((sent) => [sent.to, sent.value])).toEqual([
      [[ID(5)], false],
      [[ID(5)], true],
    ]);
  });

  it("asks every time before it turns a heater on, and never to turn it off", async () => {
    let value = false;
    const { approves, asks, fake, statusIs } = await home(() => ({ thing: "radiator", trait: "onOff", value }));
    await statusIs(await asks("heater-off"), "completed");
    value = true;
    for (const key of ["heater-on", "heater-on-again"]) {
      const chat = await asks(key);
      await statusIs(chat, "waiting");
      await approves(chat, "once");
      await statusIs(chat, "completed");
    }
    expect(fake.sent.map((sent) => sent.value)).toEqual([false, true, true]);
  });

  it("refuses what was approved of a plug that is said to hold something else since", async () => {
    const { approves, ask, asks, fake, statusIs, told } = await home(() => ({ thing: "kettle", trait: "onOff", value: true }));
    const chat = await asks("kettle-on");
    await statusIs(chat, "waiting");
    await ask({ action: "change", id: ID(5), holds: "pump" });
    await approves(chat, "once");
    await statusIs(chat, "completed");
    expect(fake.sent).toEqual([]);
    expect(told()).toContain("call it again to ask");
  });

  it("puts back what the chat changed last", async () => {
    let next: object = { room: "Living room", trait: "level", value: 20 };
    const { asks, fake, statusIs, told } = await home(() => next);
    const chat = await asks("dim");
    await statusIs(chat, "completed");
    expect(told()).toMatch(/cannotDoThat[^\]]*ceiling/);
    next = { undo: true };
    await asks("undo", chat, "Undo that.");
    await waitFor(() => fake.sent.length === 2);
    expect(fake.sent.map(({ to, trait, value }) => [to, trait, value])).toEqual([
      [[ID(1), ID(2)], "level", 51],
      [[ID(1), ID(2)], "level", 254],
    ]);
  });

  it("says what is on and what each draws, by room", async () => {
    const { asks, statusIs, told } = await home(() => ({ room: "kitchen" }), THINGS_TOOL_ID);
    await statusIs(await asks("what-is-on"), "completed");
    for (const said of ["kettle", "fridge", "alwaysOn", "watts"]) expect(told()).toContain(said);
    expect(told()).not.toContain("floor lamp");
  });
});

describe("the lights and plugs of a home, by a device in one of its rooms", () => {
  const home = async (accounts: boolean, own = false) => {
    const fake = fakes();
    const options = { thingProviders: [fake.provider] };
    const mine = await sharedHomeOf(directories.create(), running, accounts, options, undefined, own);
    await places(async (payload) => await mine.ask("things", payload));
    await mine.runtime.devices.place(DEVICE, "Living room");
    await mine.letIn();
    return { ...mine, fake, last: () => mine.told.at(-1) ?? "" };
  };

  it("turns off the lights of the room it stands in, for anybody", async () => {
    const { fake, say } = await home(true);
    expect(await say("Lights off", [THINGS_SET_TOOL_ID, { trait: "onOff", value: false }])).toMatchObject({ status: "completed" });
    expect(fake.sent.map(({ to }) => to)).toEqual([[ID(1), ID(2), ID(3)]]);
  });

  it("changes nothing that somebody has to be asked about, nor the whole home, where others have accounts", async () => {
    const { fake, last, say } = await home(true);
    for (const [words, input] of [
      ["Heater on", { thing: "radiator", trait: "onOff", value: true }],
      ["Kettle on", { thing: "kettle", trait: "onOff", value: true }],
      ["Fridge off", { thing: "fridge", trait: "onOff", value: false }],
      ["Everything off", { room: "all", trait: "onOff", value: false }],
    ] as const) {
      expect((await say(words, [THINGS_SET_TOOL_ID, input])).status, words).toBe("completed");
      expect(last(), words).toContain("from their own chat");
    }
    expect(fake.sent).toEqual([]);
  });

  it.each([
    ["of its own", false],
    ["that is this computer's speaker", true],
  ])("tells what is on there, and not what it draws, by a device %s", async (_which, own) => {
    const { last, say } = await home(true, own);
    await say("What is on?", [THINGS_TOOL_ID, {}]);
    expect(last()).toContain("floor lamp");
    expect(last()).toContain("radiator");
    expect(last()).not.toContain("watts");
  });

  it("switches in a member's chat what nobody is asked about, and nothing that is an admin's", async () => {
    const { fake, last, runtime, say, told } = await home(true);
    await runtime.devices.belongs(DEVICE, SAM);
    await say("What is on?", [THINGS_TOOL_ID, {}]);
    expect(last()).toContain("floor lamp");
    expect(last()).not.toContain("watts");
    await say("Make it dark in here", [THINGS_SET_TOOL_ID, { trait: "onOff", value: false }]);
    expect(fake.sent.map(({ to }) => to)).toEqual([[ID(1), ID(2), ID(3)]]);
    for (const [words, input] of [
      ["Heater on", { thing: "radiator", trait: "onOff", value: true }],
      ["Everything off", { room: "all", trait: "onOff", value: false }],
    ] as const) {
      await say(words, [THINGS_SET_TOOL_ID, input]);
      expect(last(), words).toContain("from their own chat");
    }
    const before = told.length;
    await say("How much power?", [THINGS_POWER_TOOL_ID, {}]);
    expect(told.slice(before).join("\n")).toContain("are for its admins to use");
    expect(fake.sent).toHaveLength(1);
  });

  it("switches nothing in one person's room for anybody but them, wherever the device stands", async () => {
    const { ask, fake, last, runtime, say } = await home(true);
    await ask("things", { action: "room", room: "Bedroom", whose: "sam" });
    const off = [THINGS_SET_TOOL_ID, { room: "Bedroom", trait: "onOff", value: false }] as const;
    await say("Bedroom off", off);
    expect(last()).toContain("the home has no room");
    await say("What is on?", [THINGS_TOOL_ID, {}]);
    expect(last()).not.toContain("bedside");
    await runtime.devices.place(DEVICE, "Bedroom");
    await say("Lights off here", [THINGS_SET_TOOL_ID, { trait: "onOff", value: false }]);
    expect(last()).toContain("which room?");
    expect(fake.sent).toEqual([]);
    await runtime.devices.belongs(DEVICE, SAM);
    await say("My lights off", [THINGS_SET_TOOL_ID, { trait: "onOff", value: false }]);
    expect(fake.sent.map(({ to }) => to)).toEqual([[ID(4)]]);
  });
});

describe("tavi home", () => {
  it("lists what waits for a room, names it, switches it and puts it back", async () => {
    const fake = fakes();
    const mine = await sharedHomeOf(directories.create(), running, false, { thingProviders: [fake.provider] });
    const tavi = async (...argv: string[]) => {
      const io = capture();
      const code = await main(["home", ...argv, "--data-dir", mine.directory], { io: io.io });
      return { code, out: io.out(), err: io.err() };
    };
    await waitFor(async () => (await tavi()).out.includes(ID(7)));
    expect((await tavi()).out).toContain("Waiting for a room");
    expect(await tavi("place", ID(1), "--room", "Living room", "--name", "floor lamp")).toMatchObject({ code: EXIT.ok });
    expect(await tavi("place", ID(5), "--room", "Living room", "--name", "kettle", "--holds", "other")).toMatchObject({ code: EXIT.ok });
    expect((await tavi("--room", "living room")).out).toBe(
      `Living room\n  floor lamp (light): on, 100%, 2700 K  ${ID(1)}\n  kettle (plug, holds other): on, 8 W, 1.5 kWh  ${ID(5)}\n`,
    );
    expect((await tavi("power")).out).toContain("  kettle: 8 W now\nSome are not remembered");
    expect(await tavi("place", ID(5), "--remember", "month")).toMatchObject({ code: EXIT.ok });
    // Taken from then on: what it counted before that is nobody's.
    expect((await tavi("power")).out).toBe(
      "All of them: 8 W now; 0.00 kWh today; still learning\nLiving room: 8 W now; 0.00 kWh today; still learning\n" +
        "  kettle: 8 W now; 0.00 kWh today; still learning\n",
    );
    expect(await tavi("set", "floor lamp", "--level", "40")).toEqual({ code: EXIT.ok, out: "floor lamp: done\n", err: "" });
    expect(await tavi("off", "--room", "living room")).toMatchObject({ code: EXIT.ok, out: "floor lamp: done\n" });
    expect(await tavi("undo")).toMatchObject({ code: EXIT.ok, out: "floor lamp: done\n" });
    fake.silent.add(ID(5));
    expect(await tavi("off", "kettle")).toMatchObject({ code: EXIT.taskFailed, out: "kettle: did not answer\n" });
    expect(await tavi("off", "toaster")).toMatchObject({ code: EXIT.usage });
    expect((await tavi("list", "--format", "json")).out).toContain('"trait": "level"');
    const kept = (await mine.repositories.workspaceSettings.get("default")).settings.home as Home;
    expect(kept.things.map(({ id, holds }) => [id, holds])).toEqual([
      [ID(1), undefined],
      [ID(5), "other"],
    ]);
  });

  it("gives a member's page what is theirs too, to read and to switch, and the rest to admins", async () => {
    const fake = fakes();
    const mine = await householdOf(directories.create(), running, { prepare: withSam, runtime: { thingProviders: [fake.provider] } });
    const [admin, sam] = [await mine.signIn("Laptop"), await mine.join("Sam")];
    const asAdmin: Ask = async (payload) => await answered(mine.bridge.ask("things", payload, admin.caller));
    await places(asAdmin);
    await asAdmin({ action: "room", room: "Bedroom", whose: "operator" });
    const { rooms, things } = (await answered(mine.bridge.ask("things", { action: "list" }, sam.caller))) as ThingsList;
    expect(rooms).toEqual([{ name: "Living room" }, { name: "Kitchen" }]);
    expect(things.map(({ name }) => name)).toEqual(["floor lamp", "shelf", "ceiling", "kettle", "radiator", "fridge"]);
    const set = { action: "set", trait: "onOff", value: false };
    expect(await mine.bridge.ask("things", { ...set, id: ID(1) }, sam.caller)).toMatchObject({ ok: true });
    expect(await mine.bridge.ask("things", { action: "undo" }, sam.caller)).toMatchObject({ ok: true });
    const sent = fake.sent.length;
    for (const payload of [
      { ...set, id: ID(5) },
      { ...set, room: "all" },
      { action: "change", id: ID(1), room: "Hall" },
      { action: "room", room: "Bedroom", whose: SAM },
      { action: "power" },
      { action: "remove", id: ID(1) },
    ])
      expect(await mine.bridge.ask("things", payload, sam.caller), JSON.stringify(payload)).toMatchObject({
        ok: false,
        error: { code: "NOT_AUTHORIZED" },
      });
    expect(await mine.bridge.ask("things", { ...set, id: ID(4) }, sam.caller)).toMatchObject({ ok: false });
    expect(fake.sent).toHaveLength(sent);
  });

  it("says in a person's words what cannot be done", async () => {
    const mine = await sharedHomeOf(directories.create(), running, false, { thingProviders: [fakes().provider] });
    await expect(mine.ask("things", { action: "undo" })).rejects.toThrow("error.home.nothingToUndo");
    await expect(mine.ask("things", { action: "change", id: ID(1), holds: "heater", room: "Hall" })).rejects.toThrow("error.home.notPlug");
    const set = (await mine
      .ask("things", { action: "set", id: ID(1), trait: "onOff", value: false })
      .catch((error: unknown) => String(error))) as ThingsSet | string;
    // One that is in no home yet is not switched.
    expect(set).toContain("error.home.noThing");
  });
});
