import { readFileSync } from "node:fs";

import type { JoinEndpoint } from "@tavi/contracts";
import { describe, expect, it } from "vitest";

import type { joinSessionVectors } from "../../contracts/test/fixtures/join-vectors.mjs";
import { decodeMessage, encodeMessage } from "../src/protobuf.js";
import { NODE_JOIN } from "../src/node.js";
import { openUnitSession, type UnitCarrier } from "../src/session.js";

const { sessions } = JSON.parse(
  readFileSync(new URL("../../../docs/schemas/vectors/join-session.json", import.meta.url), "utf8"),
) as ReturnType<typeof joinSessionVectors>;

/** Answers each question with the next of `answers`, and keeps what was asked. */
function scripted(answers: readonly (string | "refused")[]) {
  const asked: { readonly endpoint: JoinEndpoint; readonly body: string }[] = [];
  const left = [...answers];
  const carrier: UnitCarrier = {
    ask: async (endpoint, body) => {
      asked.push({ endpoint, body: Buffer.from(body).toString("hex") });
      const next = left.shift();
      if (next === undefined) throw new Error("no answer");
      return next === "refused" ? next : Buffer.from(next, "hex");
    },
    close: () => undefined,
  };
  return { carrier, asked };
}

describe("a unit's session", () => {
  it.each(sessions)("says the bytes both ends agree on: $name", async ({ user, code, clientSecret, exchange, sealed }) => {
    const [who, unit] = sealed;
    const { carrier, asked } = scripted([exchange.response0, exchange.response1, unit?.bytes ?? ""]);
    const session = await openUnitSession(carrier, user, code, NODE_JOIN, { secret: Buffer.from(clientSecret, "hex") });
    if (typeof session === "string") throw new Error(session);
    expect(Buffer.from(await session.ask("tavi-join", Buffer.from(who?.text ?? ""))).toString("utf8")).toBe(unit?.text);
    expect(asked).toEqual([
      { endpoint: "prov-session", body: exchange.command0 },
      { endpoint: "prov-session", body: exchange.command1 },
      { endpoint: "tavi-join", body: who?.bytes },
    ]);
  });

  const [{ user, code, clientSecret, exchange, sealed }] = sessions as [(typeof sessions)[number]];
  const open = async (answers: readonly string[], with_ = code) => {
    const { carrier, asked } = scripted(answers);
    return { session: await openUnitSession(carrier, user, with_, NODE_JOIN, { secret: Buffer.from(clientSecret, "hex") }), asked };
  };

  it("tells a wrong code from a unit that begins none just now", async () => {
    expect((await open([exchange.response0, "refused"], "48151624")).session).toBe("code");
    expect((await open(["refused"])).session).toBe("later");
    // Espressif's TooManySessions.
    expect((await open(["100262070801aa01020803"])).session).toBe("later");
  });

  it("takes no unit that cannot show it has the code's verifier", async () => {
    // Its proof is another's: the last byte before the nonce is changed.
    const at = exchange.response1.length - 2 * 14 - 2;
    const forged = `${exchange.response1.slice(0, at)}${exchange.response1.slice(at, at + 2) === "00" ? "01" : "00"}${exchange.response1.slice(at + 2)}`;
    expect((await open([exchange.response0, forged])).session).toBe("code");
    // A public number that is none of the group's own would make the key one that anybody knows.
    const zero = Buffer.from(
      encodeMessage([
        [2, 2],
        [
          12,
          encodeMessage([
            [1, 1],
            [
              21,
              encodeMessage([
                [2, Buffer.alloc(384)],
                [3, Buffer.alloc(16, 1)],
              ]),
            ],
          ]),
        ],
      ]),
    ).toString("hex");
    await expect(open([zero])).rejects.toThrow("not usable");
    await expect(open([exchange.command0])).rejects.toThrow("something other than its half");
    // Its count, which anybody on the way can change, begins at 1.
    const counted = exchange.response1.replace("00000001", "ffffffff");
    expect(counted).not.toBe(exchange.response1);
    await expect(open([exchange.response0, counted])).rejects.toThrow("not usable");
  });

  it("is over once an answer is lost, cut short or changed", async () => {
    const reply = sealed[1]?.bytes ?? "";
    for (const [answer, why] of [
      [`${reply.slice(0, -2)}${reply.endsWith("00") ? "01" : "00"}`, "changed on its way"],
      ["00", "cut short"],
      ["refused", "did not take"],
      [undefined, "no answer"],
    ] as const) {
      const { session } = await open([exchange.response0, exchange.response1, ...(answer === undefined ? [] : [answer, reply])]);
      if (typeof session === "string") throw new Error(session);
      // Two at once go one after the other, and the second finds it over.
      const [first, second] = await Promise.allSettled([
        session.ask("tavi-join", Buffer.from("{}")),
        session.ask("tavi-join", Buffer.from("{}")),
      ]);
      expect(String((first as PromiseRejectedResult).reason)).toContain(why);
      expect(String((second as PromiseRejectedResult).reason)).toContain("is over");
    }
  });
});

describe("a protobuf message", () => {
  it("is read whole or not at all", () => {
    const inner = encodeMessage([[1, "Кафе"]]);
    const message = decodeMessage(
      Buffer.concat([
        encodeMessage([
          [1, 300],
          [2, 0],
          [15, inner],
        ]),
        // A field of eight bytes and one of four, which nobody asks for, and a number below zero in ten bytes.
        Buffer.from("290102030405060708" + "3501020304" + "18ccffffffffffffffff01", "hex"),
      ]),
    );
    expect([message.number(1), message.number(2), message.number(3), message.has(2), message.message(15).text(1)]).toEqual([
      300,
      0,
      -52,
      false,
      "Кафе",
    ]);
    for (const cut of ["0a05aa", "08ff", "29010203", "0b", "08ffffffffffffffffffffff01"])
      expect(() => decodeMessage(Buffer.from(cut, "hex")), cut).toThrow("cannot be read");
  });
});
