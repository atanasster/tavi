import { readFileSync } from "node:fs";

import { canonicalJson, decodeLinkHeader, encodeLinkFrame, LINK_HEADER_BYTES, LINK_JPEG_MAX_BYTES, type LinkHeader } from "@tavi/contracts";
import { manifestText, waitFor } from "@tavi/test-support";
import { describe, expect, it } from "vitest";

import { door, greenhouse, joined } from "../support/door-home.js";
import { boardSide } from "../support/link-board.js";
import { dialDoor, household, type LinkClient } from "../support/link-client.js";

/** The link as it is published, spoken to `tavi door serve` over the wire by a board that is not its own code. */
interface Said {
  readonly name: string;
  readonly from: "client" | "hub";
  readonly message: { readonly type: string; readonly [field: string]: unknown };
  /** What it is by the names of its manifest, where those are not its own. */
  readonly means?: { readonly type: string };
  readonly error?: string;
}
const published = <T>(file: string): T =>
  JSON.parse(readFileSync(new URL(`../../../../docs/schemas/vectors/${file}`, import.meta.url), "utf8")) as T;
const { manifest, accept, pass, refuse } = published<Record<"accept" | "pass" | "refuse", readonly Said[]> & { readonly manifest: object }>(
  "link-messages.json",
);
/** What the board is that says them. */
const BENCH = canonicalJson(manifest);
const fromBoards = (said: readonly Said[]) => said.filter(({ from }) => from === "client");
const ofType = (said: readonly Said[], ...types: string[]) => fromBoards(said).filter(({ message }) => types.includes(message.type));

/** Answered `malformed`, then `unknown`: no one message is answered with both. */
const LAST_SAID = [{ type: "nothing-the-link-has" }, { type: "line", id: "no-such-tunnel", text: "x" }];
const errors = ({ messages }: LinkClient) => messages.filter(({ type }) => type === "error");
/** The errors that `send` is answered with: what follows it is sure to be answered, and by no one message. */
async function answered(board: LinkClient, send: () => void) {
  const before = errors(board).length;
  const since = () => errors(board).slice(before);
  send();
  for (const one of LAST_SAID) board.sendRaw(one);
  await waitFor(() => {
    const [first, last] = since().slice(-2);
    return first?.["error"] === "malformed" && last?.["error"] === "unknown";
  });
  return since().slice(0, -2);
}

const [HELLO = {}, HAS = {}] = boardSide().opening({ client: "stranger", token: "0".repeat(64) });
/** What a connection that says all this is told as it is let go. */
async function letGo({ port, root }: { port: number; root: string }, ...said: (object | Uint8Array)[]) {
  const board = await dialDoor(port, root);
  for (const one of said) board.socket.send(one instanceof Uint8Array ? one : JSON.stringify(one));
  await board.closed;
  return errors(board);
}
/** What is only said before a client is let in. */
const OPENING = ["hello", "has", "asks", "reveal"];
/** The board `client` that is what this manifest says. */
async function joinedAs(home: Awaited<ReturnType<typeof greenhouse>>, client: string, text: string): Promise<LinkClient> {
  const pair = /the code (\d{6})/.exec((await home.device("pair", "greenhouse")).out)?.[1];
  const board = await dialDoor(home.port, home.root);
  board.introduce({ client, pair }, text);
  await waitFor(() => board.messages.some(({ type }) => type === "welcome"));
  return board;
}
const fatal = (error: string | undefined) => [{ type: "error", error, fatal: true }];

