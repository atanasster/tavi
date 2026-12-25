import {
  DEVICE_FILLER_NAMES,
  DEVICE_PHRASE_NAMES,
  type DevicePayload,
  type LinkCapability,
  type LinkErrorCode,
  type LinkServerMessage,
} from "@tavi/contracts";
import { SUPPORTED_LOCALES } from "@tavi/contracts/i18n";
import { sha256Hex } from "@tavi/node-kit";
import type { IpcClient } from "@tavi/runtime";
import { delay, waitFor } from "@tavi/test-support";
import { afterEach, describe, expect, it } from "vitest";

import type { LinkConnection } from "../../src/features/door/connection.js";
import { openRooms, type Rooms } from "../../src/features/door/rooms.js";

const open: Rooms[] = [];
afterEach(() => {
  for (const rooms of open.splice(0)) rooms.close();
});

const SETTINGS = {
  language: "en",
  followUpMs: 0,
  endpointMs: 600,
  questionEndpointMs: 360,
  phrases: Object.fromEntries(DEVICE_PHRASE_NAMES.map((name) => [name, name])),
  fillers: Object.fromEntries(
    SUPPORTED_LOCALES.map((locale) => [locale, Object.fromEntries(DEVICE_FILLER_NAMES.map((name) => [name, name]))]),
  ),
  resumeWithinMs: 0,
};

/** The door's rooms over endpoints that write down what they are asked. */
function door(options: { heldMs?: number; retryMs?: number } = {}) {
  const sessions: { folder: string; asked: DevicePayload[]; closed: boolean; drop: () => void; push: (event: object) => void }[] = [];
  const log: string[] = [];
  /** `refuses` is asked of each payload; `held` keeps a connection from being made until it is let go. */
  const owner = { away: false, refuses: (_payload: DevicePayload) => false, held: undefined as Promise<void> | undefined, knows: false };
  const connect = async (folder: string): Promise<IpcClient> => {
    if (owner.away) throw new Error("no owner answers");
    await owner.held;
    let gone = (): void => {};
    let hears = (_event: { event: object }): void => {};
    const session = { folder, asked: [] as DevicePayload[], closed: false, drop: () => gone(), push: (event: object) => hears({ event }) };
    sessions.push(session);
    return {
      request: async (_command: string, payload: DevicePayload) => {
        session.asked.push(payload);
        if (owner.refuses(payload)) return { ok: false, error: { code: "CONFLICT", message: `no ${payload.action} now` } };
        if (payload.action === "manifest") return { ok: true, result: { state: "pending" } };
        if (payload.action === "watch") return { ok: true, result: { subscriptionId: "sub-1" } };
        const manifests = (payload.action === "settings" ? (payload.capabilities?.manifests ?? []) : []).map(({ part, digest }) => ({
          part,
          digest,
          state: owner.knows ? "approved" : "want",
        }));
        return { ok: true, result: { ...SETTINGS, device: { handle: "hall", name: "Hall", area: null, manifests } } };
      },
      onEvent: (listener: typeof hears) => {
        hears = listener;
        return () => {};
      },
      onClose: (listener: () => void) => {
        gone = listener;
        return () => {};
      },
      close: () => {
        if (session.closed) return;
        session.closed = true;
        gone();
      },
    } as unknown as IpcClient;
  };
  const rooms = openRooms({ connect, log: (line) => log.push(line), retryMs: 5, ...options });
  open.push(rooms);
  const join = (capabilities: readonly LinkCapability[] = [], deviceId = "hall", part = "ear") => {
    const got: LinkServerMessage[] = [];
    const connection = {
      from: "192.168.1.30",
      send: (message: LinkServerMessage) => got.push(message) > 0,
      sendFrame: () => true,
      read: () => {},
      halfTripMs: () => 0,
      close: (_error?: LinkErrorCode) => {},
    } satisfies LinkConnection;
    const slots = capabilities.map((capability, slot) => ({ slot, capability }));
    return { got, ...rooms.join({ deviceId, folder: `/devices/${deviceId}` }, { part, connection, slots }) };
  };
  return { sessions, log, owner, join, rooms };
}

