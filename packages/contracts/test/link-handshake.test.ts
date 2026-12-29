import { describe, expect, it } from "vitest";

import {
  MANIFEST_MAX_BYTES,
  linkCapabilityName,
  LinkCapabilitySchema,
  LinkClientMessageSchema,
  linkClassRefusal,
  linkHandshake,
  readLinkMessage,
  type LinkHandshakeStep,
  type LinkTransport,
} from "../src/index.js";

const HELLO = { type: "hello", link: 1, client: "ear", class: "W", board: "test", caps: 0 };
const TOKEN = "0".repeat(64);
const cap = (kind: string, fields: object = {}) => ({ type: "cap", cap: kind, ...fields });
const UNIT = { id: "0a".repeat(16), kind: "bench", store: "open" };
const BUTTON = cap("input", { id: "b1", control: "button" });

/** What a server makes of `said`, message by message: the last step. */
function open(transport: LinkTransport, ...said: readonly (object | string)[]): LinkHandshakeStep | undefined {
  const judge = linkHandshake(transport);
  return said.map((one) => judge(readLinkMessage(typeof one === "string" ? one : JSON.stringify(one), LinkClientMessageSchema))).at(-1);
}

describe("the link's handshake", () => {
  it("is over once as many capabilities came as the hello said", () => {
    expect(open("network", { ...HELLO, token: TOKEN })).toMatchObject({ state: "said", opening: { slots: [], refused: [] } });
    expect(open("network", { ...HELLO, token: TOKEN, caps: 2 }, BUTTON)).toEqual({ state: "more" });
    expect(open("network", { ...HELLO, ticket: TOKEN, unit: UNIT })).toMatchObject({ state: "said", opening: { hello: { unit: UNIT } } });
    expect(open("network", { ...HELLO, pair: "123456", caps: 2 }, BUTTON, cap("text"))).toMatchObject({
      state: "said",
      opening: { hello: { client: "ear", pair: "123456" }, slots: [{ slot: 0 }, { slot: 1, capability: { cap: "text" } }], refused: [] },
    });
  });

  it("refuses a capability and takes the rest, each still at its place", () => {
    expect(
      open(
        "network",
        { ...HELLO, token: TOKEN, caps: 5 },
        cap("camera", { id: "eye" }),
        BUTTON,
        { ...BUTTON, control: "mute" },
        cap("a thing of tomorrow"),
        cap("clock"),
      ),
    ).toMatchObject({
      opening: {
        slots: [
          { slot: 1, capability: { control: "button" } },
          { slot: 4, capability: { cap: "clock" } },
        ],
        refused: [
          { id: "cap-0", reason: "malformed" },
          { id: "b1", reason: "duplicate" },
          { id: "cap-3", reason: "malformed" },
        ],
      },
    });
  });

  it("takes a serial board by its cable alone, with what its line can carry", () => {
    const board = { ...HELLO, class: "S", caps: 3 };
    expect(open("serial", board, BUTTON, cap("text"), cap("battery"))).toMatchObject({
      opening: { slots: [{ slot: 0 }, { slot: 2 }], refused: [{ id: "text", reason: "class" }] },
    });
    // The bytes a board says as it starts are answered, and its hello still waited for.
    expect(open("serial", "optiboot")).toEqual({ state: "again", error: "malformed" });
    expect(open("serial", "optiboot", { ...board, caps: 0, maxLine: 128 })).toMatchObject({ state: "said" });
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
    expect(open("network", BUTTON)).toEqual({ state: "refused", error: "order" });
    expect(open("network", { ...HELLO, token: TOKEN, caps: 1 }, { type: "pong", n: 1 })).toEqual({ state: "refused", error: "order" });
    expect(open("network", { ...HELLO, link: 2 })).toEqual({ state: "refused", error: "version" });
    expect(open("network", "not json")).toEqual({ state: "refused", error: "malformed" });
    // A unit that asks to be added is called back over the network, and is no client yet: on a cable it has no address.
    const asks = { type: "asks", link: 1, unit: UNIT.id, port: 80 };
    expect(open("network", asks)).toEqual({ state: "asks", unit: UNIT.id, port: 80 });
    expect(open("network", asks, { ...HELLO, token: TOKEN })).toEqual({ state: "asks", unit: UNIT.id, port: 80 });
    const commit = "5c".repeat(32);
    expect(open("network", { ...asks, commit })).toEqual({ state: "asks", unit: UNIT.id, port: 80, commit });
    // Its value comes after, and never first.
    expect(open("network", { type: "reveal", nonce: commit })).toEqual({ state: "refused", error: "order" });
    expect(open("serial", asks)).toEqual({ state: "refused", error: "order" });
    expect(open("network", { ...HELLO, token: TOKEN, caps: 1 }, asks)).toEqual({ state: "refused", error: "order" });
    // On a cable what cannot be read is a board starting; what can be is one that does not wait its turn.
    expect(open("serial", BUTTON)).toEqual({ state: "refused", error: "order" });
  });

  it("refuses a binary frame, before the hello and after it", () => {
    expect(linkHandshake("network")("frame")).toEqual({ state: "refused", error: "order" });
    const judge = linkHandshake("network");
    expect(judge(readLinkMessage(JSON.stringify({ ...HELLO, token: TOKEN, caps: 1 }), LinkClientMessageSchema))).toEqual({ state: "more" });
    expect(judge("frame")).toEqual({ state: "refused", error: "order" });
  });

  it("is over with its last step, whatever comes after", () => {
    const hello = { ...HELLO, token: TOKEN };
    expect(open("network", BUTTON, hello)).toEqual({ state: "refused", error: "order" });
    expect(open("network", { ...hello, caps: 1 }, BUTTON, cap("text"))).toMatchObject({ opening: { slots: [{ slot: 0 }], refused: [] } });
  });

  it("judges a capability's class first, and one refused for it takes no name", () => {
    const board = { ...HELLO, class: "S", caps: 2 };
    const face = cap("display", { id: "b1" });
    const refused = [{ id: "b1", reason: "class" }];
    expect(open("serial", board, face, BUTTON)).toMatchObject({ opening: { slots: [{ slot: 1 }], refused } });
    expect(open("serial", board, BUTTON, face)).toMatchObject({ opening: { slots: [{ slot: 0 }], refused } });
  });
});

describe("a capability's class", () => {
  it("is every one but a line too short for it", () => {
    const kinds = LinkCapabilitySchema.options.map((option) => option.shape.cap.value);
    expect(kinds).toHaveLength(20);
    expect(kinds.filter((kind) => linkClassRefusal("S", kind) === undefined)).toEqual(["sensor", "input", "cue", "battery", "manifest"]);
    for (const kind of kinds) expect([linkClassRefusal("W", kind), linkClassRefusal("L", kind)]).toEqual([undefined, undefined]);
  });

  it("tells of a manifest in a line the smallest board can send", () => {
    const claim = { type: "cap", cap: "manifest", digest: "f".repeat(64), bytes: MANIFEST_MAX_BYTES };
    expect(`${JSON.stringify(claim)}\n`.length).toBeLessThanOrEqual(128);
  });

  it("names itself, or is named by its kind", () => {
    expect(linkCapabilityName({ type: "cap", cap: "display", id: "face" })).toBe("face");
    expect(linkCapabilityName({ type: "cap", cap: "wake", word: "tavi" })).toBe("wake");
  });
});
