import { THINGS_ANSWERS, type ThingsPayload } from "@tavi/contracts";
import type * as NodeKit from "@tavi/node-kit";
import { capture } from "@tavi/test-support";
import { afterEach, describe, expect, it, vi } from "vitest";

import { EXIT } from "../../../src/cli/exit.js";
import type * as Io from "../../../src/cli/io.js";
import type * as Owner from "../../../src/cli/owner.js";
import { parseArgs } from "../../../src/cli/parse.js";
import { homeCliCommand } from "../../../src/features/things/client.js";
import type { HeldHome } from "@tavi/test-support/home-assistant";
import { heldSensors, withHomeAssistant } from "../../support/home-assistant.js";
import { BRIDGE, CODE, houses } from "../../support/house-of-things.js";

/** `tavi home` as it is typed and as it prints, with the owner's own answers and no connection between the two. */

type House = Awaited<ReturnType<ReturnType<typeof houses>>>;
const owner = vi.hoisted(() => ({
  ask: undefined as House["ask"] | undefined,
  callback: undefined as House["signIns"]["callback"] | undefined,
}));
vi.mock("../../../src/cli/owner.js", async (original) => ({
  ...(await original<typeof Owner>()),
  runFamily: async (_directory: string, command: string, _io: unknown, family: Parameters<typeof Owner.runFamily<"things">>[3]) => {
    // The list of all that the home has is another command's: here it has nothing to list.
    if (command === "catalogue") return await family.render({ entries: [] }, {} as never);
    const request = async (name: string, payload: ThingsPayload) => {
      if (name === "channels") return { ok: true as const, result: await owner.callback?.(payload as never) };
      const answer = await owner.ask?.(payload);
      // What the pages parse, the terminal gets.
      if (answer?.ok === true) THINGS_ANSWERS[payload.action].parse(answer.result);
      if (answer?.ok === true && payload.action === "connect") browser.page = (answer.result as { page?: string }).page ?? "";
      return answer;
    };
    const client = { request } as never;
    const built = await family.build(client);
    if (typeof built === "number") return built;
    const answer = await request("things", built as ThingsPayload);
    if (answer === undefined || !answer.ok) return family.failed(new Error(answer?.error.message));
    return await family.render(answer.result, client);
  },
}));

/** Where a page is opened, and what is typed in for it. */
const browser = vi.hoisted(() => ({
  page: "",
  goes: undefined as ((page: string) => Promise<void>) | undefined,
  types: undefined as ((page: string) => string) | undefined,
}));
vi.mock("@tavi/node-kit", async (original) => ({
  ...(await original<typeof NodeKit>()),
  openUrl: async (page: string) => {
    await browser.goes?.(page);
    return true;
  },
}));
vi.mock("../../../src/cli/io.js", async (original) => ({
  ...(await original<typeof Io>()),
  readStdinLine: async () => browser.types?.(browser.page) ?? "",
}));

const house = houses();
const at = async () => {
  const its = await house();
  owner.ask = its.ask;
  owner.callback = async (input) => await its.signIns.callback(input);
  const run = async (...argv: string[]) => {
    const { home } = parseArgs(["home", ...argv]) as { home: Parameters<typeof homeCliCommand>[0] };
    const said = capture();
    const exit = await homeCliCommand({ ...home, dataDirectory: "none" }, said.io);
    return { exit, out: said.stdout(), err: said.stderr() };
  };
  return { ...its, run };
};