describe("the link, as a board that knows only what is published speaks it", () => {
  it("is refused what the link refuses, before it is let in", async () => {
    const home = await greenhouse();
    for (const { name, message, error } of ofType(refuse, "hello")) expect(await letGo(home, message), name).toEqual(fatal(error));
    for (const { name, message } of ofType(accept, "hello")) {
      // Read, and its code, ticket or token is nobody's.
      expect(await letGo(home, message, HAS), name).toEqual(fatal(message["token"] === undefined ? "pair" : "token"));
    }
    const picture = encodeLinkFrame({ channel: "still", slot: 0, last: false, tick: 1, ageMs: 0, ref: 1 }, Buffer.from([0xff, 0xd8, 0xff]));
    expect(await letGo(home, picture)).toEqual(fatal("order"));
    expect(await letGo(home, HELLO, picture)).toEqual(fatal("order"));
    expect(await letGo(home, HELLO, { type: "report", v: { "0/51/2": 1 }, ageMs: 0 })).toEqual(fatal("order"));
    expect(await letGo(home, HELLO, HELLO)).toEqual(fatal("order"));
  });

  it("is told by name of what is not taken for now, and is let in with the rest", async () => {
    const home = await greenhouse();
    const ear = await joined(home, "ear", [{ cap: "wake", word: "tavi" }]);
    expect(ear.messages.filter(({ type }) => type === "refuse")).toEqual([{ type: "refuse", id: "wake", reason: "later" }]);
    expect(errors(ear)).toEqual([]);
  });

  it("may say all that the link has, is told what of it was not taken, and stays", async () => {
    const home = await greenhouse();
    const board = await joinedAs(home, "desk", BENCH);
    const plain = await joined(home, "plain");
    const say = async (to: LinkClient, message: object) => await answered(to, () => to.sendRaw(message));
    const refusal = (error: string) => [{ type: "error", error, fatal: false }];
    const inside = (said: readonly Said[]) => fromBoards(said).filter(({ message }) => !OPENING.includes(message.type));
    for (const { name, message, means = message } of inside(accept)) {
      // It is no unit, which alone takes a new root or leaves, and was asked for its manifest before.
      const unasked = ["manifest", "trusts", "leaving"].includes(means.type);
      // Nor was it asked to do anything, and no controller of its goes by that name.
      const answers = ["accept", "progress", "result", "line"].includes(means.type);
      expect(await say(board, message), name).toEqual(unasked ? refusal("malformed") : answers ? refusal("unknown") : []);
      // One that has no such place says nothing by it: it may be of a manifest to come.
      if (message.type === "report" || message.type === "event")
        expect(await say(plain, message), name).toEqual(means.type === "leaving" ? refusal("malformed") : []);
    }
    for (const { name, message } of inside(pass)) expect(await say(board, message), name).toEqual([]);
    for (const { name, message, error } of inside(refuse)) expect(await say(board, message), name).toEqual(refusal(error ?? ""));
    const carrier = await joined(home, "carrier", [{ cap: "display", id: "face" }]);
    expect(await say(carrier, { type: "line", id: "face", text: "x" })).toEqual([]);
    expect([board, plain, carrier].map(({ socket }) => socket.readyState === socket.OPEN)).toEqual([true, true, true]);
  });

  it("may send the frames its parts make, and no others", async () => {
    const home = await greenhouse();
    const board = await joined(home, "eye", [
      { cap: "camera", id: "door", width: 640, height: 480, fps: 5 },
      { cap: "audio.in", id: "mic", rate: 16_000, echo: "none" },
    ]);
    const headers = published<{
      accept: readonly {
        readonly name: string;
        readonly header: string;
        readonly fields: Omit<LinkHeader, "last"> & { readonly version: number; readonly flags: number };
      }[];
      refuse: readonly { readonly name: string; readonly header: string }[];
      payloads: {
        readonly accepted: readonly { readonly name: string; readonly channel: "still" | "sound-in"; readonly bytes: number }[];
        readonly refused: readonly {
          readonly name: string;
          readonly channel: LinkHeader["channel"];
          readonly payload?: string;
          readonly bytes?: number;
        }[];
      };
    }>("link-headers.json");
    const payloads = {
      still: Buffer.from([0xff, 0xd8, 0xff]),
      stream: Buffer.from([0xff, 0xd8, 0xff]),
      "sound-in": Buffer.alloc(640),
      "sound-out": Buffer.alloc(640),
    };
    const [eye, mic] = [board.slotOf("camera"), board.slotOf("audio.in")];
    const slots = { still: eye, stream: eye, "sound-in": mic, "sound-out": mic };
    const refused = async (frame: Uint8Array) => (await answered(board, () => board.socket.send(frame))).map(({ error }) => error);
    /** The published bytes, for a slot of this board's. */
    const framed = (header: string, slot: number, payload: Uint8Array) => {
      const bytes = Buffer.from(header, "hex");
      bytes[2] = slot;
      return Buffer.concat([bytes, payload]);
    };
    for (const { name, header, fields } of headers.accept) {
      const read = decodeLinkHeader(framed(header, fields.slot, Buffer.alloc(1)));
      const { version: _version, flags, ...rest } = fields;
      expect(read, name).toMatchObject({ ok: true, header: { ...rest, last: flags === 1 } });
      const { channel } = fields;
      // Sound to play is the door's to send.
      expect(await refused(framed(header, slots[channel], payloads[channel])), name).toEqual(channel === "sound-out" ? ["malformed"] : []);
      expect(await refused(framed(header, eye + mic - slots[channel], payloads[channel])), name).toEqual(["malformed"]);
      expect(await refused(framed(header, 99, payloads[channel])), name).toEqual(["malformed"]);
    }
    // Each would be taken, were it not for its header.
    for (const { name, header } of headers.refuse) {
      const bytes = Buffer.from(header, "hex");
      const channel = bytes[1] === 3 ? "sound-in" : "still";
      const sent = bytes.length < LINK_HEADER_BYTES ? bytes : framed(header, slots[channel], payloads[channel]);
      expect(await refused(sent), name).toEqual(["malformed"]);
    }
    for (const { name, channel, bytes } of headers.payloads.accepted) {
      const payload = Buffer.alloc(bytes);
      payload.set(payloads[channel]);
      const header = { channel, slot: slots[channel], last: false, tick: 1, ageMs: 0, ref: 0 };
      expect(await refused(encodeLinkFrame(header, payload)), name).toEqual([]);
    }
    for (const { name, channel, payload, bytes } of headers.payloads.refused) {
      const frame = Buffer.concat([payloads[channel], Buffer.alloc((bytes ?? 0) - Math.min(bytes ?? 0, payloads[channel].length))]);
      const header = { channel, slot: slots[channel], last: false, tick: 1, ageMs: 0, ref: 0 };
      const sent = encodeLinkFrame(header, payload === undefined ? frame : Buffer.from(payload, "hex"));
      // One over the largest there is ends the connection, whatever it is.
      if (sent.length <= LINK_HEADER_BYTES + LINK_JPEG_MAX_BYTES) expect(await refused(sent), name).toEqual(["malformed"]);
      else {
        const other = await joined(home, `over-${channel}`);
        other.socket.send(sent);
        expect(await other.closed, name).toBe(1009);
      }
    }
  });

  it("trusts the household's root and the door's one name, comes back with its token, and is refused once forgotten", async () => {
    const home = await greenhouse();
    await expect(dialDoor(home.port, household().root.certificate)).rejects.toThrow();
    await expect(dialDoor(home.port, home.root, { servername: "study.local" })).rejects.toThrow("study.local");
    await expect(dialDoor(home.port, home.root, { path: "/" })).rejects.toThrow();
    await expect(dialDoor(home.port, home.root, { headers: { origin: "https://127.0.0.1" } })).rejects.toThrow();

    const text = manifestText({ device: { model: "ear-one" } });
    const first = await joinedAs(home, "ear", text);
    const token = first.messages.find(({ type }) => type === "paired")?.["token"];
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    expect(first.asked).toBe(1);
    await waitFor(async () => (await home.device("show", "greenhouse")).out.includes("ear-one"));

    const back = async () => {
      const board = await dialDoor(home.port, home.root);
      board.introduce({ client: "ear", token }, text);
      return board;
    };
    // Here already: it is to dial again, and keeps its token.
    const early = await back();
    await early.closed;
    expect(errors(early)).toEqual(fatal("busy"));
    first.socket.close();
    await first.closed;
    const again = await back();
    await waitFor(() => again.messages.some(({ type }) => type === "named"));
    // It says the same of itself, and is not asked for it again.
    expect([again.asked, again.messages.some(({ type }) => type === "paired")]).toEqual([0, false]);

    // Turned off and on, the door is the one it knows.
    await door(home.directory, "off");
    await again.closed;
    await door(home.directory, "on");
    let board = await waitForDoor(back);
    await waitFor(() => board.messages.some(({ type }) => type === "welcome"));
    await home.device("forget", "greenhouse", "ear");
    await board.closed;
    expect(errors(board)).toEqual(fatal("token"));
    board = await back();
    await board.closed;
    expect(errors(board)).toEqual(fatal("token"));
  });
});

/** Dials until the door listens again. */
async function waitForDoor(dial: () => Promise<LinkClient>): Promise<LinkClient> {
  let board: LinkClient | undefined;
  await waitFor(async () => {
    board = await dial().catch(() => undefined);
    return board !== undefined;
  });
  if (board === undefined) throw new Error("the door did not open again");
  return board;
}
