import { describe, expect, it } from "vitest";

import { catalogPieces, createDeviceCatalogs } from "../../../src/features/device/catalogs.js";

/** What a device's own lists hold: put together from pieces, and what is new in one since it was last said. */

const piece = (n: number, last: boolean, ids: readonly string[], more: { readonly id?: string; readonly version?: number } = {}) => ({
  id: "poses",
  version: 1,
  n,
  last,
  entries: ids.map((id) => ({ id })),
  ...more,
});
const AT = "2026-12-26T14:02:00.000Z";
const LATER = "2026-12-26T15:00:00.000Z";

describe("a list a device says in pieces", () => {
  it("is whole with its last piece, and begins again with a first one", () => {
    const take = catalogPieces();
    expect(take(piece(0, false, ["wave"]))).toBe("more");
    expect(take(piece(1, true, ["rest"]))).toEqual({ id: "poses", version: 1, entries: [{ id: "wave" }, { id: "rest" }] });
    expect(take(piece(0, false, ["wave"]))).toBe("more");
    expect(take(piece(0, true, []))).toEqual({ id: "poses", version: 1, entries: [] });
  });

  it("is dropped where a piece does not follow the last, or holds more than a list may", () => {
    const take = catalogPieces();
    expect(take(piece(1, true, ["rest"]))).toBe("wrong");
    take(piece(0, false, ["wave"]));
    expect(take(piece(1, true, ["rest"], { version: 2 }))).toBe("wrong");
    expect(take(piece(1, true, ["rest"]))).toBe("wrong");
    take(piece(0, false, ["wave"]));
    expect(take(piece(1, true, ["wave"]))).toBe("wrong");
    const many = (from: number) => Array.from({ length: 40 }, (_, n) => `p${String(from + n)}`);
    take(piece(0, false, many(0)));
    expect(take(piece(1, true, many(40)))).toBe("wrong");
  });
});

describe("what the lists of the devices hold", () => {
  it("says what is new, and when it changed, however often the same is said again", () => {
    const lists = createDeviceCatalogs();
    const now = () => lists.of("arm").get(null)?.[0];
    expect(lists.taken("arm", null, piece(0, true, ["wave", "rest"]), AT)).toBe(true);
    expect(now()).toMatchObject({ added: [] });
    expect(now()).not.toHaveProperty("changedAt");
    lists.taken("arm", null, piece(0, true, ["wave", "rest", "wave2"], { version: 2 }), AT);
    lists.taken("arm", null, piece(0, true, ["wave", "rest", "wave2"], { version: 2 }), LATER);
    expect(now()).toMatchObject({ version: 2, added: ["wave2"], changedAt: AT });
    lists.taken("arm", null, piece(0, true, ["wave"], { version: 3 }), LATER);
    expect(now()).toMatchObject({ added: [], changedAt: LATER });
  });

  it("keeps those of each board apart, and forgets a board that is gone", () => {
    const lists = createDeviceCatalogs();
    lists.taken("arm", "left", piece(0, true, ["wave"]), AT);
    lists.taken("arm", "right", piece(0, true, ["rest"]), AT);
    expect(lists.taken("arm", "right", piece(3, true, ["rest"]), AT)).toBe(false);
    lists.forget("arm", "left");
    expect([...lists.of("arm").keys()]).toEqual(["right"]);
    expect(lists.of("hall").size).toBe(0);
    lists.forget("arm");
    expect(lists.of("arm").size).toBe(0);
  });

  it("lets go of the one a board spoke of longest ago, where new firmware has others", () => {
    const lists = createDeviceCatalogs();
    const say = (...ids: string[]) => ids.map((id) => lists.taken("arm", null, piece(0, true, ["x"], { id }), AT));
    say("a", "b", "c", "d");
    expect(say("b", "e", "f")).toEqual([true, true, true]);
    expect(
      lists
        .of("arm")
        .get(null)
        ?.map(({ id }) => id),
    ).toEqual(["b", "d", "e", "f"]);
    // As many may be on their way, however many were begun.
    for (const id of ["g", "h", "i", "j", "k"]) lists.taken("arm", null, piece(0, false, ["x"], { id }), AT);
    expect(lists.taken("arm", null, piece(1, true, ["y"], { id: "g" }), AT)).toBe(false);
    expect(lists.taken("arm", null, piece(1, true, ["y"], { id: "k" }), AT)).toBe(true);
  });
});
