import { describe, expect, it } from "vitest";

import { UsageError } from "../../../src/cli/argv.js";
import { parseArgs } from "../../../src/cli/parse.js";

describe("tavi display", () => {
  it("pairs, lists, removes and sets a screen by its name", () => {
    expect(parseArgs(["display", "pair", "kitchen"]).display).toEqual({ action: "pair", name: "kitchen" });
    expect(parseArgs(["display", "list", "--format", "json"]).display).toEqual({ action: "list", format: "json" });
    expect(parseArgs(["display", "remove", "hall-2"]).display).toEqual({ action: "remove", name: "hall-2" });
    expect(parseArgs(["display", "set", "kitchen", "--captions", "on", "--cards", "off"]).display).toEqual({
      action: "set",
      name: "kitchen",
      captions: true,
      cards: false,
    });
  });

  it("refuses a name that is not a screen's, a set that sets nothing, and what an action does not take", () => {
    for (const argv of [
      ["display"],
      ["display", "show"],
      ["display", "pair"],
      ["display", "pair", "Kitchen Tablet"],
      ["display", "pair", "kitchen", "hall"],
      ["display", "list", "kitchen"],
      ["display", "set", "kitchen"],
      ["display", "set", "kitchen", "--captions", "yes"],
      ["display", "pair", "kitchen", "--captions", "on"],
    ]) {
      expect(() => parseArgs(argv), argv.join(" ")).toThrow(UsageError);
    }
  });
});
