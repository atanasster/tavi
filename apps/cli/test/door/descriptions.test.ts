import { delay, manifestText, waitFor } from "@tavi/test-support";
import { describe, expect, it } from "vitest";

import type { LinkConnection } from "../../src/features/door/connection.js";
import { manifestPieces, openDescriptions } from "../../src/features/door/descriptions.js";
import { boardSide, claimOf } from "../support/link-board.js";

const TEXT = manifestText({ about: "A sensor for the оранжерия." });
const piece = (n: number, text: string, last = false) => ({ type: "manifest" as const, n, text, last });

describe("a manifest in pieces", () => {
  it("is whole with its last piece, and may be begun again", () => {
    const take = manifestPieces(claimOf(TEXT));
    expect(take(piece(0, TEXT.slice(0, 10)))).toBe("more");
    expect(take(piece(0, TEXT.slice(0, 20)))).toBe("more");
    expect(take(piece(1, TEXT.slice(20, 30)))).toBe("more");
    expect(take(piece(2, TEXT.slice(30), true))).toEqual({ text: TEXT });
  });

  it("is wrong out of order, too long, too short, or of another digest", () => {
    for (const sent of [
      [piece(1, TEXT, true)],
      [piece(0, TEXT.slice(0, 10)), piece(2, TEXT.slice(10), true)],
      [piece(0, `${TEXT} `, true)],
      [piece(0, TEXT.slice(0, 10), true)],
      [piece(0, TEXT.replace("sensor", "sensar"), true)],
    ]) {
      const take = manifestPieces(claimOf(TEXT));
      expect(sent.map((one) => take(one)).at(-1)).toBe("wrong");
    }
  });
});

describe("what the boards say they are", () => {
  /** A board on a connection of its own, and how that was ended. */
  const board = (text: string) => {
    const at = { asked: 0, closed: undefined as string | undefined };
    const connection = {
      from: "192.168.1.30",
      send: () => (at.asked += 1) > 0,
      close: (error?: string) => (at.closed = error),
    } as unknown as LinkConnection;
    return Object.assign(at, { connection, claim: claimOf(text), pieces: boardSide(text).pieces(40) as ReturnType<typeof piece>[] });
  };
  const opened = (waitMs = 1_000) => {
    const log: string[] = [];
    return { log, descriptions: openDescriptions({ waitMs, log: (line) => log.push(line) }) };
  };

  it("is asked of the first with a manifest, and known of the next", async () => {
    const { descriptions } = opened();
    const [first, next] = [board(TEXT), board(TEXT)];
    const asked = descriptions.of(first.connection, first.claim);
    first.pieces.forEach(asked.take);
    const described = await asked.described;
    expect([described?.text, described?.device.description.about]).toEqual([TEXT, "A sensor for the оранжерия."]);
    const known = descriptions.of(next.connection, next.claim);
    expect([asked.isAsked, known.isAsked, first.asked, next.asked]).toEqual([true, false, 1, 0]);
    expect((await known.described)?.text).toBe(TEXT);
  });

  it("is asked once more for one that lost a piece on the way, and read no second time", async () => {
    const { descriptions, log } = opened();
    const one = board(TEXT);
    expect(one.pieces.length).toBeGreaterThan(3);
    const describing = descriptions.of(one.connection, one.claim);
    one.pieces.filter(({ n }) => n !== 1).forEach(describing.take);
    expect([one.asked, one.closed]).toEqual([2, undefined]);
    expect(one.pieces.map(describing.take)).toEqual(one.pieces.map(() => true));
    expect((await describing.described)?.text).toBe(TEXT);
    expect(one.pieces.map(describing.take)).toEqual(one.pieces.map(() => false));
    expect([one.asked, log]).toEqual([2, []]);
  });

  it("is let go of once it was asked three times", async () => {
    const { descriptions, log } = opened();
    const one = board(TEXT);
    const describing = descriptions.of(one.connection, one.claim);
    for (let sending = 0; sending < 3; sending += 1) one.pieces.filter(({ n }) => n !== 1).forEach(describing.take);
    expect(await describing.described).toBeUndefined();
    expect([one.asked, one.closed]).toEqual([3, "malformed"]);
    expect(log).toEqual(["door: the board at 192.168.1.30 was not let in: its manifest did not come whole, or is not the one it names"]);
  });

  it("ends the connection of one that says none in time, and of none that is gone by then", async () => {
    const { descriptions, log } = opened(20);
    const [mute, gone] = [board(TEXT), board(TEXT)];
    const describing = [mute, gone].map(({ connection, claim }) => descriptions.of(connection, claim));
    describing[1]?.stop();
    expect(await Promise.all(describing.map(({ described }) => described))).toEqual([undefined, undefined]);
    await waitFor(() => mute.closed !== undefined);
    await delay(20);
    expect([mute.closed, gone.closed]).toEqual(["malformed", undefined]);
    expect(log).toEqual(["door: the board at 192.168.1.30 was not let in: it did not say what it is"]);
  });
});
