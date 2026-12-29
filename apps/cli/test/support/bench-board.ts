import { canonicalJson, encodeLinkFrame, type LinkChannel } from "@tavi/contracts";
import { sha256Hex, sleep } from "@tavi/node-kit";

import type { AtTheBoard } from "../../src/features/door/link-check.js";
import { dialDoor, type LinkClient } from "./link-client.js";

const MANIFEST = canonicalJson({
  manifest: 1,
  device: { model: "bench" },
  readings: [
    { id: "soil", quantity: "soilMoisture", unit: "%", everyS: { min: 1, max: 1 } },
    { id: "rain", quantity: "rainfallMm", unit: "mm", everyS: { min: 1, max: 3_600 } },
  ],
  events: [
    { id: "sink", kind: "safety.water" },
    { id: "b1", kind: "button.pressed" },
  ],
  settings: [{ id: "volume", level: "preference", type: "integer", min: 0, max: 100, default: 60, unit: "%" }],
  tools: [{ name: "tare", description: "Sets it to zero.", inputSchema: { type: "object", properties: {} }, exec: { class: "write" } }],
});
export const EVERYTHING = [
  { cap: "camera", id: "eye", width: 640, height: 480, fps: 5 },
  { cap: "audio.in", id: "mic", rate: 16_000, echo: "none" },
  { cap: "audio.out", id: "mouth", rate: 16_000 },
  { cap: "sensor", id: "air", family: "air", rateHz: 50 },
  { cap: "input", id: "top", control: "button" },
  { cap: "cue", confirm: true },
  { cap: "gateway", max: 2 },
  { cap: "motion", id: "wheels" },
  ...["battery", "text", "clock", "brief", "remind", "live", "card"].map((cap) => ({ cap })),
  { cap: "manifest", digest: sha256Hex(MANIFEST), bytes: Buffer.byteLength(MANIFEST) },
];
const TOUCH = { type: "sensor", part: "pad", ageMs: 0, reading: { type: "pad", pressed: true } };
/** What a client that conforms to nothing gets wrong, each a part of it. */
export interface Faults {
  readonly trustsAnyone?: boolean;
  readonly comesBack?: boolean;
  /** It dials with a token that was refused: once more, or for ever. */
  readonly insists?: "once" | "always";
  /** Its microphone sends so many frames and no more. */
  readonly dies?: number;
  /** Its microphone sends on when it is told to stop. */
  readonly goesOn?: boolean;
  /** It sends what no server can read. */
  readonly garbles?: boolean;
  readonly still?: number;
  readonly fps?: number;
  readonly loses?: number;
  readonly pressAgeMs?: number;
  readonly level?: boolean;
  /** It sends its reading under an id its manifest does not have. */
  readonly misnames?: boolean;
  /** Of its sensor that says a state it says nothing, says it under an id its manifest does not have, or is gone once that is not taken. */
  readonly states?: "silent" | "misnamed" | "offended";
  /** What it answers a call of a tool it does not have: nothing at all, or that it takes it. */
  readonly calls?: "silent" | "takes";
  /** It never says what its setting has, or takes one it does not have. */
  readonly settings?: "silent" | "takes";
  /** No fault: its pad is touched before anybody is asked to. */
  readonly touched?: boolean;
}

