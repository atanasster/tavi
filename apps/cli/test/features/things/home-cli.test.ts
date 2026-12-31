import { THINGS_ANSWERS, type ThingsPayload } from "@tavi/contracts";
import { capture } from "@tavi/test-support";
import { describe, expect, it, vi } from "vitest";

import { EXIT } from "../../../src/cli/exit.js";
import type * as Owner from "../../../src/cli/owner.js";
import { parseArgs } from "../../../src/cli/parse.js";
import { homeCliCommand } from "../../../src/features/things/client.js";
import { BRIDGE, CODE, houses } from "../../support/house-of-things.js";

/** `tavi home` as it is typed and as it prints, with the owner's own answers and no connection between the two. */

type House = Awaited<ReturnType<ReturnType<typeof houses>>>;
const owner = vi.hoisted(() => ({ ask: undefined as House["ask"] | undefined }));
vi.mock("../../../src/cli/owner.js", async (original) => ({
  ...(await original<typeof Owner>()),
  runFamily: async (_directory: string, _command: string, _io: unknown, family: Parameters<typeof Owner.runFamily<"things">>[3]) => {
    const request = async (_name: string, payload: ThingsPayload) => {
      const answer = await owner.ask?.(payload);
      // What the pages parse, the terminal gets.
      if (answer?.ok === true) THINGS_ANSWERS[payload.action].parse(answer.result);
      return answer;
    };
    const client = { request } as never;
    const answer = await request("things", (await family.build(client)) as ThingsPayload);
    return answer?.ok === true ? await family.render(answer.result as never, client) : family.failed(new Error(answer?.error.message));
  },
}));

const house = houses();
const at = async () => {
  const its = await house();
  owner.ask = its.ask;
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

  it("puts a new one in the place of an old one, and says what became of that", async () => {
    const { home, run } = await at();
    await run("place", "fake:home/1", "--room", "Hall", "--name", "Lamp");
    const { exit, out } = await run("replace", "fake:home/1", `${BRIDGE}-1`);
    expect(exit).toBe(EXIT.ok);
    expect(out).toBe("Lamp: the new one has its name and its room\n");
    expect(home.now.things).toMatchObject([{ id: `${BRIDGE}-1`, name: "Lamp" }]);
    expect((await run("replace", `${BRIDGE}-1`, `${BRIDGE}-2`)).exit).not.toBe(EXIT.ok);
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

  it("has what a meter draws remembered, or forgotten, and one of them stand for the home", () => {
    const place = (...argv: string[]) => parseArgs(["home", "place", "x", ...argv]);
    expect(place("--remember", "year", "--whole", "yes")).toMatchObject({ home: { remember: "year", whole: true } });
    expect(place("--remember", "no", "--whole", "no")).toMatchObject({ home: { remember: null, whole: null } });
    for (const wrong of [["--remember", "week"], ["--whole", "maybe"], []]) expect(() => place(...wrong)).toThrow();
  });
});