describe("tavi home", () => {
  it.each(["text", "json"])("fails a check that something is missing for, as %s", async (format) => {
    const { kept, run } = await at();
    expect(await run("check", "--format", format)).toMatchObject({ exit: EXIT.ok });
    kept.failed = "noIpv6";
    const { exit, out } = await run("check", "--format", format);
    expect(exit).toBe(EXIT.taskFailed);
    expect(out).toMatch(/IPv6/iu);
  });

  it("adds one, naming each stage and where it is to be said to stand", async () => {
    const { run } = await at();
    const { exit, out } = await run("add", CODE);
    expect(exit).toBe(EXIT.ok);
    expect(out).toMatch(/^Finding it\n/u);
    expect(out).toContain("tavi home place <id> --room <room> --name <name>");
    expect(out).toContain("fake:home/5");
  });

  it("says how many of a pack did not come", async () => {
    const { fake, run } = await at();
    const add = fake.provider.add.bind(fake.provider);
    vi.spyOn(fake.provider, "add").mockImplementation(async (...given) => {
      const added = await add(...given);
      return added.ok ? { ...added, missing: 2 } : added;
    });
    expect((await run("add", CODE)).out).toContain("2 more of the pack did not come.");
  });

  it("says why one did not come in, and what is likely", async () => {
    const { run } = await at();
    const { exit, err } = await run("add", "0000");
    expect(exit).toBe(EXIT.taskFailed);
    expect(err.split("\n").filter((line) => line.startsWith("  ")).length).toBeGreaterThan(1);
  });

  it("uses the Wi-Fi that is kept, and forgets it", async () => {
    const { fake, kept, run } = await at();
    kept.now = { name: "Home", password: "secret" };
    const add = vi.spyOn(fake.provider, "add");
    await run("add", CODE, "--kept-wifi");
    expect(add.mock.calls[0]?.[0]).toMatchObject({ wifi: kept.now });
    expect(await run("forget-wifi")).toMatchObject({ exit: EXIT.ok });
    expect(kept.now).toBeUndefined();
  });

  it("lists each with the id that the other commands take", async () => {
    const { run } = await at();
    await run("place", "fake:home/1", "--room", "Hall", "--name", "Lamp");
    expect((await run("list")).out).toMatch(/Lamp.*fake:home\/1/u);
  });

  it("says of an empty list of all the home has that what waits for a room is not in it", async () => {
    const { run } = await at();
    expect(await run("look")).toMatchObject({
      exit: EXIT.ok,
      out: "Nothing is there. What waits for a room is not listed here: tavi home shows it with its id.\n",
    });
  });

  it("switches one by the id that the list prints, and one of two of a name as the two are listed, its room in brackets", async () => {
    const { run, things } = await at();
    await run("place", "fake:home/1", "--room", "Hall", "--name", "Lamp");
    await run("place", `${BRIDGE}-1`, "--room", "Study", "--name", "Lamp");
    const isOn = (id: string) => things.said(id, "1", "onOff")?.value;
    // By its id, as `place` and `remove` take one.
    expect(await run("off", "fake:home/1")).toMatchObject({ exit: EXIT.ok, out: "Lamp: done\n" });
    expect(isOn("fake:home/1")).toBe(false);
    // Two are called so: each is named with its room, and said so it is the one that is switched.
    const both = await run("on", "Lamp");
    expect(both.exit).not.toBe(EXIT.ok);
    expect(both.err).toContain("Lamp (Hall)");
    expect(both.err).toContain("Lamp (Study)");
    expect(await run("on", "Lamp (Hall)")).toMatchObject({ exit: EXIT.ok });
    expect(isOn("fake:home/1")).toBe(true);
    expect(await run("off", "Lamp", "--room", "Study")).toMatchObject({ exit: EXIT.ok });
    expect(isOn(`${BRIDGE}-1`)).toBe(false);
    // Brackets that are no room's choose neither: it is still asked which of the two.
    expect((await run("on", "Lamp (Attic)")).err).toContain("Lamp (Study)");
  });

  it("gives a room to one person, says so on the list, and takes it back", async () => {
    const { home, run } = await at();
    await run("place", "fake:home/1", "--room", "Hall", "--name", "Lamp");
    expect(await run("room", "Hall", "--whose", "Sam")).toMatchObject({
      exit: EXIT.ok,
      out: expect.stringContaining("Hall (Sam's room)\n  Lamp"),
    });
    expect(home.now.rooms).toMatchObject([{ name: "Hall", whose: "p-sam" }]);
    expect((await run("room", "Hall", "--whose", "household")).out).not.toContain("Sam");
    expect((await run("room", "Hall", "--whose", "Nobody")).exit).not.toBe(EXIT.ok);
    expect(() => parseArgs(["home", "room", "Hall"])).toThrow("home room needs a room and --whose");
  });

  it("says that a room is new when a thing is given one, with the way to take it out again", async () => {
    const { run } = await at();
    const placed = await run("place", "fake:home/1", "--room", "Attic", "--name", "Lamp");
    expect(placed.out).toContain(
      `Attic is a new room of the home. To take it out again, once nothing is in it: tavi sensor room ${process.platform === "win32" ? '"Attic"' : "'Attic'"} --remove\n`,
    );
    // A room that was there is nothing to say.
    expect((await run("place", "fake:home/1", "--room", "Attic", "--name", "Light")).out).not.toContain("new room");
  });

  it("says of a name just given that a thing of another room has it", async () => {
    const { run } = await at();
    await run("place", "fake:home/1", "--room", "Kitchen", "--name", "Kettle");
    const second = await run("place", `${BRIDGE}-1`, "--room", "Hall", "--name", "kettle");
    expect(second.exit).toBe(EXIT.ok);
    expect(second.out).toContain("There is a Kettle in Kitchen too. Say the room with the name, or give one of them another.\n");
    // Said when the name or the room was given, and not at every other change.
    expect((await run("place", `${BRIDGE}-1`, "--name", "Lamp")).out).not.toContain("There is a");
  });

  it("puts a new one in the place of an old one, and says what became of that", async () => {
    const { home, run } = await at();
    await run("place", "fake:home/1", "--room", "Hall", "--name", "Lamp");
    const { exit, out } = await run("replace", "fake:home/1", `${BRIDGE}-1`);
    expect(exit).toBe(EXIT.ok);
    expect(out).toBe("Lamp: the new one has its name and its room\n");
    expect(home.now.things).toMatchObject([{ id: `${BRIDGE}-1`, name: "Lamp" }]);
    expect((await run("replace", `${BRIDGE}-1`, `${BRIDGE}-2`)).exit).not.toBe(EXIT.ok);
  });

  it("takes a colour under either spelling, and one at a time", () => {
    for (const flag of ["--color", "--colour"])
      expect(parseArgs(["home", "set", "Lamp", flag, "red"])).toMatchObject({ home: { trait: "color", value: "red" } });
    expect(() => parseArgs(["home", "set", "Lamp", "--color", "red", "--colour", "blue"])).toThrow();
  });

  it("asks for one Wi-Fi at most, and for both ids of a replacement", () => {
    for (const argv of [
      ["add", CODE, "--keep-wifi"],
      ["add", CODE, "--wifi", "Home", "--kept-wifi"],
      ["replace", "fake:home/1"],
      ["remove"],
      ["add"],
    ])
      expect(() => parseArgs(["home", ...argv]), argv.join(" ")).toThrow();
    expect(parseArgs(["home", "add", CODE, "--wifi", "Home", "--keep-wifi"])).toMatchObject({ home: { wifi: "Home", keepWifi: true } });
  });
});