/** A client on the network that does what the link asks of it, but for its faults. */
export function benchBoard(port: number, root: string, proof: object, caps: readonly object[], faults: Faults = {}) {
  let [stopped, token]: [boolean, string | undefined] = [false, undefined];
  let client: LinkClient | undefined;
  const clients: LinkClient[] = [];
  let refusals = 0;
  const timers = new Set<NodeJS.Timeout>();
  const every = (ms: number, act: () => void): (() => void) => {
    const timer = setInterval(act, ms);
    timers.add(timer);
    return () => clearInterval(timer);
  };
  const quiet = (): void => {
    for (const timer of timers) clearInterval(timer);
    timers.clear();
  };
  const frame = (channel: LinkChannel, slot: number, tick: number, ref: number, payload: Uint8Array): void =>
    client?.socket.send(encodeLinkFrame({ channel, slot, last: false, tick, ageMs: 5, ref }, payload));
  const jpeg = Uint8Array.of(0xff, 0xd8, 0xff, 0xd9);
  const live = (now: LinkClient): void => {
    let streams = (): void => undefined;
    let listens = (): void => undefined;
    every(10, () =>
      now.send({ type: "sensor", part: "air", ageMs: 0, reading: { type: "quantity", quantity: "temperatureC", value: 20 } }),
    );
    every(40, () => now.send({ type: "health", uptime: 1, ...(faults.level === false ? {} : { batteryPct: 80 }) }));
    if (caps.some((one) => "cap" in one && one.cap === "manifest"))
      every(50, () => now.send({ type: "reading", id: faults.misnames === true ? "sol" : "soil", value: 31.5, ageMs: 0 }));
    if (caps.some((one) => "cap" in one && one.cap === "manifest") && faults.states !== "silent")
      now.send({ type: "event", id: faults.states === "misnamed" ? "sin" : "sink", ageMs: 0, data: { on: false } });
    if (faults.touched === true) now.send(TOUCH);
    if (caps.some((one) => "cap" in one && one.cap === "manifest") && faults.settings !== "silent")
      now.send({ type: "applied", id: "volume", value: 60, status: "applied" });
    if (faults.garbles === true) {
      now.send({ type: "shout", text: "a secret" });
      now.socket.send(Uint8Array.of(1, 2));
    }
    if (caps.some((one) => "cap" in one && one.cap === "gateway")) now.send({ type: "sub", client: "uno", line: "1 1 hello" });
    now.socket.on("message", (data: Buffer, binary: boolean) => {
      if (binary) return;
      const message = JSON.parse(data.toString("utf8")) as { readonly type: string; readonly [field: string]: unknown };
      if (message.type === "look") setTimeout(() => frame("still", 0, 0, Number(message["look"]), jpeg), faults.still ?? 0);
      if (message.type === "stream") {
        streams();
        let tick = 0;
        const fps = faults.fps ?? Number(message["fps"]);
        if (message["fps"] !== 0) streams = every(1_000 / fps, () => frame("stream", 0, tick++, 0, jpeg));
      }
      if (message.type === "listen") {
        listens();
        let tick = 0;
        if (message["on"] === true || faults.goesOn === true)
          listens = every(20, () => {
            if (tick < (faults.dies ?? Number.POSITIVE_INFINITY))
              frame("sound-in", 1, (tick += 1 + (faults.loses ?? 0)), 1, new Uint8Array(640));
          });
      }
      if (message.type === "call" && faults.calls !== "silent")
        now.send({ type: "accept", id: message["id"], ...(faults.calls === "takes" ? {} : { refused: "unknown" }) });
      if (message.type === "set")
        now.send({
          type: "applied",
          ...{ id: message["id"], value: message["value"], n: message["n"] },
          ...(faults.settings === "takes" ? { status: "applied" } : { status: "refused", reason: "unknown" }),
        });
      if (message.type === "error" && faults.states === "offended") now.socket.terminate();
      if (message.type === "want") now.send({ type: "manifest", n: 0, text: MANIFEST, last: true });
    });
  };
  const dial = async (): Promise<void> => {
    while (!stopped) {
      try {
        const now = await dialDoor(port, root, { trustsAnyone: faults.trustsAnyone === true });
        client = now;
        clients.push(now);
        now.send({
          type: "hello",
          link: 1,
          client: "bench",
          class: "W",
          board: "test",
          caps: caps.length,
          ...(token === undefined ? proof : { token }),
        });
        for (const capability of caps) now.send({ type: "cap", ...capability });
        now.socket.on("message", (data: Buffer, binary: boolean) => {
          if (!binary && data.includes('"welcome"')) live(now);
        });
        await now.closed;
        quiet();
        const paired = now.messages.find(({ type }) => type === "paired");
        if (typeof paired?.["token"] === "string") token = paired["token"];
        const refused = now.messages.some((message) => message.type === "error" && message["error"] === "token");
        if (refused) refusals += 1;
        if (faults.comesBack === false || (refused && faults.insists !== "always" && refusals > (faults.insists === "once" ? 1 : 0)))
          return;
      } catch {
        // It is not the server it was given.
      }
      await sleep(10);
    }
  };
  void dial();
  const stop = (): void => {
    stopped = true;
    quiet();
    client?.socket.terminate();
  };
  /** Whoever is at it does what they are asked, and sees all of it. */
  const person: AtTheBoard = {
    say: (text) => {
      const send = (message: object): void => client?.send(message);
      if (text.startsWith("Press or move")) {
        send({ type: "input", id: "top", event: "release", ageMs: 0, heldMs: 5 });
        send({ type: "input", id: "top", event: "press", ageMs: faults.pressAgeMs ?? 3 });
      }
      if (text === "Touch pad now.") send(TOUCH);
      if (text.startsWith("Type or choose")) send({ type: "say", id: 1, text: "Hello" });
      if (text.startsWith("It shows a reminder")) send({ type: "answer", id: "check-remind", answer: "later" });
      if (text.startsWith("It asks")) send({ type: "answer", id: "check-card", answer: "yes" });
    },
    confirm: async () => true,
  };
  /** Each connection it had, in order. */
  return { person, stop, clients };
}
