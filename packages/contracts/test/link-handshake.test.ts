import { describe, expect, it } from "vitest";

import {
  LinkClientWireSchema,
  linkHandshake,
  MANIFEST_MAX_BYTES,
  plainOfClient,
  readLinkMessage,
  type LinkHandshakeStep,
  type LinkHeard,
  type LinkTransport,
} from "../src/index.js";

const HELLO = { type: "hello", link: 2, client: "ear", class: "W", board: "test" };
const TOKEN = "0".repeat(64);
const HAS = { type: "has", digest: "5e".repeat(32), bytes: 640 };
const UNIT = { id: "0a".repeat(16), kind: "bench", store: "open" };
const PRESS = { type: "event", p: "1/59/1", v: { 0: 1 }, ageMs: 0 };

/** What came, as the door reads it before it knows the manifest. */
function heard(one: object | string): LinkHeard {
  const read = readLinkMessage(typeof one === "string" ? one : JSON.stringify(one), LinkClientWireSchema);
  if (!read.ok) return read;
  const message = plainOfClient(read.message);
  return message === undefined ? "early" : { ok: true, message };
}
/** What a server makes of `said`, message by message: the last step. */
function open(transport: LinkTransport, ...said: readonly (object | string)[]): LinkHandshakeStep | undefined {
  const judge = linkHandshake(transport);
  return said.map((one) => judge(heard(one))).at(-1);
}

describe("the link's handshake", () => {
  it("is over once the client said who it is and which manifest it has", () => {
    const { digest, bytes } = HAS;
    expect(open("network", { ...HELLO, token: TOKEN })).toEqual({ state: "more" });
    expect(open("network", { ...HELLO, token: TOKEN }, HAS)).toMatchObject({
      state: "said",
      opening: { hello: { client: "ear", token: TOKEN }, claim: { digest, bytes } },
    });
    expect(open("network", { ...HELLO, ticket: TOKEN, unit: UNIT }, HAS)).toMatchObject({ opening: { hello: { unit: UNIT } } });
    expect(open("network", { ...HELLO, pair: "123456" }, HAS)).toMatchObject({ opening: { hello: { pair: "123456" } } });
  });

  it("takes a serial board by its cable alone, and waits out what it says as it starts", () => {
    const board = { ...HELLO, class: "S" };
    expect(open("serial", board, HAS)).toMatchObject({ state: "said" });
    expect(open("serial", "optiboot")).toEqual({ state: "again", error: "malformed" });
    expect(open("serial", "optiboot", { ...board, maxLine: 128 }, HAS)).toMatchObject({ state: "said" });
  });

  it("refuses a client its class or its proof keeps out", () => {
    for (const [transport, hello] of [
      ["network", HELLO],
      ["network", { ...HELLO, class: "S" }],
      ["network", { ...HELLO, class: "S", token: TOKEN }],
      ["network", { ...HELLO, token: TOKEN, maxLine: 512 }],
      ["serial", { ...HELLO, class: "S", ticket: TOKEN, unit: UNIT }],
      ["serial", { ...HELLO, class: "S", token: TOKEN }],
      ["serial", { ...HELLO, class: "L", token: TOKEN }],
    ] as const)
      expect(open(transport, hello), JSON.stringify([transport, hello])).toEqual({ state: "refused", error: "malformed" });
  });

  it("refuses what comes out of order, and a link it does not speak", () => {
    expect(open("network", HAS)).toEqual({ state: "refused", error: "order" });
    expect(open("network", PRESS)).toEqual({ state: "refused", error: "order" });
    expect(open("network", { ...HELLO, token: TOKEN }, { type: "pong", n: 1 })).toEqual({ state: "refused", error: "order" });
    expect(open("network", { ...HELLO, token: TOKEN }, PRESS)).toEqual({ state: "refused", error: "order" });
    expect(open("network", { ...HELLO, link: 1 })).toEqual({ state: "refused", error: "version" });
    expect(open("network", "not json")).toEqual({ state: "refused", error: "malformed" });
    expect(open("network", { ...HELLO, token: TOKEN }, { ...HAS, bytes: 0 })).toEqual({ state: "refused", error: "malformed" });
    // A unit that asks to be added is called back over the network, and is no client yet: on a cable it has no address.
    const asks = { type: "asks", link: 2, unit: UNIT.id, port: 80 };
    expect(open("network", asks)).toEqual({ state: "asks", unit: UNIT.id, port: 80 });
    expect(open("network", asks, { ...HELLO, token: TOKEN })).toEqual({ state: "asks", unit: UNIT.id, port: 80 });
    const commit = "5c".repeat(32);
    expect(open("network", { ...asks, commit })).toEqual({ state: "asks", unit: UNIT.id, port: 80, commit });
    // Its value comes after, and never first.
    expect(open("network", { type: "reveal", nonce: commit })).toEqual({ state: "refused", error: "order" });
    expect(open("serial", asks)).toEqual({ state: "refused", error: "order" });
    expect(open("network", { ...HELLO, token: TOKEN }, asks)).toEqual({ state: "refused", error: "order" });
    // On a cable what cannot be read is a board starting; what can be is one that does not wait its turn.
    expect(open("serial", PRESS)).toEqual({ state: "refused", error: "order" });
  });

  it("refuses a binary frame, before the hello and after it", () => {
    expect(linkHandshake("network")("early")).toEqual({ state: "refused", error: "order" });
    const judge = linkHandshake("network");
    expect(judge(heard({ ...HELLO, token: TOKEN }))).toEqual({ state: "more" });
    expect(judge("early")).toEqual({ state: "refused", error: "order" });
  });

  it("is over with its last step, whatever comes after", () => {
    const hello = { ...HELLO, token: TOKEN };
    expect(open("network", HAS, hello)).toEqual({ state: "refused", error: "order" });
    expect(open("network", hello, HAS, hello)).toMatchObject({ state: "said" });
  });

  it("tells of a manifest in a line the smallest board can send", () => {
    const claim = { type: "has", digest: "f".repeat(64), bytes: MANIFEST_MAX_BYTES };
    expect(`${JSON.stringify(claim)}\n`.length).toBeLessThanOrEqual(128);
  });
});
