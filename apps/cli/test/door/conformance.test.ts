import { readFileSync } from "node:fs";

import { canonicalJson, decodeLinkHeader, encodeLinkFrame, LINK_HEADER_BYTES, LINK_JPEG_MAX_BYTES, type LinkHeader } from "@tavi/contracts";
import { sha256Hex } from "@tavi/node-kit";
import { waitFor } from "@tavi/test-support";
import { describe, expect, it } from "vitest";

import { door, greenhouse, joined } from "../support/door-home.js";
import { dialDoor, household, type LinkClient } from "../support/link-client.js";

/** The link as it is published, spoken to `tavi door serve` over the wire by a board that is not its own code. */
interface Said {
  readonly name: string;
  readonly from: "client" | "hub";
  readonly message: { readonly type: string; readonly [field: string]: unknown };
  readonly error?: string;
}
const published = <T>(file: string): T =>
  JSON.parse(readFileSync(new URL(`../../../../docs/schemas/vectors/${file}`, import.meta.url), "utf8")) as T;
const { accept, refuse } = published<{ accept: readonly Said[]; refuse: readonly Said[] }>("link-messages.json");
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
  for (const one of LAST_SAID) board.send(one);
  await waitFor(() => {
    const [first, last] = since().slice(-2);
    return first?.["error"] === "malformed" && last?.["error"] === "unknown";
  });
  return since().slice(0, -2);
}

const HELLO = { type: "hello", link: 1, client: "stranger", class: "W", board: "test", caps: 1, token: "0".repeat(64) };
/** What a connection that says all this is told as it is let go. */
async function letGo({ port, root }: { port: number; root: string }, ...said: (object | Uint8Array)[]) {
  const board = await dialDoor(port, root);
  for (const one of said) board.socket.send(one instanceof Uint8Array ? one : JSON.stringify(one));
  await board.closed;
  return errors(board);
}
const fatal = (error: string | undefined) => [{ type: "error", error, fatal: true }];

describe("the link, as a board that knows only what is published speaks it", () => {
  it("is refused what the link refuses, before it is let in", async () => {
    const home = await greenhouse();
    for (const { name, message, error } of ofType(refuse, "hello")) expect(await letGo(home, message), name).toEqual(fatal(error));
    for (const { name, message } of ofType(accept, "hello")) {
      // Read, and its code, ticket or token is nobody's.
      const caps = Array.from({ length: Number(message["caps"]) }, (_, n) => ({
        type: "cap",
        cap: "input",
        id: `b${String(n)}`,
        control: "button",
      }));
      expect(await letGo(home, message, ...caps), name).toEqual(fatal(message["token"] === undefined ? "pair" : "token"));
    }
    const picture = encodeLinkFrame({ channel: "still", slot: 0, last: false, tick: 1, ageMs: 0, ref: 1 }, Buffer.from([0xff, 0xd8, 0xff]));
    expect(await letGo(home, picture)).toEqual(fatal("order"));
    expect(await letGo(home, HELLO, picture)).toEqual(fatal("order"));
    expect(await letGo(home, HELLO, { type: "health", uptime: 1 })).toEqual(fatal("order"));
    expect(await letGo(home, HELLO, HELLO)).toEqual(fatal("order"));
  });

  it("is told by name of what it cannot declare, and is let in with the rest", async () => {
    const home = await greenhouse();
    // The wake word is refused for now.
    const [asIs, unfit] = [ofType(accept, "cap"), ofType(refuse, "cap")];
    for (const [index, { name, message }] of [...asIs, ...unfit].entries()) {
      const board = await joined(home, "ear", [message]);
      const told = board.messages.filter(({ type }) => type === "refuse");
      const expected =
        index >= asIs.length
          ? [{ type: "refuse", id: "cap-0", reason: "malformed" }]
          : message["cap"] === "wake"
            ? [{ type: "refuse", id: "wake", reason: "later" }]
            : [];
      expect(told, name).toEqual(expected);
      expect(errors(board), name).toEqual([]);
      board.socket.close();
      await board.closed;
    }
  });

  it("may say all that the link has, is told what of it was not taken, and stays", async () => {
    const home = await greenhouse();
    const screens = ["text", "clock", "brief", "remind", "live", "card", "battery"].map((cap) => ({ cap }));
    const board = await joined(home, "desk", [
      { cap: "sensor", id: "tof", family: "range", rateHz: 10, bearingDeg: 0, fieldDeg: 27 },
      { cap: "sensor", id: "radar", family: "radar", rateHz: 10 },
      { cap: "input", id: "b1", control: "button" },
      { cap: "input", id: "mute", control: "mute" },
      { cap: "motion", id: "base" },
      ...screens,
      { cap: "pages", holds: 1 },
      { cap: "manifest", digest: "5e".repeat(32), bytes: 900 },
    ]);
    const plain = await joined(home, "plain");
    const say = async (to: LinkClient, message: object) => await answered(to, () => to.send(message));
    const refusal = (error: string) => [{ type: "error", error, fatal: false }];
    for (const { name, message } of fromBoards(accept).filter(({ message }) => message.type !== "hello" && message.type !== "cap")) {
      // It carries nobody's lines, sends another manifest than it said, and is no unit, which alone takes a new root or leaves.
      const unasked = ["sub", "manifest", "trusts", "leaving"].includes(message.type);
      // Nor was it asked to do anything, and it shows no home.
      const answers = ["accept", "progress", "result", "open", "switch"].includes(message.type);
      expect(await say(board, message), name).toEqual(unasked ? refusal("malformed") : answers ? refusal("unknown") : []);
      if (["say", "answer", "line", "reading", "catalog", "faults", "applied", "seen", "arrange"].includes(message.type))
        expect(await say(plain, message), name).toEqual(refusal("unknown"));
    }
    const later = fromBoards(refuse).filter(({ message }) => message.type !== "hello" && message.type !== "cap");
    for (const { name, message, error } of later) expect(await say(board, message), name).toEqual(refusal(error ?? ""));
    const carrier = await joined(home, "carrier", [
      { cap: "gateway", max: 2 },
      { cap: "display", id: "face" },
    ]);
    for (const { name, message } of ofType(accept, "sub")) expect(await say(carrier, message), name).toEqual([]);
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
    const slots = { still: 0, stream: 0, "sound-in": 1, "sound-out": 1 };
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
      expect(await refused(framed(header, 1 - slots[channel], payloads[channel])), name).toEqual(["malformed"]);
      expect(await refused(framed(header, 2, payloads[channel])), name).toEqual(["malformed"]);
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

    const text = canonicalJson({ manifest: 1, device: { model: "ear-one" } });
    const says = { cap: "manifest", digest: sha256Hex(text), bytes: Buffer.byteLength(text) };
    const first = await joined(home, "ear", [says]);
    const token = first.messages.find(({ type }) => type === "paired")?.["token"];
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    await waitFor(() => first.messages.some(({ type }) => type === "want"));
    const half = Math.floor(text.length / 2);
    first.send({ type: "manifest", n: 0, text: text.slice(0, half), last: false });
    first.send({ type: "manifest", n: 1, text: text.slice(half), last: true });
    await waitFor(async () => (await home.device("show", "greenhouse")).out.includes("ear-one"));

    const back = async () => {
      const board = await dialDoor(home.port, home.root);
      board.send({ ...HELLO, client: "ear", token });
      board.send({ type: "cap", ...says });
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
    expect(again.messages.some(({ type }) => type === "paired" || type === "want")).toBe(false);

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
