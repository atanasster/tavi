import type { ShownDeviceRule } from "@tavi/contracts";
import { describe, expect, it } from "vitest";

import { parseDevice } from "../../../src/features/device/parse.js";
import { ruleText, suggestionText } from "../../../src/features/device/rule-words.js";

/** A device's rule as it is said at a terminal, and as it is printed there. */

const said = (...argv: string[]) => parseDevice(["rule", "box", ...argv]).device;

describe("device rule", () => {
  it("reads what sets it off, the one thing it does, and what is looked at first", () => {
    const rules: readonly (readonly [string[], object])[] = [
      [
        ["--when", "button:red", "--stop", "rover"],
        { when: { kind: "button.pressed", button: "red" }, does: { do: "stop", device: "rover" } },
      ],
      [
        ["--when", "arrives", "--say", "hall", "--words", "Hello", "--while", "hall/temperature above 20.5"],
        {
          when: { kind: "presence.entered" },
          does: { do: "call", device: "hall", tool: "say", input: { text: "Hello" } },
          while: { device: "hall", reading: "temperature", above: 20.5 },
        },
      ],
      [
        ["--when", "tilt", "--call", "hall/ring", "--input", '{"times":2}', "--while", "hall nobody"],
        {
          when: { kind: "motion.tilt" },
          does: { do: "call", device: "hall", tool: "ring", input: { times: 2 } },
          while: { device: "hall", somebody: false },
        },
      ],
      [
        ["--when", "fall", "--tell", "garden", "--words", "It fell"],
        { when: { kind: "motion.fall" }, does: { do: "tell", to: "garden", words: "It fell" } },
      ],
      [["--when", "leaves", "--ask", "Who left?"], { when: { kind: "presence.left" }, does: { do: "ask", words: "Who left?" } }],
    ];
    for (const [argv, rule] of rules) expect(said(...argv)).toMatchObject({ action: "rule", deviceId: "box", rule });
    expect(said("--remove", "rule-1")).toMatchObject({ removesRule: "rule-1" });
    expect(said()?.rule).toBeUndefined();
  });

  it("refuses one that is not whole, and says what is missing", () => {
    const wrong: readonly (readonly [string[], RegExp])[] = [
      [["--stop", "rover"], /needs --when/u],
      [["--when", "midnight", "--stop", "rover"], /needs --when/u],
      [["--when", "tap"], /does one thing/u],
      [["--when", "tap", "--stop", "rover", "--ask", "Why?"], /does one thing/u],
      [["--when", "tap", "--say", "hall"], /--words goes with/u],
      [["--when", "tap", "--stop", "hall", "--words", "Hello"], /--words goes with/u],
      [["--when", "tap", "--stop", "hall", "--input", "{}"], /--input goes with --call/u],
      [["--when", "tap", "--call", "hall"], /<device>\/<tool>/u],
      [["--when", "tap", "--call", "hall/ring", "--input", "{times"], /must be JSON/u],
      [["--when", "tap", "--stop", "hall", "--while", "hall warm"], /--while takes/u],
      [["--when", "tap", "--ask", "a\nb"], /one line/u],
      [["--when", "tap", "--call", "hall/ring", "--input", '{"times":{"a":1}}'], /--input takes/u],
      [["--remove", "rule-1", "--when", "tap"], /--remove stands alone/u],
    ];
    for (const [argv, why] of wrong) expect(() => said(...argv), argv.join(" ")).toThrow(why);
  });

  it("says what a maker suggests as it would be typed", () => {
    const red = { kind: "button.pressed", button: "red" } as const;
    expect(suggestionText({ when: red, do: "stop", to: "mover", devices: [] })).toBe(
      "its maker suggests: --when button:red --stop <a device that moves>",
    );
    expect(suggestionText({ when: { kind: "motion.fall" }, do: "tell", devices: [] })).toBe(
      "its maker suggests: --when fall --tell <a device> --words <words>",
    );
    expect(suggestionText({ when: { kind: "motion.fall" }, do: "ask", devices: [] })).toBe("its maker suggests: --when fall --ask <words>");
  });

  it("says a rule in a sentence, with whether it can act and what became of it", () => {
    const shown: ShownDeviceRule = {
      id: "rule-1",
      device: "box",
      when: { kind: "button.pressed", button: "red" },
      does: { do: "stop", device: "rover" },
      names: { rover: "Rover" },
      inForce: true,
    };
    expect(ruleText(shown)).toBe("rule-1: when button red is pressed, stop Rover");
    const text = ruleText({
      ...shown,
      when: { kind: "presence.entered" },
      does: { do: "call", device: "hall", tool: "ring", input: { times: 2 } },
      while: { device: "hall", reading: "temperature", below: 18 },
      names: { hall: "Hall" },
      inForce: false,
      last: { at: "2026-12-25T12:00:00.000Z", end: "too-often" },
    });
    expect(text).toContain('have Hall do ring {"times":2}, only while temperature at Hall is below 18');
    expect(text.split("\n").slice(1)).toEqual([
      "  it cannot act as things are approved now",
      "  last at 2026-12-25T12:00:00.000Z: not done: it ran too often, or had not ended yet",
    ]);
  });
});