const button = (id: string): LinkCapability => ({ type: "cap", cap: "input", id, control: "button" });
const camera = (id: string): LinkCapability => ({ type: "cap", cap: "camera", id, width: 640, height: 480, fps: 5 });
const card: LinkCapability = { type: "cap", cap: "card" };

describe("a device made of boards", () => {
  it("is one device to its owner, however many boards it has, and another is another", async () => {
    const { sessions, join } = door();
    join([button("top")]);
    join([camera("door")]);
    join([], "kitchen");
    await waitFor(() => sessions.length === 2 && sessions.every(({ asked }) => asked.length === 2));
    expect(sessions.map(({ folder }) => folder)).toEqual(["/devices/hall", "/devices/kitchen"]);
    expect(sessions[0]?.asked).toEqual([
      { action: "settings", capabilities: { kinds: [], cards: false, manifests: [] } },
      { action: "watch", camera: false },
    ]);
  });

  it("keeps its session while a board restarts, and ends it once all have been gone for a while", async () => {
    const { sessions, join } = door({ heldMs: 60 });
    const [ear, eye] = [join(), join()];
    await waitFor(() => sessions[0]?.asked.length === 2);
    ear.reader.closed();
    eye.reader.closed();
    await delay(10);
    const back = join();
    await delay(80);
    expect(sessions.map(({ closed }) => closed)).toEqual([false]);
    back.reader.closed();
    await waitFor(() => sessions[0]?.closed === true);
    join();
    await waitFor(() => sessions.length === 2);
  });

  it("comes back to an owner that was away, and says once that it is", async () => {
    const { sessions, join, owner, log } = door();
    join();
    await waitFor(() => sessions[0]?.asked.length === 2);
    owner.away = true;
    sessions[0]?.drop();
    await waitFor(() => log.length === 1);
    await delay(40);
    expect(log).toEqual(["door: hall: no owner answers"]);
    owner.away = false;
    await waitFor(() => sessions[1]?.asked.length === 2);
  });

  it("says so when a board that joins or leaves gives it a screen for cards, or takes it", async () => {
    const { sessions, join } = door();
    join();
    const cards = () => sessions[0]?.asked.flatMap((one) => (one.action === "settings" ? [one.capabilities?.cards] : []));
    await waitFor(() => sessions[0]?.asked.length === 2);
    const face = join([card]);
    await waitFor(() => cards()?.length === 2);
    join([button("side")]);
    face.reader.closed();
    await waitFor(() => cards()?.length === 3);
    expect(cards()).toEqual([false, true, false]);
  });

  it("does not take a name its other board has, a fifth camera, or a board's own wake word", () => {
    const { join } = door();
    expect(join([button("top"), { type: "cap", cap: "wake", word: "tavi" }]).refused).toEqual([{ id: "wake", reason: "later" }]);
    const eye = join([button("top"), ...["a", "b", "c", "d", "e"].map(camera)]);
    expect(eye.refused).toEqual([
      { id: "top", reason: "room" },
      { id: "e", reason: "room" },
    ]);
    // What was refused is not the device's, so it is free for another board.
    eye.reader.closed();
    expect(join([camera("e"), card]).refused).toEqual([]);
    expect(join([button("top")], "kitchen").refused).toEqual([]);
  });

  it("says again what the owner did not take, and begins again with one that refuses", async () => {
    const { sessions, join, owner, log } = door();
    join();
    await waitFor(() => sessions[0]?.asked.length === 2);
    let refusals = 1;
    owner.refuses = ({ action }) => action === "settings" && refusals-- > 0;
    join([card]);
    await waitFor(() => sessions[1]?.asked.length === 2);
    expect(sessions[0]?.closed).toBe(true);
    expect(sessions[1]?.asked[0]).toEqual({ action: "settings", capabilities: { kinds: [], cards: true, manifests: [] } });
    expect(log).toEqual(["door: hall: no settings now"]);
    refusals = 1;
    owner.refuses = ({ action }) => action === "watch" && refusals-- > 0;
    sessions[1]?.drop();
    await waitFor(() => sessions[3]?.asked.length === 2);
    expect(sessions[2]?.closed).toBe(true);
  });

  it("is tried at once when a board joins while its owner is away", async () => {
    const { sessions, join, owner, log } = door({ retryMs: 60_000 });
    owner.away = true;
    join();
    await waitFor(() => log.length === 1);
    owner.away = false;
    join();
    await waitFor(() => sessions[0]?.asked.length === 2);
  });

  it("closes a connection that is made after the door stopped, and holds nothing for the boards that leave then", async () => {
    const { sessions, join, owner, rooms } = door({ heldMs: 1 });
    let letGo = (): void => {};
    owner.held = new Promise((resolve) => {
      letGo = resolve;
    });
    const ear = join();
    rooms.close();
    ear.reader.closed();
    letGo();
    await waitFor(() => sessions[0]?.closed === true);
    expect(sessions).toHaveLength(1);
    expect(sessions[0]?.asked).toEqual([]);
  });

  it("asks a board for a manifest the owner has not seen, hands it over whole, and asks no other board", async () => {
    const { sessions, join, owner } = door();
    const text = '{"device":{"model":"ear"},"manifest":1}';
    const claim: LinkCapability = { type: "cap", cap: "manifest", digest: sha256Hex(text), bytes: text.length };
    const ear = join([claim]);
    const plain = join([], "hall", "old");
    const wants = () => ear.got.filter(({ type }) => type === "want");
    await waitFor(() => sessions[0]?.asked.length === 2);
    // Nothing goes to a board before its welcome.
    expect(ear.got).toEqual([]);
    ear.welcomed();
    plain.welcomed();
    expect(ear.got).toEqual([
      { type: "named", handle: "hall", name: "Hall" },
      { type: "want", digest: claim.digest },
    ]);
    expect(plain.got).toEqual([]);
    ear.reader.message({ type: "manifest", n: 0, text: text.slice(0, 9), last: false });
    ear.reader.message({ type: "manifest", n: 1, text: text.slice(9), last: true });
    await waitFor(() => sessions[0]?.asked.length === 3);
    expect(sessions[0]?.asked[2]).toEqual({ action: "manifest", part: "ear", text });
    ear.reader.message({ type: "manifest", n: 0, text, last: true });
    expect(ear.got.at(-1)).toEqual({ type: "error", error: "malformed", fatal: false });
    expect(wants()).toHaveLength(1);
    // An owner that knows it asks for nothing.
    owner.knows = true;
    sessions[0]?.drop();
    await waitFor(() => sessions[1]?.asked.length === 2);
    expect(wants()).toHaveLength(1);
  });

  it("tells its boards what the household calls their device now, and each only once", async () => {
    const { sessions, join } = door();
    const claim: LinkCapability = { type: "cap", cap: "manifest", digest: "5e".repeat(32), bytes: 40 };
    const ear = join([claim]);
    ear.welcomed();
    const names = () => ear.got.filter(({ type }) => type === "named");
    await waitFor(() => sessions[0]?.asked.length === 2);
    const named = { kind: "device.named", handle: "hall", name: "Антре", area: "Upstairs" };
    sessions[0]?.push(named);
    sessions[0]?.push(named);
    expect(names()).toEqual([
      { type: "named", handle: "hall", name: "Hall" },
      { type: "named", handle: "hall", name: "Антре", area: "Upstairs" },
    ]);
    // A board with no manifest is of an older firmware, which knows no such message.
    const late = join([], "hall", "eye");
    late.welcomed();
    expect(late.got).toEqual([]);
  });

  it("tells a board what of it could not be read, and keeps it", () => {
    const { join } = door();
    const ear = join();
    ear.reader.refused("malformed");
    expect(ear.got).toEqual([{ type: "error", error: "malformed", fatal: false }]);
  });
});
