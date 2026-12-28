import { HardwarePayloadSchema } from "@tavi/contracts";
import { describe, expect, it } from "vitest";

import { parseDevice } from "../../../src/features/device/parse.js";

/** `tavi device pages`: what is typed to name a page or take one off. */

const said = (...args: string[]) => {
  const parsed = parseDevice(["pages", "hall", ...args]);
  return "device" in parsed ? parsed.device?.pageChange : undefined;
};

describe("tavi device pages", () => {
  it("reads which page, and what becomes of it", () => {
    expect(said()).toBeUndefined();
    expect(said("--remove", "3")).toEqual({ page: 3, to: "remove" });
    expect(said("--page", "3", "--name", "My money")).toEqual({ page: 3, to: { name: "My money" } });
    expect(said("--page=3", "--name=none")).toEqual({ page: 3, to: { name: null } });
    // As one word it is a name also where it begins as a flag does.
    expect(said("--page", "3", "--name=--remove")).toEqual({ page: 3, to: { name: "--remove" } });
  });

  it("refuses what makes no sense together", () => {
    for (const args of [
      ["--name=x"],
      ["--page=1"],
      ["--page=1", "--name="],
      ["--page=1", "--name= \u0001"],
      ["--page=1", "--remove=1"],
      ["--remove=1", "--name=x"],
      ["--page=1", "--name=x", "--remove=1"],
      ["--remove=0"],
      ["--remove=65280"],
      ["--remove=Tesla"],
    ])
      expect(() => said(...args), args.join(" ")).toThrow();
  });

  it("is refused by the owner too where a name has nothing in it, or half a character", () => {
    const takes = (name: string | null) => HardwarePayloadSchema.safeParse({ action: "page", id: "hall", page: 1, name }).success;
    expect([takes("Money"), takes(null)]).toEqual([true, true]);
    expect(["", "  ", "\u0001", "\ud83d"].map(takes)).toEqual([false, false, false, false]);
  });
});
