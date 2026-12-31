import { DEVICE_BUTTONS_MAX, freeDeviceHandle, type NewDevice, UNITS_WAITING_MAX } from "@tavi/contracts";
import { afterEach, describe, expect, it } from "vitest";

import { SqliteStore } from "../src/persistence/store.js";

const stores: SqliteStore[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});

const registry = () => {
  const store = new SqliteStore({ databasePath: ":memory:", inMemory: true });
  stores.push(store);
  return store.asPort().repositories.devices;
};
const AT = "2026-03-01T01:00:00.000Z";
const LATER = "2026-03-02T01:00:00.000Z";
const device = (id: string, name = id): NewDevice => ({
  id,
  handle: freeDeviceHandle(id, []),
  name,
  area: null,
  about: null,
  approves: false,
});
const digest = (letter: string): string => letter.repeat(64);

describe("the registry of devices", () => {
  it("keeps each device as it was added, and what is changed of it", async () => {
    const devices = registry();
    await devices.add(device("Hall_1", "Hall"), AT);
    await devices.add(device("kitchen", "Кухня"), LATER);
    await devices.change("Hall_1", { name: "The hall", area: "Hall", about: "Watches the coats.", handle: "hall", approves: true });
    await devices.change("Hall_1", {
      language: "bg",
      voice: "ivan",
      voiceCore: ["reminders.list"],
      shows: ["doors", "co2"],
      showsAsked: ["presence"],
    });
    await devices.change("Hall_1", { keepsSaid: false, missedAfterDays: null });
    expect(await devices.list()).toEqual([
      {
        id: "Hall_1",
        handle: "hall",
        name: "The hall",
        area: "Hall",
        about: "Watches the coats.",
        approves: true,
        belongsTo: null,
        keepsSaid: false,
        keepsFaults: "month",
        missedAfterDays: null,
        language: "bg",
        voice: "ivan",
        voiceCore: ["reminders.list"],
        shows: ["doors", "co2"],
        showsAsked: ["presence"],
        addedAt: AT,
        parts: [],
        manifests: [],
        buttons: [],
      },
      {
        id: "kitchen",
        handle: "kitchen",
        name: "Кухня",
        area: null,
        about: null,
        approves: false,
        belongsTo: null,
        keepsSaid: true,
        keepsFaults: "month",
        missedAfterDays: 14,
        language: null,
        voice: null,
        voiceCore: null,
        shows: [],
        showsAsked: [],
        addedAt: LATER,
        parts: [],
        manifests: [],
        buttons: [],
      },
    ]);
    expect((await devices.remove("Hall_1", AT)).name).toBe("The hall");
    expect(await devices.get("Hall_1")).toBeUndefined();
    await expect(async () => await devices.change("Hall_1", { name: "x" })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("holds no two with one id, handle or name, whatever their case", async () => {
    const devices = registry();
    await devices.add(device("kitchen", "Кухня"), AT);
    await expect(async () => await devices.add({ ...device("KITCHEN", "x"), handle: "other" }, AT)).rejects.toThrow("the id");
    await expect(async () => await devices.add(device("other", "КУХНЯ"), AT)).rejects.toThrow("the name");
    await expect(async () => await devices.add({ ...device("other"), handle: "kitchen" }, AT)).rejects.toThrow("the handle");
    expect(await devices.list()).toHaveLength(1);
  });

  it("knows a board by the digest of its token, until it is replaced, taken out, or its device is", async () => {
    const devices = registry();
    await devices.add(device("greenhouse"), AT);
    const part = { deviceId: "greenhouse", unitId: null, now: AT };
    await devices.putPart({ ...part, part: "ear", tokenSha256: digest("a") });
    const both = await devices.putPart({ ...part, part: "eye", tokenSha256: digest("b") });
    expect(both.parts.map((one) => one.part)).toEqual(["ear", "eye"]);
    expect(JSON.stringify(both)).not.toContain(digest("a"));
    expect(await devices.partByToken(digest("a"))).toEqual({ deviceId: "greenhouse", part: "ear" });
    await devices.seen("greenhouse", "ear", LATER);
    expect((await devices.get("greenhouse"))?.parts[0]?.seenAt).toBe(LATER);

    await devices.putPart({ ...part, part: "ear", tokenSha256: digest("c") });
    expect(await devices.partByToken(digest("a"))).toBeUndefined();
    await devices.removePart("greenhouse", "ear", AT);
    expect(await devices.partByToken(digest("c"))).toBeUndefined();
    await devices.remove("greenhouse", AT);
    expect(await devices.partByToken(digest("b"))).toBeUndefined();
    await expect(async () => await devices.putPart({ ...part, part: "ear", tokenSha256: "short" })).rejects.toMatchObject({
      code: "INVALID_INPUT",
    });
  });

  it("knows a board on a cable by its port, which no two have", async () => {
    const devices = registry();
    await devices.add(device("greenhouse"), AT);
    await devices.add(device("hall"), AT);
    const [first, second] = ["/dev/ttyACM0", "/dev/ttyACM1"].map((port) => ({ port, baud: 115_200 }));
    const uno = { deviceId: "greenhouse", part: "uno", unitId: null, now: AT, cable: first };
    const { parts } = await devices.putPart({ ...uno, tokenSha256: digest("a") });
    expect(parts).toEqual([{ part: "uno", unitId: null, addedAt: AT, seenAt: null, goneAt: null, cable: first }]);
    await expect(async () => await devices.putPart({ ...uno, deviceId: "hall", tokenSha256: digest("b") })).rejects.toThrow(
      "greenhouse/uno is on /dev/ttyACM0 already",
    );
    // It moves, and what it was on is free.
    await devices.putPart({ ...uno, cable: second, tokenSha256: digest("c") });
    await devices.putPart({ ...uno, deviceId: "hall", tokenSha256: digest("d") });
    expect((await devices.list()).map((one) => one.parts[0]?.cable)).toEqual([second, first]);
    // One that dials in has no port, whatever was called so before.
    const dials = await devices.putPart({ ...uno, cable: undefined, tokenSha256: digest("e") });
    expect(dials.parts[0]?.cable).toBeNull();
    for (const port of ["/etc/passwd", "/dev/../etc/passwd", "/dev/tty\nACM0", "ttyACM0"])
      await expect(
        async () => await devices.putPart({ ...uno, cable: { port, baud: 9_600 }, tokenSha256: digest("f") }),
        port,
      ).rejects.toMatchObject({ code: "INVALID_INPUT" });
  });

  it("keeps the approved manifest in force while a changed one waits, and forgets that one when the old one is back", async () => {
    const devices = registry();
    await devices.add(device("greenhouse"), AT);
    const manifest = { deviceId: "greenhouse", part: null, now: AT };
    expect(await devices.takeManifest({ ...manifest, digest: digest("a") })).toBeUndefined();
    expect((await devices.takeManifest({ ...manifest, digest: digest("a"), text: "{a}" }))?.manifests).toEqual([
      { part: null, approved: null, waiting: { digest: digest("a"), at: AT } },
    ]);
    await devices.approveManifest({ ...manifest, digest: digest("a"), now: LATER });
    const changed = await devices.takeManifest({ ...manifest, digest: digest("b"), text: "{b}" });
    expect(changed?.manifests).toEqual([
      { part: null, approved: { digest: digest("a"), at: LATER }, waiting: { digest: digest("b"), at: AT } },
    ]);
    expect(await devices.manifests("greenhouse")).toEqual([{ part: null, approved: "{a}", waiting: "{b}" }]);
    await expect(async () => await devices.approveManifest({ ...manifest, digest: digest("c") })).rejects.toMatchObject({
      code: "CONFLICT",
    });
    // Its firmware was put back.
    expect((await devices.takeManifest({ ...manifest, digest: digest("a") }))?.manifests).toEqual([
      { part: null, approved: { digest: digest("a"), at: LATER }, waiting: null },
    ]);
  });

  it("knows the manifest of a unit whose model it has seen, and asks a person about each", async () => {
    const devices = registry();
    await devices.add(device("hall"), AT);
    await devices.add(device("attic"), AT);
    await devices.takeManifest({ deviceId: "hall", part: null, digest: digest("a"), text: "{a}", now: AT });
    await devices.approveManifest({ deviceId: "hall", part: null, digest: digest("a"), now: AT });
    const other = await devices.takeManifest({ deviceId: "attic", part: null, digest: digest("a"), now: LATER });
    expect(other?.manifests).toEqual([{ part: null, approved: null, waiting: { digest: digest("a"), at: LATER } }]);
    expect(await devices.manifests("attic")).toEqual([{ part: null, approved: null, waiting: "{a}" }]);
  });

  it("gives a board that takes another's place what was approved of it, and drops both with the board", async () => {
    const devices = registry();
    await devices.add(device("greenhouse"), AT);
    const board = { deviceId: "greenhouse", unitId: null, now: AT };
    await devices.putPart({ ...board, part: "ear", tokenSha256: digest("a") });
    await devices.takeManifest({ deviceId: "greenhouse", part: "ear", digest: digest("d"), text: "{d}", now: AT });
    await devices.approveManifest({ deviceId: "greenhouse", part: "ear", digest: digest("d"), now: AT });
    const replaced = await devices.putPart({ ...board, part: "ear-2", tokenSha256: digest("b"), replaces: "ear" });
    expect(replaced.parts.map(({ part }) => part)).toEqual(["ear-2"]);
    expect(replaced.manifests).toEqual([{ part: "ear-2", approved: { digest: digest("d"), at: AT }, waiting: null }]);
    expect(await devices.partByToken(digest("a"))).toBeUndefined();
    expect((await devices.removePart("greenhouse", "ear-2", AT)).manifests).toEqual([]);
  });

  it("keeps what each button asks until it is given another question, or none", async () => {
    const devices = registry();
    await devices.add(device("hall"), AT);
    const top = { button: "top", say: "What is next?", lang: null, on: "hold" } as const;
    const side = { button: "side", say: "Колко е часът?", lang: "bg", on: "tap" } as const;
    await devices.setButton("hall", top);
    expect((await devices.setButton("hall", side)).buttons).toEqual([side, top]);
    expect((await devices.setButton("hall", { ...top, say: "And then?" })).buttons).toEqual([side, { ...top, say: "And then?" }]);
    for (const say of ["", " ", "two\nlines", "я".repeat(257)])
      await expect(async () => await devices.setButton("hall", { ...top, say })).rejects.toThrow();
    expect((await devices.clearButton("hall", "side")).buttons).toEqual([{ ...top, say: "And then?" }]);
    for (let n = 1; n < DEVICE_BUTTONS_MAX; n += 1) await devices.setButton("hall", { ...top, button: `b${String(n)}` });
    await expect(async () => await devices.setButton("hall", side)).rejects.toMatchObject({ code: "CONFLICT" });
    await devices.remove("hall", AT);
    await devices.add(device("hall"), AT);
    expect((await devices.get("hall"))?.buttons).toEqual([]);
  });

  it("makes a handle of what a device is called, and never one that is taken", () => {
    expect(freeDeviceHandle("Greenhouse sensor (2nd)", [])).toBe("greenhouse-sensor-2nd");
    expect(freeDeviceHandle("greenhouse", ["greenhouse", "greenhouse-2"])).toBe("greenhouse-3");
    expect(freeDeviceHandle("Кухня", [])).toBe("device");
    const long = "a-very-long-name-of-a-thing";
    expect(freeDeviceHandle(long, [freeDeviceHandle(long, [])]).length).toBeLessThanOrEqual(24);
  });
});

describe("a new root", () => {
  it("is trusted by the boards that said so, until another takes a board's place", async () => {
    const devices = registry();
    await devices.add(device("hall", "Hall"), AT);
    const ear = { deviceId: "hall", part: "ear", tokenSha256: digest("a"), unitId: null, now: AT };
    await devices.putPart(ear);
    await devices.putTrust(digest("a"), digest("1"));
    expect((await devices.setController("hall", "ear", "wheels", true)).parts[0]?.controllers).toEqual(["wheels"]);
    expect((await devices.setController("hall", "ear", "head", true)).parts[0]?.controllers).toEqual(["head", "wheels"]);
    expect((await devices.setController("hall", "ear", "wheels", false)).parts[0]?.controllers).toEqual(["head"]);
    await expect(async () => await devices.setController("hall", "nose", "wheels", true)).rejects.toThrow("no board nose");
    await expect(async () => await devices.setController("hall", "ear", "../head", true)).rejects.toThrow();
    expect(await devices.trusting(digest("1"))).toEqual([{ deviceId: "hall", part: "ear" }]);
    expect(await devices.trusting(digest("2"))).toEqual([]);
    const again = await devices.putPart({ ...ear, tokenSha256: digest("b") });
    expect(again.parts[0]).not.toHaveProperty("controllers");
    // The one before it has no say in what this one trusts.
    await devices.putTrust(digest("a"), digest("1"));
    expect(await devices.trusting(digest("1"))).toEqual([]);
  });
});

describe("the units that wait", () => {
  const unit = (letter: string, token = letter) => ({
    client: "coach",
    board: "esp32-s3",
    unit: { id: letter.repeat(32), kind: "bench" as const, store: "open" as const },
    tokenSha256: digest(token),
    now: AT,
  });
  const waiting = {
    id: "a".repeat(32),
    client: "coach",
    board: "esp32-s3",
    kind: "bench",
    store: "open",
    cameAt: AT,
    seenAt: AT,
    cable: null,
  };

  it("are kept until a person says what each is to be, once each and no more than a few", async () => {
    const devices = registry();
    expect(await devices.putUnit(unit("a"))).toEqual({ ...waiting, manifest: null });
    expect(await devices.unitByToken(digest("a"), LATER)).toMatchObject({ id: waiting.id, seenAt: LATER });
    // It joined again: the token it had is good for nothing.
    await devices.putUnit(unit("a", "b"));
    expect(await devices.unitByToken(digest("a"), LATER)).toBeUndefined();
    expect(JSON.stringify(await devices.units())).not.toContain(digest("b"));
    for (const letter of "1234567".slice(0, UNITS_WAITING_MAX - 1)) await devices.putUnit(unit(letter));
    expect(await devices.units()).toHaveLength(UNITS_WAITING_MAX);
    await expect(async () => await devices.putUnit(unit("9"))).rejects.toMatchObject({ code: "CONFLICT" });
    await devices.putUnit(unit("a", "9"));
    expect(await devices.removeUnit(waiting.id, AT)).toBe(true);
    expect(await devices.removeUnit(waiting.id, AT)).toBe(false);
    expect(await devices.unitByToken(digest("9"), LATER)).toBeUndefined();
    await expect(async () => await devices.putUnit({ ...unit("a"), tokenSha256: "short" })).rejects.toMatchObject({
      code: "INVALID_INPUT",
    });
  });

  it("are known by their port on a cable, one on each, and are a board there once let in", async () => {
    const devices = registry();
    const cable = { port: "/dev/ttyACM0", baud: 115_200 };
    await devices.putUnit({ ...unit("a"), cable });
    expect(await devices.unitOnCable(cable.port, LATER)).toMatchObject({ id: waiting.id, cable, seenAt: LATER });
    expect(await devices.unitOnCable("/dev/ttyACM1", LATER)).toBeUndefined();
    // Another sketch is on it.
    await devices.putUnit({ ...unit("b"), cable: { ...cable, baud: 9_600 } });
    await devices.putUnit(unit("c"));
    expect((await devices.units()).map((one) => one.cable?.baud)).toEqual([9_600, undefined]);
    const accepted = { unitId: "b".repeat(32), cameAt: AT, part: "uno", now: LATER };
    const made = await devices.acceptUnit({ ...accepted, device: { add: device("hall", "Hall") } });
    expect(made.parts).toMatchObject([{ part: "uno", unitId: null, cable: { port: cable.port, baud: 9_600 } }]);
    expect(await devices.units()).toHaveLength(1);
    // Said to be a board of a device meanwhile, it waits no more; turned away, it is no unit that is to be told.
    await devices.putUnit({ ...unit("d"), cable: { ...cable, port: "/dev/ttyACM1" } });
    const plugged = { deviceId: "hall", part: "bell", tokenSha256: digest("e"), unitId: null, now: LATER };
    await devices.putPart({ ...plugged, cable: { ...cable, port: "/dev/ttyACM1" } });
    expect(await devices.units()).toHaveLength(1);
    await devices.putUnit({ ...unit("f"), cable: { ...cable, port: "/dev/ttyACM2" } });
    expect([await devices.removeUnit("f".repeat(32), LATER), await devices.released(digest("f"))]).toEqual([true, false]);
  });

  it("say what they are, one of a model for all of them", async () => {
    const devices = registry();
    await devices.putUnit(unit("a"));
    await devices.putUnit(unit("b"));
    const manifest = { unitId: waiting.id, digest: digest("1"), text: "{}", now: LATER };
    await devices.takeUnitManifest(manifest);
    expect((await devices.units()).map((one) => one.manifest)).toEqual([{ digest: digest("1"), at: LATER }, null]);
    // Said again, it is what came first.
    await devices.takeUnitManifest({ ...manifest, now: AT });
    expect((await devices.units())[0]?.manifest).toEqual({ digest: digest("1"), at: LATER });
    await devices.takeUnitManifest({ ...manifest, unitId: "b".repeat(32) });
    expect(await devices.unitManifest("b".repeat(32))).toBe("{}");
    // A new image: what it said before is no more to be approved.
    await devices.takeUnitManifest({ ...manifest, digest: digest("2"), text: "[]" });
    expect(await devices.unitManifest(waiting.id)).toBe("[]");
    await devices.takeUnitManifest({ ...manifest, unitId: "c".repeat(32) });
    expect(await devices.unitManifest("c".repeat(32))).toBeUndefined();
  });

  it("become a device, or a board of one, with the token they have and what was approved", async () => {
    const devices = registry();
    for (const letter of "abc") {
      await devices.putUnit(unit(letter));
      await devices.takeUnitManifest({ unitId: letter.repeat(32), digest: digest("1"), text: "{}", now: AT });
    }
    const accept = { cameAt: AT, part: "coach", approves: digest("1"), now: LATER };
    const made = await devices.acceptUnit({ ...accept, unitId: waiting.id, device: { add: device("hall", "Hall") } });
    expect(made).toMatchObject({
      id: "hall",
      name: "Hall",
      parts: [{ part: "coach", unitId: waiting.id, addedAt: LATER, seenAt: AT, goneAt: null, cable: null }],
      manifests: [{ part: "coach", approved: { digest: digest("1"), at: LATER }, waiting: null }],
    });
    expect(await devices.partByToken(digest("a"))).toEqual({ deviceId: "hall", part: "coach" });
    // Two of one model call themselves the same: neither puts the other out unasked, and nothing is half done.
    const second = { ...accept, unitId: "b".repeat(32), device: { id: "hall" } };
    await expect(async () => await devices.acceptUnit(second)).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(async () => await devices.acceptUnit({ ...second, part: "eye", approves: digest("2") })).rejects.toMatchObject({
      code: "CONFLICT",
    });
    await expect(async () => await devices.acceptUnit({ ...second, device: { add: device("HALL", "x") } })).rejects.toMatchObject({
      code: "CONFLICT",
    });
    // It joined again since the person looked.
    await expect(async () => await devices.acceptUnit({ ...second, part: "eye", cameAt: LATER })).rejects.toMatchObject({
      code: "CONFLICT",
    });
    expect((await devices.get("hall"))?.parts).toHaveLength(1);
    expect(await devices.units()).toHaveLength(2);
    // Let in with nothing approved, what it says it is waits.
    const eye = await devices.acceptUnit({ ...second, part: "eye", approves: undefined });
    expect(eye.manifests.find(({ part }) => part === "eye")).toMatchObject({ approved: null, waiting: { digest: digest("1") } });
    // One like the board whose place it takes is approved already.
    const replaced = await devices.acceptUnit({ ...second, unitId: "c".repeat(32), replaces: "coach", approves: undefined });
    expect(replaced.manifests.find(({ part }) => part === "coach")).toMatchObject({ approved: { digest: digest("1") }, waiting: null });
    expect(await devices.partByToken(digest("a"))).toBeUndefined();
    expect(await devices.units()).toEqual([]);
    await expect(async () => await devices.acceptUnit(second)).rejects.toMatchObject({ code: "NOT_FOUND" });
    // One that pairs with a code instead waits no more.
    await devices.putUnit(unit("d"));
    await devices.putPart({ deviceId: "hall", part: "ear", tokenSha256: digest("e"), unitId: "d".repeat(32), now: LATER });
    expect(await devices.units()).toEqual([]);
  });
});

describe("a unit that leaves", () => {
  const coach = (letter: string, token = letter) => ({
    client: "coach",
    board: "esp32-s3",
    unit: { id: letter.repeat(32), kind: "bench" as const, store: "open" as const },
    tokenSha256: digest(token),
    now: AT,
  });
  const hall = async () => {
    const devices = registry();
    await devices.add(device("hall", "Hall"), AT);
    const board = { deviceId: "hall", part: "coach", tokenSha256: digest("a"), unitId: "a".repeat(32), now: AT };
    await devices.putPart(board);
    const part = async (name = "coach") => (await devices.get("hall"))?.parts.find((one) => one.part === name);
    return { devices, board, part };
  };

  it("is released when its device, its board or its place goes, and when it is turned away", async () => {
    const { devices, board } = await hall();
    await devices.putPart({ ...board, part: "ear", tokenSha256: digest("b"), unitId: null });
    expect(await devices.released(digest("a"))).toBe(false);
    // Another takes its place.
    await devices.putPart({ ...board, part: "eye", tokenSha256: digest("c"), unitId: "c".repeat(32), replaces: "coach" });
    expect(await devices.released(digest("a"))).toBe(true);
    expect(await devices.partByToken(digest("a"))).toBeUndefined();
    await devices.removePart("hall", "eye", LATER);
    expect(await devices.released(digest("c"))).toBe(true);
    await devices.putPart(board);
    await devices.putPart({ ...board, tokenSha256: digest("d") });
    await devices.remove("hall", LATER);
    // One with no id of its own knows nothing of this, and the token a unit had before its last is nobody's.
    expect(await Promise.all(["b", "d"].map((letter) => devices.released(digest(letter))))).toEqual([false, true]);
    await devices.putUnit(coach("e"));
    await devices.removeUnit("e".repeat(32), LATER);
    expect(await devices.released(digest("e"))).toBe(true);
  });

  it("puts out no unit that calls itself the same without a person's word", async () => {
    const { devices, board } = await hall();
    await devices.putPart({ ...board, tokenSha256: digest("b"), unitId: "b".repeat(32) });
    expect(await devices.partByToken(digest("a"))).toBeUndefined();
    expect(await devices.released(digest("a"))).toBe(false);
  });

  it("is remembered with the last ones only", async () => {
    const { devices, board } = await hall();
    const token = (n: number) => n.toString(16).padStart(64, "0");
    // One whose board is still listed is never let in again, however many leave after it.
    await devices.leave(digest("a"), AT);
    for (let n = 0; n <= 256; n += 1) {
      await devices.putPart({ ...board, part: "ear", tokenSha256: token(n), unitId: "b".repeat(32) });
      await devices.removePart("hall", "ear", AT);
    }
    expect([await devices.released(token(0)), await devices.released(token(1)), await devices.released(token(256))]).toEqual([
      false,
      true,
      true,
    ]);
    expect([await devices.released(digest("a")), await devices.partByToken(digest("a"))]).toEqual([true, undefined]);
  });

  it("is marked gone when it says that it is reset, and is what it was once it has its place back", async () => {
    const { devices, part } = await hall();
    await devices.takeManifest({ deviceId: "hall", part: "coach", digest: digest("1"), text: "{}", now: AT });
    await devices.approveManifest({ deviceId: "hall", part: "coach", digest: digest("1"), now: AT });
    expect(await devices.leave(digest("a"), LATER)).toMatchObject({ device: { id: "hall", parts: [{ goneAt: LATER }] } });
    expect(await devices.released(digest("a"))).toBe(true);
    expect(await devices.left()).toEqual([{ deviceId: "hall", part: "coach" }]);
    // A look at it that was under way changes nothing.
    await devices.seen("hall", "coach", LATER);
    expect([await devices.partByToken(digest("a")), await part()]).toEqual([undefined, expect.objectContaining({ goneAt: LATER })]);
    await devices.putUnit(coach("a", "b"));
    await devices.takeUnitManifest({ unitId: "a".repeat(32), digest: digest("1"), text: "{}", now: LATER });
    const back = { unitId: "a".repeat(32), cameAt: AT, device: { id: "hall" }, part: "coach", replaces: "coach", now: LATER };
    await devices.acceptUnit({ ...back, approves: digest("1") });
    expect(await part()).toMatchObject({ unitId: "a".repeat(32), goneAt: null });
    expect((await devices.get("hall"))?.manifests).toMatchObject([{ approved: { digest: digest("1") }, waiting: null }]);
    expect(await devices.partByToken(digest("b"))).toEqual({ deviceId: "hall", part: "coach" });
    expect(await devices.released(digest("b"))).toBe(false);
  });

  it("is marked gone when it joins again, but not while the board that was let in is still connected", async () => {
    const { devices, part } = await hall();
    await devices.putUnit({ ...coach("a", "b"), now: LATER });
    expect(await part()).toMatchObject({ goneAt: LATER });
    // What joined only said that it was this unit: the board goes on as before.
    expect(await devices.left()).toEqual([]);
    expect(await devices.partByToken(digest("a"))).toEqual({ deviceId: "hall", part: "coach" });
    await devices.seen("hall", "coach", LATER);
    expect(await part()).toMatchObject({ goneAt: null });
    // Nor is the board of one that is away put out when the other is let in elsewhere.
    await devices.putUnit({ ...coach("a", "c"), now: LATER });
    await devices.acceptUnit({
      unitId: "a".repeat(32),
      cameAt: LATER,
      device: { add: device("attic", "Attic") },
      part: "coach",
      now: LATER,
    });
    expect(await part()).toMatchObject({ unitId: "a".repeat(32) });
    expect(await devices.partByToken(digest("a"))).toEqual({ deviceId: "hall", part: "coach" });
  });

  it("leaves its old place to nobody when it is let in elsewhere, and waits no more when it is reset while it waits", async () => {
    const { devices, part } = await hall();
    await devices.leave(digest("a"), LATER);
    await devices.putUnit(coach("a", "b"));
    await devices.acceptUnit({ unitId: "a".repeat(32), cameAt: AT, device: { add: device("attic", "Attic") }, part: "coach", now: LATER });
    expect(await part()).toMatchObject({ unitId: null, goneAt: LATER });
    await devices.putUnit(coach("c"));
    expect(await devices.leave(digest("c"), LATER)).toEqual({ unitId: "c".repeat(32) });
    expect([await devices.units(), await devices.released(digest("c"))]).toEqual([[], true]);
    expect(await devices.leave(digest("f"), LATER)).toBeUndefined();
  });
});
