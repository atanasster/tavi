import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { parseHomesFile, playHome, summarize, type PlayedHome } from "../evals/home-power/eval.js";
import { instantForLocalTime, localDateTime, shiftLocalDate } from "../packages/contracts/src/index.js";
import { powerNoticed } from "../packages/sensors/src/index.js";

/** The eval of what the heartbeat is told of the home's power (evals/home-power): each home of its file holds the targets. */

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const rules = { instantForLocalTime, localDateTime, powerNoticed, shiftLocalDate };
const file = parseHomesFile(JSON.parse(readFileSync(join(root, "evals", "home-power", "homes.json"), "utf8")));

describe("the homes of the power eval", () => {
  it.each(file.homes.map((home) => [home.id, home] as const))("%s: what went wrong is found, and nothing else is said", (_id, home) => {
    const score = playHome(rules, file, home, { everyMin: 120 });
    expect(score.missed).toEqual([]);
    expect(score.falseWords).toEqual([]);
    expect(score.found).toHaveLength(home.expect.length);
  });

  it("have usual ones among them, and one for each rule", () => {
    expect(file.homes.filter(({ expect: wanted }) => wanted.length === 0).length).toBeGreaterThanOrEqual(5);
    expect(new Set(file.homes.flatMap(({ expect: wanted }) => wanted.map(({ rule }) => rule)))).toEqual(
      new Set(["day", "floor", "left", "more", "never", "stopped"]),
    );
  });
});

describe("the scoring", () => {
  const home: PlayedHome = {
    ...{ id: "one", note: "", start: "2026-11-02", days: 2, things: [{ id: "lamp", kind: "light", draws: [] }] },
    expect: [{ rule: "left", thing: "lamp", from: "1 08:00", by: "1 12:00" }],
  };
  /** Says what a test has it say at each check: a key, or how the keys begin of what cannot be judged. */
  const says = (at: (hour: number) => { keys?: readonly string[]; unjudged?: readonly string[] }) => ({
    ...rules,
    powerNoticed: ({ period }: Parameters<typeof powerNoticed>[0]) => {
      const { keys = [], unjudged = [] } = at(Math.floor((period.now - (period.starts.at(-1) ?? 0)) / 3_600_000));
      return {
        signals: keys.map((key) => ({
          rule: key === "thing:lamp" ? ("left" as const) : ("floor" as const),
          key,
          hash: "a",
          title: "a",
          data: {},
        })),
        unjudged,
      };
    },
  });
  const played = (at: Parameters<typeof says>[0]) => playHome(says(at), { ...file, homes: [home] }, home);

  it("counts what is found in its time, once, and how long after it began", () => {
    const score = played((hour) => (hour >= 10 ? { keys: ["thing:lamp"] } : {}));
    expect(score).toMatchObject({ found: [{ rule: "left", thing: "lamp", afterHours: 2.1 }], missed: [], falseWords: [] });
    expect(summarize({ ...file, homes: [home] }, [score])).toEqual({ homes: 1, days: 2, wanted: 1, found: 1, falseWords: 0 });
  });

  it("counts a word that comes too early, twice, or of something else as one that nobody needed", () => {
    expect(played((hour) => (hour >= 6 ? { keys: ["thing:lamp"] } : {}))).toMatchObject({
      ...{ found: [], missed: [{ rule: "left", thing: "lamp" }], falseWords: [{ rule: "left", thing: "lamp", day: 1 }] },
    });
    expect(played((hour) => (hour === 9 || hour === 11 ? { keys: ["thing:lamp"] } : {})).falseWords).toHaveLength(1);
    // What could not be judged for a while was not over.
    expect(played((hour) => (hour === 9 || hour === 11 ? { keys: ["thing:lamp"] } : { unjudged: ["thing:"] })).falseWords).toEqual([]);
    expect(played((hour) => (hour >= 9 ? { keys: ["thing:lamp", "floor:home"] } : {})).falseWords).toEqual([{ rule: "floor", day: 1 }]);
  });

  it("refuses a file that names what is not there", () => {
    expect(() => parseHomesFile({ version: 1, homes: [] })).toThrow("a file of homes is");
    expect(() => parseHomesFile({ version: 1, zone: "UTC", homes: [{ ...home, things: [] }] })).toThrow("one has no lamp");
  });
});