describe("tavi home power", () => {
  it("says what the home, its rooms and its things draw and drew", async () => {
    const { kept, run } = await at();
    expect((await run("power")).out).toBe("Nothing in your home measures what it draws.\n");
    const days = [
      { day: "2026-12-13", kWh: 2 },
      { day: "2026-12-14", kWh: 1.234 },
    ];
    const sum = { watts: 412, today: 1.234, usual: 1.1, days };
    kept.power = {
      places: [{ name: "Hall", also: ["corridor"] }, { name: "Attic" }],
      home: { ...sum, unremembered: 1 },
      rooms: [
        { room: "Hall", ...sum },
        { watts: 5, days: [], unremembered: 1 },
      ],
      things: [
        { id: "a", name: "washer", room: "Hall", ...sum, isWorkedOut: true },
        { id: "b", name: "fan", watts: 5, days: [], unremembered: 1 },
        { id: "c", name: "main", room: "Hall", watts: 2_400, days: [], whole: true },
      ],
    };
    const its = "1.23 kWh today, 1.10 by now on an ordinary day; 3.2 kWh in seven days";
    expect((await run("power")).out).toBe(
      `All of them: 412 W now; ${its}\nHall: 412 W now; ${its}\n  washer: 412 W now; about ${its}\n` +
        "In no room: 5 W now\n  fan: 5 W now\nSome are not remembered: tavi home place <id> --remember year\n",
    );
    expect((await run("power", "--room", "hall")).out).not.toContain("fan");
    expect((await run("power", "--room", "corridor")).out).toContain("washer");
    expect((await run("power", "--room", "attic")).out).toBe("Nothing in Attic measures what it draws.\n");
    expect((await run("power", "--room", "cellar")).exit).toBe(EXIT.usage);
    expect(JSON.parse((await run("power", "--format", "json")).out)).toEqual(kept.power);
  });

  it("refuses in words a name or a room that holds what is not seen, before the home is asked", () => {
    const place = (...argv: string[]) => parseArgs(["home", "place", "x", ...argv]);
    expect(() => place("--name", "Lamp\u202e")).toThrow("--name takes a name of 1 to 32 characters");
    expect(() => place("--room", "Hall\u200b")).toThrow("--room takes a name of 1 to 32 characters");
    expect(() => place("--name", "   ")).toThrow("--name takes a name");
    // Spaces around a name and a run of them inside are no fault: it is sent as the home keeps it, with one plain space.
    expect(place("--name", "  Floor   lamp ", "--room", " Living  room")).toMatchObject({
      home: { name: "Floor lamp", room: "Living room" },
    });
  });

  it("has what a meter draws remembered, or forgotten, and one of them stand for the home", () => {
    const place = (...argv: string[]) => parseArgs(["home", "place", "x", ...argv]);
    expect(place("--remember", "year", "--whole", "yes")).toMatchObject({ home: { remember: "year", whole: true } });
    expect(place("--remember", "no", "--whole", "no")).toMatchObject({ home: { remember: null, whole: null } });
    for (const wrong of [["--remember", "week"], ["--whole", "maybe"], []]) expect(() => place(...wrong)).toThrow();
  });

  it("says of a room called as a kind of thing is that another name would be told apart more easily", async () => {
    const { run } = await at();
    const says = "“Lamp” is also what a kind of thing is called";
    expect((await run("place", "fake:home/1", "--room", "Lamp", "--name", "Hall")).out).toContain(says.replaceAll(/[“”]/gu, ""));
    expect((await run("place", "fake:home/1", "--room", "Hall", "--name", "Lamp")).out).not.toContain("a kind of thing");
  });

  it("signs in at the one Home Assistant that is found, and brings what has a room there into it", async () => {
    const { fake: _fake, home, kept, run, stored } = await at();
    expect(await run("connect")).toMatchObject({ exit: EXIT.usage, err: expect.stringContaining("Say where it is") as string });
    kept.systems = [{ url: "http://10.0.0.2:8123", name: "Loft" }, { url: "http://10.0.0.3:8123" }];
    expect((await run("connect")).err).toContain("tavi home connect http://10.0.0.2:8123  (Loft)");
    const ha = await withHomeAssistant({ ...heldSensors({}), ...LAMPS() }, ends);
    kept.systems = [{ url: ha.url }];
    browser.goes = async (page) => void (await fetch(ha.signIn(page)));
    const { exit, out, err } = await run("connect");
    expect(exit, err).toBe(EXIT.ok);
    expect(out).toMatch(new RegExp(`^Found Home Assistant at ${ha.url}\n`, "u"));
    expect(out).toContain("Home Assistant lets Tavi in.");
    expect(out).toContain("tavi home bring");
    expect(stored.size).toBe(1);
    expect((await run("list")).out).toContain("Ceiling (light): on, in hall there  ha:home/e-hall");
    // Where a person was before stands, by whichever of its names, and what nobody named is not taken for theirs.
    const brought = await run("bring");
    expect(brought.exit).toBe(EXIT.ok);
    expect(home.now.rooms.map(({ name }) => name)).toEqual(["Hall", "Living room"]);
    expect(home.now.things).toMatchObject([
      { id: "ha:home/e-hall", room: "Hall", name: "Ceiling", foreign: true },
      { id: "ha:home/e-sofa", room: "Living room", name: "Ceiling", foreign: true },
    ]);
    expect((await run("bring")).out).toContain("Nothing waits");
    expect((await run("list")).out).toContain(`Home Assistant at ${ha.url} is here.`);
    expect(await run("disconnect")).toMatchObject({ exit: EXIT.ok });
    expect([home.now.things, stored.size, ha.signedIn()]).toEqual([[], 0, 0]);
  });

  it("takes the address that a browser elsewhere landed on, and says who said no", async () => {
    const { run } = await at();
    const ha = await withHomeAssistant(LAMPS(), ends);
    browser.types = (page) => ha.signIn(page);
    expect(await run("connect", ha.url, "--paste")).toMatchObject({ exit: EXIT.ok });
    browser.types = (page) => ha.signIn(page).replace(/state=.*/u, "state=another");
    expect(await run("connect", ha.url, "--paste")).toMatchObject({ exit: EXIT.usage });
    browser.types = (page) => ha.signIn(page).replace(/code=[^&]*/u, "error=access_denied");
    expect(await run("connect", ha.url, "--paste")).toMatchObject({
      exit: EXIT.taskFailed,
      err: expect.stringContaining("did not let Tavi in") as string,
    });
  });

  it("hears a broker with a password that it prints nowhere, says when that is away, and forgets it", async () => {
    const { home, run, stored } = await at();
    browser.types = () => "its-password";
    const { exit, out, err } = await run("broker", "mqtt://127.0.0.1:9", "--username", "tavi");
    expect(exit, err).toBe(EXIT.ok);
    expect(out).toContain("The MQTT broker at mqtt://127.0.0.1:9 cannot be reached now.");
    // It is said once, by what a person calls it.
    expect(out).not.toContain("mqtt:home");
    expect(`${out}${err}`).not.toContain("its-password");
    expect([home.now.mqtt, [...stored.values()]]).toEqual([{ url: "mqtt://127.0.0.1:9", username: "tavi" }, ["its-password"]]);
    expect(await run("broker", "--forget")).toMatchObject({ exit: EXIT.ok });
    expect([home.now.mqtt, stored.size]).toEqual([undefined, 0]);
  });
});

const ends: (() => unknown)[] = [];
afterEach(async () => {
  for (const end of ends.splice(0)) await end();
});
/** Two lamps of one name, each in a room there, and one in none. */
const LAMPS = (): HeldHome => ({
  areas: [
    { area_id: "a1", name: "hall" },
    { area_id: "a2", name: "Living room" },
  ],
  devices: [],
  entities: [
    { id: "e-hall", entity_id: "light.hall", area_id: "a1" },
    { id: "e-sofa", entity_id: "light.sofa", area_id: "a2" },
    { id: "e-loose", entity_id: "light.loose" },
  ],
  states: Object.fromEntries(
    ["hall", "sofa", "loose"].map((name) => [
      `light.${name}`,
      { state: "on", attributes: { friendly_name: "Ceiling", supported_color_modes: ["onoff"] } },
    ]),
  ),
});
