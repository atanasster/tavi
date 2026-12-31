import {
  DEVICE_BRIEF_TIMEOUT_MS,
  DEVICE_FILLER_NAMES,
  DEVICE_PHRASE_NAMES,
  type DeviceButton,
  type DeviceNamed,
  type DevicePayload,
  type DeviceSettingsResult,
  type DeviceUtteranceResult,
  type LinkCapability,
  type LinkClientMessage,
  type LinkErrorCode,
  type LinkHeader,
  type LinkServerMessage,
  type RecognitionHints,
} from "@tavi/contracts";
import { SUPPORTED_LOCALES } from "@tavi/contracts/i18n";
import { sha256Hex } from "@tavi/node-kit";
import type { IpcClient } from "@tavi/runtime";
import { delay, waitFor } from "@tavi/test-support";
import { afterEach, describe, expect, it } from "vitest";

import type { LinkConnection } from "../../src/features/door/connection.js";
import type { Speaking } from "../../src/features/door/speech.js";
import { openRooms, type Rooms, type RoomsOptions } from "../../src/features/door/rooms.js";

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

/** The voice of a door that is not to speak. */
const unsaid = () => ({ done: Promise.reject(new Error("not to be said")), drop: () => {} });

/** The door's rooms over endpoints that write down what they are asked. */
function door(options: Pick<RoomsOptions, "heldMs" | "retryMs" | "clockCheckMs" | "speech" | "timersOf"> = {}) {
  const sessions: {
    folder: string;
    asked: DevicePayload[];
    closed: boolean;
    drop: () => void;
    orphan: () => void;
    push: (event: object, subscriptionId?: string) => void;
  }[] = [];
  const log: string[] = [];
  /** What was asked with more patience than the rest. */
  const waits: (readonly [action: string, timeoutMs: number])[] = [];
  /** `refuses` is asked of each payload; `held` keeps a connection from being made, and `watches` a watch from beginning, until it is let go. */
  const owner = {
    away: false,
    refuses: (_payload: DevicePayload) => false,
    held: undefined as Promise<void> | undefined,
    watches: undefined as Promise<void> | undefined,
    knows: false,
    buttons: [] as DeviceButton[],
    confirms: undefined as DeviceNamed["confirms"],
    flooded: false,
    answers: undefined as DeviceUtteranceResult | undefined,
    hints: undefined as RecognitionHints | undefined,
    brief: async (_taskId: string): Promise<object> => ({}),
    speaks: {} as Partial<Pick<DeviceSettingsResult, "language" | "voice">>,
  };
  const connect = async (folder: string): Promise<IpcClient> => {
    if (owner.away) throw new Error("no owner answers");
    await owner.held;
    let gone = (): void => {};
    let hears = (_frame: { event: object; subscriptionId?: string | undefined }): void => {};
    const session = {
      folder,
      asked: [] as DevicePayload[],
      closed: false,
      drop: () => gone(),
      orphan: () => {},
      push: (event: object, subscriptionId?: string) => hears({ event, subscriptionId }),
    };
    sessions.push(session);
    return {
      request: async (_command: string, payload: DevicePayload, _id: string, options?: { readonly timeoutMs?: number }) => {
        session.asked.push(payload);
        if (options?.timeoutMs !== undefined) waits.push([payload.action, options.timeoutMs]);
        if (owner.refuses(payload)) return { ok: false, error: { code: "CONFLICT", message: `no ${payload.action} now` } };
        if (payload.action === "manifest") return { ok: true, result: { state: "pending" } };
        if (payload.action === "sensor")
          return { ok: true, result: owner.flooded ? { kind: "ignored", reason: "flooded" } : { kind: "noted", muted: false } };
        if (payload.action === "notice" || payload.action === "card" || payload.action === "spoken")
          return { ok: true, result: { recorded: true } };
        if (payload.action === "interrupt") return { ok: true, result: { interrupted: true } };
        if (payload.action === "utterance") return { ok: true, result: owner.answers ?? { kind: "muted" } };
        if (payload.action === "brief") return { ok: true, result: await owner.brief(payload.taskId) };
        if (payload.action === "timing") return { ok: true, result: { recorded: false } };
        if (payload.action === "watch") {
          await owner.watches;
          return { ok: true, result: { subscriptionId: "sub-1" } };
        }
        const manifests = (payload.action === "settings" ? (payload.capabilities?.manifests ?? []) : []).map(({ part, digest }) => ({
          part,
          digest,
          state: owner.knows ? "approved" : "want",
        }));
        return {
          ok: true,
          result: {
            ...SETTINGS,
            ...owner.speaks,
            hints: owner.hints,
            device: {
              handle: "hall",
              name: "Hall",
              area: null,
              timezone: "Europe/Sofia",
              manifests,
              buttons: owner.buttons,
              confirms: owner.confirms,
              ...owner.speaks,
            },
          },
        };
      },
      onEvent: (listener: typeof hears) => {
        hears = listener;
        return () => {};
      },
      onOrphanResponse: (listener: () => void) => {
        session.orphan = listener;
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
  const health: unknown[] = [];
  const clock = { ms: 0, wall: Date.parse("2026-07-01T09:00:00Z") };
  const rooms = openRooms({
    connect,
    log: (line) => log.push(line),
    retryMs: 5,
    onHealth: (...said) => health.push(said),
    nowMs: () => clock.ms,
    wallMs: () => clock.wall + clock.ms,
    ...options,
  });
  open.push(rooms);
  /** `room`: the longest line it takes. */
  const join = (capabilities: readonly LinkCapability[] = [], deviceId = "hall", part = "ear", room = Infinity) => {
    const got: LinkServerMessage[] = [];
    const frames: LinkHeader[] = [];
    const connection = {
      from: "192.168.1.30",
      send: (message: LinkServerMessage) => JSON.stringify(message).length <= room && got.push(message) > 0,
      sendFrame: (header: LinkHeader) => frames.push(header) > 0,
      read: () => {},
      halfTripMs: () => 0,
      close: (_error?: LinkErrorCode) => {},
    } satisfies LinkConnection;
    const slots = capabilities.map((capability, slot) => ({ slot, capability }));
    return { got, frames, ...rooms.join({ deviceId, folder: `/devices/${deviceId}` }, { part, connection, slots }) };
  };
  return { sessions, log, waits, owner, join, rooms, health, clock };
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
      {
        action: "settings",
        capabilities: { kinds: ["button.pressed"], hints: false, cards: false, home: false, things: false, manifests: [] },
      },
      { action: "watch", camera: true, cameras: [{ id: "door", maxEdge: 640, source: "ear" }] },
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

  it("ends its session at once when its device has no board any more, and not while one is away", async () => {
    const { sessions, join, rooms } = door({ heldMs: 60_000 });
    const [ear, other] = [join(), join([], "attic")];
    await waitFor(() => sessions.length === 2 && sessions.every(({ asked }) => asked.length === 2));
    const closed = () => sessions.map((session) => session.closed);
    ear.reader.closed();
    rooms.keep(["hall", "attic"]);
    await delay(10);
    expect(closed()).toEqual([false, false]);
    // One that is taken out here goes a moment after its device was said to have none.
    rooms.keep([]);
    await waitFor(() => closed()[0] === true);
    expect(closed()).toEqual([true, false]);
    other.reader.closed();
    await waitFor(() => closed()[1] === true);
    // The next board to join finds a session of its own, which is held again.
    const next = join();
    await waitFor(() => sessions.length === 3);
    next.reader.closed();
    await delay(10);
    expect(closed()).toEqual([true, true, false]);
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
    join([{ type: "cap", cap: "clock" }]);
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
    expect(sessions[1]?.asked[0]).toEqual({
      action: "settings",
      capabilities: { kinds: [], hints: false, cards: true, home: false, things: false, manifests: [] },
    });
    expect(log).toEqual(["door: hall: no settings now"]);
    refusals = 1;
    owner.refuses = ({ action }) => action === "watch" && refusals-- > 0;
    sessions[1]?.drop();
    await waitFor(() => sessions[3]?.asked.length === 2);
    expect(sessions[2]?.closed).toBe(true);
  });

  it("switches a light from a board with the pages of them alone, and for a stuck finger no more than so often", async () => {
    const { sessions, join, clock } = door();
    const plain = join([{ type: "cap", cap: "home" }]);
    const panel = join([{ type: "cap", cap: "home", things: true }]);
    await waitFor(() => sessions[0]?.asked.length === 2);
    expect(sessions[0]?.asked[0]).toMatchObject({ action: "settings", capabilities: { home: true, things: true } });
    const touch = { type: "switch", light: 7, on: true } as const;
    plain.reader.message(touch);
    expect(plain.got.at(-1)).toEqual({ type: "error", error: "unknown", fatal: false });
    for (let times = 0; times < 20; times++) panel.reader.message(touch);
    const switched = () => sessions[0]?.asked.filter(({ action }) => action === "switch");
    await waitFor(() => switched()?.length === 16);
    clock.ms += 300;
    panel.reader.message(touch);
    await waitFor(() => switched()?.length === 17);
    expect(switched()?.at(-1)).toEqual({ action: "switch", light: 7, on: true });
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
    const named = { kind: "device.named", handle: "hall", name: "Антре", area: "Upstairs", buttons: [] };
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

  it("tells its boards which devices theirs may reach, on the line each has", async () => {
    const { sessions, join } = door();
    const claim: LinkCapability = { type: "cap", cap: "manifest", digest: "5e".repeat(32), bytes: 40 };
    const ear = join([claim]);
    ear.welcomed();
    const told = () => ear.got.filter(({ type }) => type === "peers");
    await waitFor(() => sessions[0]?.asked.length === 2);
    expect(told()).toEqual([]);
    // That there are none is said once: it may have been told of some before.
    const none = { type: "peers", n: 0, last: true };
    sessions[0]?.push({ kind: "device.peers", peers: [] });
    sessions[0]?.push({ kind: "device.peers", peers: [] });
    expect(told()).toEqual([none]);
    const peers = [
      { handle: "arm", kind: "mover", takes: ["read", "pose", "stop"] },
      { handle: "rover", takes: ["stop"] },
    ];
    sessions[0]?.push({ kind: "device.peers", peers });
    sessions[0]?.push({ kind: "device.peers", peers });
    const said = [
      { type: "peers", n: 0, last: false, ...peers[0] },
      { type: "peers", n: 1, last: true, ...peers[1] },
    ];
    expect(told()).toEqual([none, ...said]);
    // One that comes later is told as it is welcomed, and one of an older firmware is not.
    const eye = join([claim], "hall", "eye");
    const old = join([], "hall", "old");
    for (const board of [eye, old]) board.welcomed();
    expect([eye, old].map(({ got }) => got.filter(({ type }) => type === "peers"))).toEqual([said, []]);
    sessions[0]?.push({ kind: "device.peers", peers: [] });
    expect(told().at(-1)).toEqual(none);
    // A board that was away while they were taken back hears so as it returns.
    const back = join([claim], "hall", "back");
    back.welcomed();
    expect(back.got.filter(({ type }) => type === "peers")).toEqual([none]);
  });

  it("hands each board what is wanted of its settings, also as it comes back, and tells the owner what is in force", async () => {
    const { sessions, join, clock, owner } = door();
    owner.knows = true;
    const claim: LinkCapability = { type: "cap", cap: "manifest", digest: "5e".repeat(32), bytes: 40 };
    const [ear, eye, old] = [join([claim]), join([claim], "hall", "eye"), join([], "hall", "old")];
    for (const board of [ear, eye, old]) board.welcomed();
    await waitFor(() => (sessions[0]?.asked.length ?? 0) >= 2);
    const wants = (part: string, value: number, n: number) => sessions[0]?.push({ kind: "device.set", part, id: "volume", value, n });
    const told = ({ got }: { readonly got: readonly { readonly type: string }[] }) => got.filter(({ type }) => type === "set");
    const set = (value: number, n: number) => ({ type: "set", id: "volume", value, n });
    wants("ear", 40, 1);
    expect([ear, eye, old].map(told)).toEqual([[set(40, 1)], [], []]);
    // One that is away has the last, once.
    ear.reader.closed();
    for (const [value, n] of [
      [50, 2],
      [60, 3],
    ] as const)
      wants("ear", value, n);
    wants("old", 10, 1);
    const back = join([claim]);
    expect(told(back)).toEqual([]);
    back.welcomed();
    await waitFor(() => told(back).length > 0);
    expect(told(back)).toEqual([set(60, 3)]);
    expect(told(old)).toEqual([]);

    const said = () => sessions[0]?.asked.filter(({ action }) => action === "applied");
    const applied = { type: "applied", id: "volume", value: 60, status: "applied", n: 3 } as const;
    back.reader.message(applied);
    back.reader.message(applied);
    expect(said()).toEqual([{ action: "applied", part: "ear", id: "volume", value: 60, status: "applied", n: 3 }]);
    old.reader.message(applied);
    expect(old.got.at(-1)).toEqual({ type: "error", error: "unknown", fatal: false });
    // A knob that is turned fast is told as far as the owner's line has room, and where it came to rest in the end.
    for (let value = 1; value <= 40; value += 1) back.reader.message({ ...applied, value, status: "local" });
    expect(said()?.length).toBeLessThanOrEqual(24);
    clock.ms += 1_000;
    await waitFor(() => JSON.stringify(said()?.at(-1)).includes('"value":40'));

    // An owner that begins anew is told all of it again.
    const [before, session] = [sessions.length, sessions.at(-1)];
    session?.drop();
    await waitFor(() => sessions.length > before && sessions.at(-1)?.asked.some(({ action }) => action === "applied") === true);
    expect(sessions.at(-1)?.asked.find(({ action }) => action === "applied")).toMatchObject({ value: 40, status: "local", n: 3 });
  });

  it("tells an owner what is in force once it watches, which keeps nothing of a board that nobody approved before then", async () => {
    const { sessions, join, owner } = door();
    let begins = (): void => {};
    owner.watches = new Promise((resolve) => (begins = resolve));
    const board = join([{ type: "cap", cap: "manifest", digest: "5e".repeat(32), bytes: 40 }]);
    board.welcomed();
    const asked = () => sessions[0]?.asked.map(({ action }) => action) ?? [];
    await waitFor(() => asked().includes("watch"));
    // A board says it once, as it is let in.
    board.reader.message({ type: "applied", id: "volume", value: 60, status: "applied" });
    const before = asked().length;
    begins();
    await waitFor(() => asked().slice(before).includes("applied"));
    expect(sessions[0]?.asked.slice(before)).toContainEqual({ action: "applied", part: "ear", id: "volume", value: 60, status: "applied" });
  });

  it("hands a board nothing that is wanted no more, nor firmware that nobody approved what was wanted before", async () => {
    const { sessions, join, owner } = door();
    owner.knows = true;
    const claim = (digest: string): LinkCapability => ({ type: "cap", cap: "manifest", digest: digest.repeat(32), bytes: 40 });
    const told = ({ got }: { readonly got: readonly { readonly type: string }[] }) => got.filter(({ type }) => type === "set");
    const settings = () => sessions[0]?.asked.filter(({ action }) => action === "settings").length ?? 0;
    const push = (asked: object) => sessions[0]?.push({ kind: "device.set", part: "ear", ...asked });
    /** A board that is told all that it is to be. */
    const comes = async (digest: string) => {
      const before = settings();
      const board = join([claim(digest)]);
      board.welcomed();
      await waitFor(() => settings() > before);
      await delay(20);
      return board;
    };
    // Another board keeps the room open while the ear is away.
    join([claim("aa")], "hall", "eye").welcomed();
    const first = await comes("5e");
    push({ id: "volume", value: 40, n: 1 });
    push({ id: "glow", value: 7, n: 1 });
    expect(told(first)).toHaveLength(2);
    // Turned at the board since: that is what it is handed back.
    first.reader.message({ type: "applied", id: "glow", value: 9, status: "local", n: 1 });
    first.reader.closed();
    push({ id: "volume", n: 1 });
    const second = await comes("5e");
    expect(told(second)).toEqual([{ type: "set", id: "glow", value: 9, n: 1 }]);
    second.reader.closed();
    // Its firmware is another now, of which the owner has not seen what it says of itself.
    owner.knows = false;
    const third = await comes("6f");
    expect(told(third)).toEqual([]);
    third.reader.closed();
    owner.knows = true;
    expect(told(await comes("6f"))).toEqual([{ type: "set", id: "glow", value: 9, n: 1 }]);
  });

  it("hands a board that was approved while it was there what was wanted while it was away", async () => {
    const { sessions, join, owner } = door();
    const claim: LinkCapability = { type: "cap", cap: "manifest", digest: "5e".repeat(32), bytes: 40 };
    const told = ({ got }: { readonly got: readonly { readonly type: string }[] }) => got.filter(({ type }) => type === "set");
    const first = join([claim]);
    first.welcomed();
    await waitFor(() => (sessions[0]?.asked.length ?? 0) >= 2);
    owner.knows = true;
    first.reader.closed();
    // Nothing is said to the door of an approval, and the board has all it had.
    sessions[0]?.push({ kind: "device.set", part: "ear", id: "volume", value: 30, n: 2 });
    const back = join([claim]);
    back.welcomed();
    await waitFor(() => told(back).length > 0);
    expect(told(back)).toEqual([{ type: "set", id: "volume", value: 30, n: 2 }]);
  });

  it("leaves out of what another device takes what a board's line has no room for", async () => {
    const { sessions, join } = door();
    const short = join([{ type: "cap", cap: "manifest", digest: "5e".repeat(32), bytes: 40 }], "hall", "ear", 128);
    short.welcomed();
    await waitFor(() => sessions[0]?.asked.length === 2);
    const takes = Array.from({ length: 16 }, (_, at) => `take_the_pose_${String(at)}`);
    sessions[0]?.push({
      kind: "device.peers",
      peers: [
        { handle: "arm", kind: "mover", takes },
        { handle: "rover", takes: ["stop"] },
      ],
    });
    expect(short.got.filter(({ type }) => type === "peers")).toEqual([
      { type: "peers", n: 0, last: false, handle: "arm", kind: "mover", takes: takes.slice(0, 2) },
      { type: "peers", n: 1, last: true, handle: "rover", takes: ["stop"] },
    ]);
  });

  it("tells a board what of it could not be read, and keeps it", () => {
    const { join } = door();
    const ear = join();
    ear.reader.refused("malformed");
    expect(ear.got).toEqual([{ type: "error", error: "malformed", fatal: false }]);
  });
});

const sensor = (id: string, family: "presence" | "range" | "floor" | "motion" | "air" | "light" | "touch"): LinkCapability => ({
  type: "cap",
  cap: "sensor",
  id,
  family,
  rateHz: 1,
});
const reads = (part: string, reading: { type: string } & Record<string, unknown>, ageMs = 0): LinkClientMessage => ({
  type: "sensor",
  part,
  ageMs,
  reading,
});
const air = (value: number, quantity = "temperatureC") => reads("air", { type: "quantity", quantity, value });

describe("words typed on a board", () => {
  const TURN: DeviceUtteranceResult = { kind: "turn", taskId: "t1", subscriptionId: "turn-1", created: true, replay: false };
  const text: LinkCapability = { type: "cap", cap: "text" };

  it("go to the owner, and their reply to the board that asked alone, until a press ends it", async () => {
    const { join, owner, sessions } = door();
    owner.answers = TURN;
    const [desk, shelf, knob] = [join([text], "hall", "desk"), join([text], "hall", "shelf"), join([button("top")], "hall", "knob")];
    await waitFor(() => sessions[0]?.asked.length === 2);
    desk.reader.message({ type: "say", id: 1, text: "Tell me a story", lang: "en" });
    await waitFor(() => desk.got.length === 1);
    expect(sessions[0]?.asked.at(-1)).toEqual({
      action: "utterance",
      text: "Tell me a story",
      lang: "en",
      typed: true,
      utteranceId: expect.stringMatching(/^[\w-]{1,64}$/),
    });
    sessions[0]?.push({ kind: "speech.chunk", text: "Once upon a time." }, "turn-1");
    knob.reader.message({ type: "input", id: "top", event: "press", ageMs: 0 });
    await delay(1);
    expect(sessions[0]?.asked.slice(-2)).toMatchObject([
      { action: "sensor", kind: "button.pressed" },
      { action: "interrupt", speechMs: 400 },
    ]);
    sessions[0]?.push({ kind: "task.stopped" }, "turn-1");
    expect(desk.got).toEqual([
      { type: "said", id: 1, result: "turn" },
      { type: "reply", id: 1, n: 0, text: "Once upon a time.", last: false },
      { type: "reply", id: 1, n: 1, text: "", last: true },
    ]);
    expect([shelf.got, knob.got]).toEqual([[], []]);
    // With nothing under way, a press stops nothing.
    knob.reader.message({ type: "input", id: "top", event: "press", ageMs: 0 });
    expect(sessions[0]?.asked.filter(({ action }) => action === "interrupt")).toHaveLength(1);
  });

  it("are refused of a board that declared none, and failed with no owner to take them", async () => {
    const { join, owner, sessions } = door();
    owner.away = true;
    const [desk, knob] = [join([text], "hall", "desk"), join([button("top")], "hall", "knob")];
    knob.reader.message({ type: "say", id: 3, text: "Hello" });
    expect(knob.got).toEqual([{ type: "error", error: "unknown", fatal: false }]);
    desk.reader.message({ type: "say", id: 3, text: "Hello" });
    await waitFor(() => desk.got.length === 1);
    expect(desk.got).toEqual([{ type: "said", id: 3, result: "failed" }]);
    expect(sessions).toEqual([]);
  });

  it("are answered though they set a timer, which the log says rings nowhere", async () => {
    const { join, owner, sessions, log } = door();
    owner.answers = { kind: "intent", intent: "timer.set", text: "Set.", lang: "en", effects: [{ kind: "timer.set", seconds: 60 }] };
    const desk = join([text]);
    await waitFor(() => sessions[0]?.asked.length === 2);
    desk.reader.message({ type: "say", id: 1, text: "Set a timer for a minute" });
    await waitFor(() => desk.got.length === 3);
    desk.reader.message({ type: "say", id: 2, text: "And another" });
    await waitFor(() => desk.got.length === 6);
    expect(log).toEqual(["door: hall: a timer was set, and nothing here can ring it"]);
  });

  it("end where they are when the owner goes away", async () => {
    const { join, owner, sessions } = door();
    owner.answers = TURN;
    const desk = join([text]);
    await waitFor(() => sessions[0]?.asked.length === 2);
    desk.reader.message({ type: "say", id: 1, text: "Tell me a story" });
    await waitFor(() => desk.got.length === 1);
    // It says of a turn it stopped telling of only that it did.
    sessions[0]?.orphan();
    expect(desk.got.at(-1)).toEqual({ type: "reply", id: 1, n: 0, text: "", last: true });
    await waitFor(() => sessions.length === 2);
  });

  it("are taken a few at a time, however fast a board sends them", async () => {
    const { join, sessions, clock } = door();
    const desk = join([text]);
    await waitFor(() => sessions[0]?.asked.length === 2);
    for (let id = 1; id <= 7; id += 1) {
      desk.reader.message({ type: "say", id, text: "Hello" });
      await delay(1);
    }
    clock.ms += 1_000;
    desk.reader.message({ type: "say", id: 8, text: "Hello" });
    await waitFor(() => desk.got.length === 8);
    const results = desk.got.map((message) => message.type === "said" && message.result);
    expect(results).toEqual([...Array<string>(5).fill("muted"), "failed", "failed", "muted"]);
  });

  it("may be a button's to ask, whose reply a board that shows words is given under an id of the door's", async () => {
    const { join, owner, sessions, clock } = door();
    owner.answers = { kind: "intent", intent: "time.now", text: "Ten past.", lang: "en", effects: [] };
    owner.buttons = [{ button: "top", say: "What time is it?", lang: null, on: "hold" }];
    const face = join([button("top"), text]);
    await waitFor(() => sessions[0]?.asked.length === 2);
    for (const _again of [1, 2]) {
      clock.ms += 5_000;
      face.reader.message({ type: "input", id: "top", event: "press", ageMs: 0 });
      face.reader.message({ type: "input", id: "top", event: "release", ageMs: 0, heldMs: 400 });
      await delay(5);
    }
    const ids = face.got.flatMap((message) => (message.type === "said" ? [message.id] : []));
    expect(ids).toEqual([2 ** 31 + 1, 2 ** 31 + 2]);
    expect(face.got.slice(0, 3)).toEqual([
      { type: "said", id: ids[0], result: "answered" },
      { type: "reply", id: ids[0], n: 0, text: "Ten past.", last: false },
      { type: "reply", id: ids[0], n: 1, text: "", last: true },
    ]);
  });
});

describe("a board's small screen and lights", () => {
  const face: readonly LinkCapability[] = [
    { type: "cap", cap: "clock" },
    { type: "cap", cap: "remind" },
    { type: "cap", cap: "card" },
    { type: "cap", cap: "cue", confirm: false },
    { type: "cap", cap: "text" },
  ];
  const card = { kind: "device.card", cardId: "card-0001", card: "ask", title: "Open the door?", say: "Open?", lang: "en", seconds: 60 };

  it("show the time, a reminder and a card, and what is answered there reaches the owner", async () => {
    const { join, sessions, clock } = door({ clockCheckMs: 5 });
    const { got, reader, welcomed } = join(face);
    await waitFor(() => sessions[0]?.asked.length === 2);
    expect(got).toEqual([]);
    welcomed();
    const cue = { type: "cue", cue: "idle", confirm: false };
    const time = { type: "clock", unix: Date.parse("2026-07-01T09:00:00Z") / 1_000, offsetMin: 180, lang: "en" };
    expect(got).toEqual([cue, time]);
    const dueAt = "2026-07-01T09:00:00.000Z";
    sessions[0]?.push({
      kind: "device.notice",
      noticeId: "fire-0001",
      notice: "reminder",
      say: "Call Ana.",
      text: "Call Ana",
      lang: "en",
      dueAt,
    });
    sessions[0]?.push(card);
    expect(got.slice(2)).toMatchObject([
      { type: "remind", id: "fire-0001" },
      { type: "card", id: "card-0001", card: "ask", seconds: 60 },
    ]);
    reader.message({ type: "answer", id: "fire-0001", answer: "done" });
    reader.message({ type: "answer", id: "card-0001", answer: "yes" });
    await waitFor(() => sessions[0]?.asked.length === 5);
    expect(sessions[0]?.asked.slice(2)).toEqual(
      expect.arrayContaining([
        { action: "notice", noticeId: "fire-0001", answer: "said" },
        { action: "notice", noticeId: "fire-0001", answer: "done" },
        { action: "card", cardId: "card-0001", answer: "yes" },
      ]),
    );
    // Each hour the board is told the time, and the owner is asked whether the household moved or speaks another language.
    clock.ms += 3_600_000;
    await waitFor(() => got.at(-1)?.type === "clock" && sessions[0]?.asked.at(-1)?.action === "settings");
    expect(got.at(-1)).toEqual({ ...time, unix: time.unix + 3_600 });
  });

  it("keep what was answered for an owner that is away, also once the board has left", async () => {
    const { join, owner, sessions } = door({ heldMs: 10 });
    const { reader } = join(face);
    await waitFor(() => sessions[0]?.asked.length === 2);
    owner.away = true;
    sessions[0]?.drop();
    reader.message({ type: "answer", id: "fire-0001", answer: "done" });
    await delay(1);
    reader.closed();
    await delay(40);
    owner.away = false;
    await waitFor(() => sessions[1]?.asked.some(({ action }) => action === "notice") === true);
    // With nothing more to tell, the device is let go.
    await waitFor(() => sessions[1]?.closed === true);
  });

  it("follow a turn, whichever board asked", async () => {
    const { join, owner, sessions } = door();
    owner.answers = { kind: "turn", taskId: "t1", subscriptionId: "turn-1", created: true, replay: false };
    const [desk, lamp] = [join(face, "hall", "desk"), join([{ type: "cap", cap: "cue", confirm: true }], "hall", "lamp")];
    await waitFor(() => sessions[0]?.asked.length === 2);
    for (const { welcomed } of [desk, lamp]) welcomed();
    desk.reader.message({ type: "say", id: 1, text: "Tell me a story" });
    await waitFor(() => lamp.got.length === 2);
    sessions[0]?.push({ kind: "speech.chunk", text: "Once." }, "turn-1");
    sessions[0]?.push({ kind: "approval.required", summary: "Go on?" }, "turn-1");
    expect(lamp.got.map((message) => message.type === "cue" && message.cue)).toEqual(["idle", "thinking", "speaking", "idle"]);
  });

  it("light up for a yes that a button on a cable may give, which then answers the card and is no other press", async () => {
    const { join, owner, sessions, clock } = door();
    owner.confirms = [{ part: "uno", button: "b1" }];
    owner.answers = { kind: "turn", taskId: "t1", subscriptionId: "turn-1", created: true, replay: false };
    const desk = join(face, "hall", "desk");
    const lit: LinkCapability = { type: "cap", cap: "cue", confirm: true };
    const [uno, other] = [join([button("b1"), button("b2"), lit], "hall", "uno"), join([button("b3"), lit], "hall", "other")];
    await waitFor(() => sessions[0]?.asked.length === 2);
    for (const { welcomed } of [desk, uno, other]) welcomed();
    const press = ({ reader }: typeof uno, id: string) => reader.message({ type: "input", id, event: "press", ageMs: 0 });
    const asked = (action: string) => sessions[0]?.asked.filter((one) => one.action === action) ?? [];
    const confirms = (of: typeof uno) => of.got.map((message) => message.type === "cue" && message.confirm);
    desk.reader.message({ type: "say", id: 1, text: "Add milk" });
    await waitFor(() => asked("utterance").length === 1);
    sessions[0]?.push(card);
    clock.ms += 1_000;
    await waitFor(() => confirms(uno).at(-1) === true);
    expect(confirms(other)).not.toContain(true);
    // Neither one that is not for that, nor one on the network.
    press(uno, "b2");
    press(other, "b3");
    await waitFor(() => asked("sensor").length === 2);
    expect(asked("card")).toEqual([]);
    press(uno, "b1");
    await waitFor(() => asked("card").length === 1);
    expect(asked("card")).toEqual([{ action: "card", cardId: "card-0001", answer: "yes" }]);
    expect(desk.got.at(-1)).toMatchObject({ type: "card", card: "gone" });
    expect(confirms(uno).at(-1)).toBe(false);
    // A press the owner does not take says no yes; and a button that asks something asks that.
    owner.refuses = ({ action }) => action === "sensor";
    sessions[0]?.push({ ...card, cardId: "card-0002" });
    clock.ms += 1_000;
    press(uno, "b1");
    await waitFor(() => asked("sensor").length === 4);
    await delay(5);
    owner.refuses = () => false;
    expect(confirms(uno).at(-1)).toBe(true);
    const buttons = [{ button: "b1", say: "What is next?", lang: null, on: "hold" }];
    sessions[0]?.push({ kind: "device.named", handle: "hall", name: "Hall", area: null, buttons, confirms: owner.confirms });
    expect(confirms(uno).at(-1)).toBe(false);
    clock.ms += 5_000;
    press(uno, "b1");
    uno.reader.message({ type: "input", id: "b1", event: "release", ageMs: 0, heldMs: 400 });
    await waitFor(() => asked("utterance").length === 2);
    expect(asked("card")).toHaveLength(1);
    // The light follows the screen that shows the card.
    sessions[0]?.push({ kind: "device.named", handle: "hall", name: "Hall", area: null, buttons: [], confirms: owner.confirms });
    expect(confirms(uno).at(-1)).toBe(true);
    desk.reader.closed();
    expect(confirms(uno).at(-1)).toBe(false);
    const again = join(face, "hall", "desk");
    again.welcomed();
    expect(again.got.at(-1)).toMatchObject({ type: "card", id: "card-0002" });
    expect(confirms(uno).at(-1)).toBe(true);
    // Pressed before that screen showed it.
    const presses = asked("sensor").length;
    clock.ms += 1_000;
    uno.reader.message({ type: "input", id: "b1", event: "press", ageMs: 900 });
    await waitFor(() => asked("sensor").length === presses + 1);
    await delay(5);
    expect(asked("card")).toHaveLength(1);
  });

  it("refuse an answer from a board that shows nothing to answer", () => {
    const { join } = door();
    const knob = join([button("top")]);
    knob.reader.message({ type: "answer", id: "fire-0001", answer: "done" });
    expect(knob.got).toEqual([{ type: "error", error: "unknown", fatal: false }]);
  });
});

describe("what a device's boards sense", () => {
  /** A board that is in, and what its owner is told of its senses, without the ids. */
  const board = async (capabilities: readonly LinkCapability[], buttons: DeviceButton[] = []) => {
    const all = door();
    all.owner.buttons = buttons;
    const ear = all.join(capabilities);
    await waitFor(() => all.sessions[0]?.asked.length === 2);
    /** Each a second after the last. */
    const says = (...messages: LinkClientMessage[]): void => {
      for (const message of messages) {
        all.clock.ms += 1_000;
        ear.reader.message(message as Parameters<typeof ear.reader.message>[0]);
      }
    };
    const told = (): readonly object[] =>
      all.sessions.flatMap(({ asked }) =>
        asked.flatMap((one): object[] =>
          one.action === "sensor" ? [{ kind: one.kind, ...one.data }] : ["settings", "watch"].includes(one.action) ? [] : [one],
        ),
      );
    return { ...all, ear, told, says };
  };

  it("goes to the owner with the board it is from and its age, when it moved enough or long ago", async () => {
    const { sessions, says, told, clock } = await board([sensor("air", "air"), sensor("sun", "light")]);
    expect(sessions[0]?.asked[0]).toMatchObject({ capabilities: { kinds: ["env.reading"] } });
    says(reads("air", { type: "quantity", quantity: "temperatureC", value: 21 }, 40));
    expect(sessions[0]?.asked[2]).toMatchObject({ action: "sensor", kind: "env.reading", source: "ear", ageMs: 40 });
    says(air(21.1), air(20.9), air(21.2), air(41, "humidityPct"), air(42.9, "humidityPct"));
    const light = (value: number) => reads("sun", { type: "quantity", quantity: "illuminanceLux", value });
    says(light(1_000), light(1_099), light(1_100));
    const said = [
      { kind: "env.reading", quantity: "temperatureC", value: 21 },
      { kind: "env.reading", quantity: "temperatureC", value: 21.2 },
      { kind: "env.reading", quantity: "humidityPct", value: 41 },
      { kind: "env.reading", quantity: "illuminanceLux", value: 1_000 },
      { kind: "env.reading", quantity: "illuminanceLux", value: 1_100 },
    ];
    expect(told()).toEqual(said);
    clock.ms += 600_000;
    says(air(21.2));
    expect(told()).toEqual([...said, said[1]]);
  });

  it("says that somebody came and that nobody is left, of all its radars together", async () => {
    const { says, told, clock } = await board([sensor("door", "presence"), sensor("bed", "presence")]);
    const gate = (part: string, state: string) => reads(part, { type: "gates", state });
    says(
      gate("door", "none"),
      gate("door", "none"),
      gate("bed", "still"),
      gate("door", "moving"),
      gate("bed", "none"),
      gate("door", "none"),
    );
    const said = [{ kind: "presence.left" }, { kind: "presence.entered" }, { kind: "presence.left" }];
    expect(told()).toEqual(said);
    clock.ms += 600_000;
    says(gate("door", "none"));
    expect(told()).toEqual([...said, said[2]]);
  });

  it("says what is near, that the floor ended, how it leans and what happened to it, each as it changes", async () => {
    const { ear, sessions, says, told, clock } = await board([
      sensor("eye", "range"),
      { ...sensor("floor", "floor"), bearingDeg: 90 } as LinkCapability,
      sensor("imu", "motion"),
      sensor("radar", "presence"),
    ]);
    expect(sessions[0]?.asked[0]).toMatchObject({
      capabilities: {
        kinds: [
          "motion.fall",
          "motion.pickup",
          "motion.tap",
          "motion.tilt",
          "presence.entered",
          "presence.left",
          "range.cliff",
          "range.distance",
        ],
      },
    });
    const near = (distanceMm: number, status = "valid") => reads("eye", { type: "range", distanceMm, status });
    says(near(800), near(820), near(500), near(0, "nothing-in-reach"), near(0, "nothing-in-reach"));
    const far = (distanceMm: number) => ({ kind: "range.distance", distanceMm, bearingDeg: 0 });
    expect(told()).toEqual([far(800), far(500), { kind: "range.distance", noReturn: true, bearingDeg: 0 }]);
    /** What a part read `stepMs` apart, all of it told at once. */
    const quick = (part: string, readings: readonly object[], stepMs: number): readonly object[] => {
      const before = told().length;
      for (const reading of readings) {
        clock.ms += stepMs;
        ear.reader.message(reads(part, reading as Parameters<typeof reads>[1]) as Parameters<typeof ear.reader.message>[0]);
      }
      return told().slice(before);
    };
    const floor = (reflectance: number) => ({ type: "floor", reflectance });
    const cliff = (edge: boolean) => ({ kind: "range.cliff", edge, bearingDeg: 90 });
    // A floor that is there from the start is no news.
    expect(quick("floor", [0.6, 0.6, 0.01, 0.01].map(floor), 100)).toEqual([cliff(true)]);
    clock.ms += 1_000;
    // Silent for a while and still over it, whatever little comes back: nothing new, and no floor.
    clock.ms += 3_000;
    expect(quick("floor", [0.01, 0.05, 0.05].map(floor), 100)).toEqual([]);
    clock.ms += 3_000;
    expect(quick("floor", [0.05, 0.6, 0.6].map(floor), 100)).toEqual([cliff(false)]);
    const gravity = (ms2: readonly number[]) => ({ type: "imu", report: "gravity", ms2, status: 3 });
    const upright = { kind: "motion.tilt", upright: true, pitchDeg: 0, rollDeg: 0 };
    expect(quick("imu", Array(8).fill(gravity([0, 0, 9.81])), 100)).toEqual([upright]);
    // One that fell silent begins anew: what it held still for before is not counted.
    clock.ms += 5_000;
    expect(quick("imu", Array(3).fill(gravity([0, 9.81, 0])), 100)).toEqual([]);
    expect(quick("imu", [{ type: "imu", report: "tap", axes: [], double: false, status: 3 }], 100)).toEqual([
      { kind: "motion.tap", count: 1 },
    ]);
    const targets = (count: number) => ({ type: "targets", targets: Array(count).fill({ xMm: 0, yMm: 900, speedCmS: 0 }) });
    expect(quick("radar", [targets(1), ...Array(60).fill(targets(0))], 100)).toEqual([
      { kind: "presence.entered" },
      { kind: "presence.left" },
    ]);
    // Who was there before a silence is there after it, until nobody was placed for the whole time.
    clock.ms += 2_000;
    expect(quick("radar", [targets(1)], 100)).toEqual([{ kind: "presence.entered" }]);
    clock.ms += 5_000;
    expect(quick("radar", [targets(0), targets(1), ...Array(40).fill(targets(0))], 100)).toEqual([]);
    clock.ms += 5_000;
    expect(quick("radar", Array(60).fill(targets(0)), 100)).toEqual([{ kind: "presence.left" }]);
    ear.got.length = 0;
    says(near(1, "fine"), reads("floor", { type: "floor" } as never), reads("imu", { type: "imu" } as never));
    says(reads("radar", { type: "targets" } as never), reads("eye", { type: "echo" } as never));
    expect(ear.got).toEqual(Array(4).fill({ type: "error", error: "malformed", fatal: false }));
  });

  it("says each press of a pad and of a button once, and never answers what waits for a yes", async () => {
    const { says, told, sessions } = await board([
      sensor("pad", "touch"),
      sensor("held", "touch"),
      button("top"),
      { ...button("speak"), control: "talk" } as LinkCapability,
    ]);
    const pad = (part: string, pressed: boolean) => reads(part, { type: "pad", pressed });
    says(pad("held", true), pad("pad", false), pad("pad", true), pad("pad", true));
    says({ type: "input", id: "top", event: "press", ageMs: 0 }, { type: "input", id: "top", event: "release", ageMs: 0, heldMs: 900 });
    says({ type: "input", id: "speak", event: "press", ageMs: 0 }, { type: "input", id: "nobody", event: "press", ageMs: 0 });
    expect(told()).toEqual(["pad", "top", "speak"].map((id) => ({ kind: "button.pressed", button: id })));
    expect(new Set(sessions[0]?.asked.map(({ action }) => action))).toEqual(new Set(["settings", "watch", "sensor"]));
  });

  it("asks what the household gave a button, once it was held or tapped as they said", async () => {
    const { says, told, sessions, clock } = await board(
      [button("top"), button("side")],
      [{ button: "top", say: "What is next today?", lang: "en", on: "hold" }],
    );
    const pressed = async (id: string, heldMs: number) => {
      says({ type: "input", id, event: "press", ageMs: 0 }, { type: "input", id, event: "release", ageMs: 0, heldMs });
      await delay(5);
      clock.ms += 2_000;
    };
    says({ type: "input", id: "top", event: "release", ageMs: 0, heldMs: 500 });
    await pressed("top", 299);
    expect(told()).toEqual([]);
    await pressed("top", 300);
    const asks = {
      action: "utterance",
      text: "What is next today?",
      lang: "en",
      typed: true,
      utteranceId: expect.stringMatching(/^[\w-]{1,64}$/),
    };
    const press = (id: string) => ({ kind: "button.pressed", button: id });
    expect(told()).toEqual([press("top"), asks]);
    const side = { button: "side", say: "Lights off", lang: null, on: "tap" };
    sessions[0]?.push({ kind: "device.named", handle: "hall", name: "Hall", area: null, buttons: [side] });
    await pressed("side", 1_000);
    await pressed("side", 999);
    await pressed("top", 300);
    expect(told()).toEqual([
      press("top"),
      asks,
      press("side"),
      { action: "utterance", text: "Lights off", typed: true, utteranceId: expect.any(String) },
      press("top"),
    ]);
  });

  it("asks nothing by a press the owner does not take of that board", async () => {
    const { says, told, owner } = await board([button("top")], [{ button: "top", say: "What is next?", lang: null, on: "hold" }]);
    owner.refuses = ({ action }) => action === "sensor";
    says({ type: "input", id: "top", event: "press", ageMs: 0 }, { type: "input", id: "top", event: "release", ageMs: 0, heldMs: 400 });
    await delay(5);
    expect(told()).toEqual([{ kind: "button.pressed", button: "top" }]);
  });

  it("passes on so many presses, readings and questions, however many a board sends", async () => {
    const { ear, told } = await board(
      [button("top"), button("side"), sensor("air", "air")],
      [{ button: "top", say: "What is next?", lang: null, on: "tap" }],
    );
    for (let n = 0; n < 1_000; n += 1) {
      ear.reader.message({ type: "input", id: "top", event: "press", ageMs: 0 });
      ear.reader.message({ type: "input", id: "top", event: "release", ageMs: 0, heldMs: 50 });
      ear.reader.message({ type: "input", id: "side", event: "press", ageMs: 0 });
      ear.reader.message(air(n % 2 === 0 ? 10 : 30) as Parameters<typeof ear.reader.message>[0]);
      if (n % 100 === 0) await delay(1);
    }
    const count = (what: object) =>
      told().filter((one) => Object.entries(what).every(([key, value]) => Reflect.get(one, key) === value)).length;
    expect(count({ kind: "button.pressed" })).toBe(10);
    expect(count({ action: "utterance" })).toBe(1);
    expect(count({ kind: "env.reading" })).toBe(1);
  });

  it("tries again later what the owner did not take, and says once why", async () => {
    const { says, told, clock, owner, log } = await board([sensor("air", "air")]);
    owner.refuses = ({ action }) => action === "sensor";
    says(air(21));
    await waitFor(() => log.length === 1);
    says(air(30));
    expect(told()).toHaveLength(1);
    clock.ms += 30_000;
    says(air(30));
    await delay(5);
    expect(told()).toHaveLength(2);
    expect(log).toEqual(["door: hall: sensor: no sensor now"]);
    // Nor did it take one it dropped for coming too fast.
    owner.refuses = () => false;
    owner.flooded = true;
    clock.ms += 30_000;
    says(air(30));
    owner.flooded = false;
    await delay(5);
    clock.ms += 30_000;
    says(air(30), air(30));
    expect(told()).toHaveLength(4);
  });

  it("tells an owner that comes back where the mute switch is, and all it reads", async () => {
    const { says, told, owner, sessions } = await board([{ ...button("quiet"), control: "mute" } as LinkCapability, sensor("air", "air")]);
    says(air(21));
    owner.away = true;
    sessions[0]?.drop();
    says({ type: "input", id: "quiet", event: "off", ageMs: 0 }, { type: "input", id: "quiet", event: "on", ageMs: 0 });
    expect(told()).toHaveLength(1);
    owner.away = false;
    await waitFor(() => told().length === 2);
    says(air(21));
    expect(told().slice(1)).toEqual([{ kind: "mute.on" }, { kind: "env.reading", quantity: "temperatureC", value: 21 }]);
    sessions[1]?.drop();
    // On is said to each owner that begins; off, once taken, is the owner's to remember.
    await waitFor(() => told().length === 4);
    expect(told().at(-1)).toEqual({ kind: "mute.on" });
    says({ type: "input", id: "quiet", event: "off", ageMs: 0 });
    await waitFor(() => told().length === 5);
    await delay(5);
    sessions[2]?.drop();
    await waitFor(() => sessions[3]?.asked.length === 2);
    expect(told()).toHaveLength(5);
  });

  it("is muted while the switch of any of its boards is on, whatever each calls it", async () => {
    const mute = { ...button("quiet"), control: "mute" } as LinkCapability;
    const { join, told, sessions, ear } = await board([mute]);
    const eye = join([mute], "hall", "eye");
    expect(eye.refused).toEqual([]);
    const put = (one: typeof ear, event: "on" | "off") => one.reader.message({ type: "input", id: "quiet", event, ageMs: 0 });
    put(ear, "on");
    put(eye, "on");
    put(eye, "off");
    expect(told()).toEqual([{ kind: "mute.on" }, { kind: "mute.on" }, { kind: "mute.on" }]);
    // The board that is gone says no more where its switch is.
    ear.reader.closed();
    put(eye, "on");
    put(eye, "off");
    expect(told().at(-1)).toEqual({ kind: "mute.off" });
    expect(sessions).toHaveLength(1);
  });

  it("is kept until the owner has heard of its switch, though its last board is gone", async () => {
    const { join, owner, sessions } = door({ heldMs: 10 });
    const ear = join([{ ...button("quiet"), control: "mute" } as LinkCapability]);
    await waitFor(() => sessions[0]?.asked.length === 2);
    owner.away = true;
    sessions[0]?.drop();
    ear.reader.message({ type: "input", id: "quiet", event: "on", ageMs: 0 });
    ear.reader.closed();
    await delay(40);
    owner.away = false;
    await waitFor(() => sessions[1]?.asked.some((one) => one.action === "sensor" && one.kind === "mute.on") === true);
    await waitFor(() => sessions[1]?.closed === true);
  });

  it("tells how the board is each minute, and its battery when it has one", async () => {
    const { says, told, health, clock } = await board([{ type: "cap", cap: "battery" }]);
    const well = (batteryPct: number, charging?: boolean): LinkClientMessage => ({
      type: "health",
      uptime: 60,
      rssi: -61,
      batteryPct,
      ...(charging === undefined ? {} : { charging }),
    });
    says(well(80), well(80), well(80, true));
    clock.ms += 60_000;
    says(well(79, true));
    clock.ms += 300_000;
    says(well(79, true));
    expect(health.slice(0, 2)).toEqual([
      ["hall", "ear", { uptime: 60, rssi: -61, batteryPct: 80 }],
      ["hall", "ear", { uptime: 60, rssi: -61, batteryPct: 79, charging: true }],
    ]);
    expect(told()).toEqual([
      { kind: "power.battery", pct: 80 },
      { kind: "power.battery", pct: 80, charging: true },
      { kind: "power.battery", pct: 79, charging: true },
      { kind: "power.battery", pct: 79, charging: true },
    ]);
    const mains = await board([]);
    mains.says(well(80));
    expect(mains.told()).toEqual([]);
    expect(mains.health).toHaveLength(1);
    mains.ear.reader.closed();
    expect(mains.health.at(-1)).toEqual(["hall", "ear", null]);
  });

  it("passes on a reading its manifest declares by its id, as it changes and before it is forgotten", async () => {
    const claim = { cap: "manifest", digest: "0a".repeat(32), bytes: 900 } as LinkCapability;
    const { sessions, says, told, ear, clock } = await board([claim]);
    expect(sessions[0]?.asked[0]).toMatchObject({ capabilities: { kinds: ["device.reading", "device.state"] } });
    const soil = (value: number, id = "soil"): LinkClientMessage => ({ type: "reading", id, value, ageMs: 40 });
    says(soil(31.5), soil(31.5), soil(31.6), soil(12, "pot"));
    const said = [
      { kind: "device.reading", reading: "soil", value: 31.5 },
      { kind: "device.reading", reading: "soil", value: 31.6 },
      { kind: "device.reading", reading: "pot", value: 12 },
    ];
    expect(told()).toEqual(said);
    // The owner holds one for a minute.
    clock.ms += 25_000;
    says(soil(31.6));
    expect(told()).toEqual([...said, said[1]]);
    expect(ear.got.filter(({ type }) => type === "error")).toEqual([]);
    // However many it makes up, no more than 32 are heard.
    says(...Array.from({ length: 200 }, (_, n) => soil(n, `x${String(n)}`)));
    expect(new Set(told().map((one) => (one as { reading?: string }).reading)).size).toBe(32);
  });

  it("passes on how a sensor is that its manifest declares, once more where it is said once more", async () => {
    const claim = { cap: "manifest", digest: "0a".repeat(32), bytes: 900 } as LinkCapability;
    const { says, told, ear, clock } = await board([claim]);
    const sink = (on: boolean): LinkClientMessage => ({ type: "event", id: "sink", ageMs: 40, data: { on } });
    says(sink(false), sink(true), { type: "event", id: "b1", ageMs: 0 });
    const said = [false, true].map((on) => ({ kind: "device.state", state: "sink", on }));
    expect(told()).toEqual(said);
    clock.ms += 60_000;
    says(sink(true));
    expect(told()).toEqual([...said, said[1]]);
    expect(ear.got.filter(({ type }) => type === "error")).toEqual([]);
  });

  it("holds its session for an alarm the owner did not take of a board that went away, until that board says otherwise", async () => {
    const claim = { cap: "manifest", digest: "0a".repeat(32), bytes: 900 } as LinkCapability;
    const { sessions, join, owner } = door({ heldMs: 10 });
    owner.refuses = ({ action }) => action === "sensor";
    const ear = join([claim]);
    ear.welcomed();
    await waitFor(() => sessions[0]?.asked.some(({ action }) => action === "watch") === true);
    ear.reader.message({ type: "event", id: "sink", ageMs: 0, data: { on: true } });
    ear.reader.closed();
    await delay(100);
    expect(sessions[0]?.closed).toBe(false);
    // Meanwhile no board is there, and the owner knows.
    const said = sessions[0]?.asked.filter(({ action }) => action === "settings") ?? [];
    expect(said.at(-1)).toMatchObject({ capabilities: { manifests: [] } });
    // One that is back for a moment and says nothing takes nothing back.
    const mute = join([claim]);
    mute.welcomed();
    mute.reader.closed();
    await delay(100);
    expect(sessions[0]?.closed).toBe(false);
    const back = join([claim]);
    back.welcomed();
    back.reader.message({ type: "event", id: "sink", ageMs: 0, data: { on: false } });
    back.reader.closed();
    await waitFor(() => sessions[0]?.closed === true);
  });

  it("refuses one from a board that has no manifest", async () => {
    const { says, told, ear } = await board([sensor("air", "air")]);
    says({ type: "reading", id: "soil", value: 31.5, ageMs: 40 }, { type: "event", id: "sink", ageMs: 0, data: { on: true } });
    expect(ear.got).toEqual(Array(2).fill({ type: "error", error: "unknown", fatal: false }));
    expect(told()).toEqual([]);
  });

  it("refuses a reading with no value in it, and passes over what it takes nothing of", async () => {
    const { says, told, ear } = await board([sensor("air", "air"), sensor("far", "range")]);
    says(reads("air", { type: "quantity", quantity: "temperatureC" }));
    expect(ear.got).toEqual([{ type: "error", error: "malformed", fatal: false }]);
    says(reads("air", { type: "quantity", quantity: "radonBq", value: 3 }), reads("far", { type: "echo", mm: 400 }));
    says(reads("air", { type: "pad", pressed: true }), reads("none", { type: "quantity" }));
    expect(ear.got).toHaveLength(1);
    expect(told()).toEqual([]);
  });
});

describe("the cameras of a device's boards", () => {
  const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
  const still = (ref: number, slot = 0, more: Partial<LinkHeader> = {}): LinkHeader => ({
    channel: "still",
    slot,
    last: true,
    tick: 1,
    ageMs: 40,
    ref,
    ...more,
  });
  const capture = (captureId: string, cameraId = "door") => ({ kind: "camera.capture", captureId, cameraId, maxEdge: 640 });
  /** A device whose boards have a button and two cameras, once its owner watches. */
  const eyes = async () => {
    const at = door();
    const [ear, eye] = [at.join([button("top")]), at.join([button("side"), camera("door"), camera("Path")], "hall", "eye")];
    await waitFor(() => at.sessions[0]?.asked.some((one) => one.action === "watch" && one.camera === true) === true);
    const frames = () => at.sessions[0]?.asked.filter(({ action }) => action === "frame") ?? [];
    const looks = () => eye.got.filter(({ type }) => type === "look");
    return { ...at, ear, eye, frames, looks };
  };

  it("are the ones its owner watches, and again as a board brings one or takes it", async () => {
    const { sessions, join, eye } = await eyes();
    const watched = () => sessions[0]?.asked.flatMap((one) => (one.action === "watch" ? [(one.cameras ?? []).map(({ id }) => id)] : []));
    // The owner names no camera with a capital letter.
    expect(sessions[0]?.asked.findLast(({ action }) => action === "watch")).toEqual({
      action: "watch",
      camera: true,
      cameras: [{ id: "door", maxEdge: 640, source: "eye" }],
    });
    const before = watched()?.length ?? 0;
    join([card]);
    join([camera("yard")], "hall", "far");
    await waitFor(() => watched()?.at(-1)?.length === 2);
    eye.reader.closed();
    await waitFor(() => watched()?.at(-1)?.length === 1);
    expect(watched()?.slice(before)).toEqual([["door", "yard"], ["yard"]]);
  });

  it("send one picture for each the owner asks, as it came, and none that was not asked for", async () => {
    const { sessions, ear, eye, frames, looks } = await eyes();
    ear.welcomed();
    // Nothing is asked of a board before its welcome.
    sessions[0]?.push(capture("early"));
    expect(looks()).toEqual([]);
    eye.welcomed();
    eye.reader.frame(still(1, 1), JPEG);
    sessions[0]?.push(capture("one"));
    expect(looks()).toEqual([{ type: "look", camera: "door", look: 1 }]);
    eye.reader.frame(still(1, 0), JPEG);
    eye.reader.frame(still(2, 1), JPEG);
    eye.reader.frame(still(1, 1, { channel: "stream" }), JPEG);
    ear.reader.frame(still(1, 1), JPEG);
    await delay(1);
    expect(frames()).toEqual([]);
    eye.reader.frame(still(1, 1), JPEG);
    eye.reader.frame(still(1, 1), JPEG);
    await delay(1);
    expect(frames()).toEqual([
      {
        action: "frame",
        captureId: "one",
        cameraId: "door",
        ageMs: 40,
        mediaType: "image/jpeg",
        data: Buffer.from(JPEG).toString("base64"),
      },
    ]);
    expect(ear.got.filter(({ type }) => type === "look")).toEqual([]);
  });

  it("send no old picture, and none while the mute switch is on", async () => {
    const { sessions, join, owner, eye, frames, looks, log } = await eyes();
    eye.welcomed();
    const quiet = join([{ ...button("quiet"), control: "mute" } as LinkCapability], "hall", "switch");
    sessions[0]?.push(capture("old"));
    eye.reader.frame(still(1, 1, { ageMs: 2_001 }), JPEG);
    sessions[0]?.push(capture("late"));
    quiet.reader.message({ type: "input", id: "quiet", event: "on", ageMs: 0 });
    eye.reader.frame(still(2, 1), JPEG);
    sessions[0]?.push(capture("muted"));
    sessions[0]?.push(capture("gone", "yard"));
    await delay(1);
    expect(frames()).toEqual([]);
    expect(looks()).toHaveLength(2);
    // The owner did not take it: the switch's board gone, it is on for all the door knows.
    owner.refuses = ({ action }) => action === "sensor";
    quiet.reader.message({ type: "input", id: "quiet", event: "on", ageMs: 0 });
    quiet.reader.closed();
    sessions[0]?.push(capture("switchless"));
    expect(looks()).toHaveLength(2);
    owner.refuses = () => false;
    join([{ ...button("quiet"), control: "mute" } as LinkCapability], "hall", "switch").reader.message({
      type: "input",
      id: "quiet",
      event: "off",
      ageMs: 0,
    });
    await delay(1);
    sessions[0]?.push(capture("gone", "yard"));
    expect(log).toEqual([
      "door: hall: a camera sent an old picture: it is not shown",
      ...Array.from({ length: 3 }, () => "door: hall: a picture was asked for while the mute switch is on: none is taken"),
      "door: hall: sensor: no sensor now",
      "door: hall: a picture was asked of a camera that is not here",
    ]);
  });
});

describe("a board that is talked to", () => {
  const talk = { ...button("talk"), control: "talk" } as LinkCapability;
  const microphone: LinkCapability = { type: "cap", cap: "audio.in", id: "mic", rate: 16_000, echo: "none" };
  const text: LinkCapability = { type: "cap", cap: "text" };
  type Board = ReturnType<ReturnType<typeof door>["join"]>;
  const press = ({ reader }: Board) => reader.message({ type: "input", id: "talk", event: "press", ageMs: 0 });
  const release = ({ reader }: Board, heldMs = 600) => reader.message({ type: "input", id: "talk", event: "release", ageMs: 0, heldMs });
  /** A piece of sound that ends its turn, once the button was let go. */
  const sound = ({ reader }: Board, slot = 0) =>
    reader.frame({ channel: "sound-in", slot, last: true, tick: 0, ageMs: 0, ref: 0 }, new Uint8Array(640));
  const listens = ({ got }: Board) => got.flatMap((message) => (message.type === "listen" ? [message.on] : []));
  const cues = ({ got }: Board) => got.flatMap((message) => (message.type === "cue" ? [message.cue] : []));

  it("says to the owner what it heard, with the household's names in it, and shows the answer", async () => {
    const hear = async () => ({ text: "Call Slatina", lang: "en" as const, voicedMs: 10 });
    const { sessions, join, owner } = door({ speech: () => ({ hear, say: unsaid }) });
    owner.hints = { revision: 4, phrases: [{ phrase: "Zlatina", soundsLike: ["Slatina"] }] };
    owner.answers = { kind: "intent", intent: "time", text: "It is ten.", lang: "en", effects: [] } as unknown as DeviceUtteranceResult;
    const [ear, knob] = [join([microphone]), join([talk, text, { type: "cap", cap: "cue", confirm: false }], "hall", "knob")];
    ear.welcomed();
    knob.welcomed();
    const asked = () => sessions[0]?.asked ?? [];
    await waitFor(() => asked().length === 2);
    expect(asked()[0]).toMatchObject({ action: "settings", capabilities: { hints: true } });
    const turn = async (): Promise<void> => {
      press(knob);
      release(knob);
      sound(ear);
      await waitFor(() => asked().at(-1)?.action === "timing");
    };
    await turn();
    const spoken = asked().slice(2);
    // A microphone heard it: it may be another device's to answer.
    expect(spoken[1]).not.toHaveProperty("typed");
    expect(spoken.map(({ action }) => action)).toEqual(["sensor", "utterance", "timing"]);
    expect(spoken[1]).toMatchObject({ text: "Call Zlatina", lang: "en" });
    expect(spoken[2]).toEqual({
      action: "timing",
      utteranceId: spoken[1]?.action === "utterance" ? spoken[1].utteranceId : "",
      endpointMs: 10,
      sttMs: 0,
    });
    expect([listens(ear), listens(knob)]).toEqual([[true, false], []]);
    expect(knob.got.flatMap((message) => (message.type === "reply" ? [message.text] : []))).toEqual(["It is ten.", ""]);
    expect(cues(knob)).toEqual(["idle", "listening", "thinking", "speaking"]);
    // An older list does not take the place of the one it has; a newer one does.
    const says = () => asked().flatMap((one) => (one.action === "utterance" ? [one.text] : []));
    sessions[0]?.push({ kind: "device.hints", hints: { revision: 3, phrases: [] } });
    await turn();
    sessions[0]?.push({ kind: "device.hints", hints: { revision: 5, phrases: [] } });
    await turn();
    expect(says()).toEqual(["Call Zlatina", "Call Zlatina", "Call Slatina"]);
  });

  it("speaks in the voice its device was given, and in another once it is given that", async () => {
    const spoken: string[] = [];
    const say: Speaking["say"] = (text, lang, _onSound, { voice, ahead } = {}) => {
      if (ahead === true && text === "timerDone") spoken.push(`${lang}/${voice ?? ""}`);
      return { done: Promise.resolve(), drop: () => {} };
    };
    const { sessions, join, owner } = door({ speech: () => ({ hear: async () => ({ text: "" }), say }) });
    owner.speaks = { language: "bg", voice: "ivan" };
    join([{ type: "cap", cap: "audio.out", id: "speaker", rate: 16_000 } as LinkCapability]).welcomed();
    await waitFor(() => spoken.length === 1);
    const named = { kind: "device.named", handle: "hall", name: "Hall", area: null, buttons: [] };
    const settled = () => sessions[0]?.asked.filter(({ action }) => action === "settings").length;
    sessions[0]?.push({ ...named, language: "bg", voice: "ivan" });
    sessions[0]?.push({ ...named, name: "The hall", language: "bg", voice: "ivan" });
    owner.speaks = { language: "en" };
    sessions[0]?.push({ ...named, name: "The hall", language: "en", voice: null });
    await waitFor(() => spoken.length === 2);
    expect([spoken, settled()]).toEqual([["bg/ivan", "en/"], 2]);
  });

  it("is not listened to while the device is muted", async () => {
    let heard = 0;
    const hear = async () => ({ text: String((heard += 1)), lang: "en" as const });
    const { sessions, join } = door({ speech: () => ({ hear, say: unsaid }) });
    const ear = join([
      microphone,
      talk,
      { ...button("side"), control: "mute" } as LinkCapability,
      { type: "cap", cap: "cue", confirm: false },
    ]);
    ear.welcomed();
    await waitFor(() => sessions[0]?.asked.length === 2);
    press(ear);
    ear.reader.message({ type: "input", id: "side", event: "on", ageMs: 0 });
    release(ear);
    press(ear);
    release(ear);
    sound(ear);
    await delay(10);
    expect([listens(ear), heard]).toEqual([[true, false], 0]);
    expect(cues(ear)).toEqual(["idle", "listening", "idle", "muted"]);
  });

  it("asks its own question with a button that has one, and hears nothing at a tap", async () => {
    let heard = 0;
    const hear = async () => ({ text: String((heard += 1)), lang: "en" as const });
    const { sessions, join, owner } = door({ speech: () => ({ hear, say: unsaid }) });
    owner.buttons = [{ button: "talk", say: "What is next?", lang: null, on: "hold" }];
    const ear = join([microphone, talk]);
    await waitFor(() => sessions[0]?.asked.length === 2);
    press(ear);
    release(ear);
    await waitFor(() => sessions[0]?.asked.some(({ action }) => action === "utterance") === true);
    expect(listens(ear)).toEqual([]);
    sessions[0]?.push({ kind: "device.named", handle: "hall", name: "Hall", area: null, buttons: [] });
    press(ear);
    release(ear, 299);
    sound(ear);
    await delay(10);
    expect([listens(ear), heard]).toEqual([[true, false], 0]);
  });

  it("listens with the button's own microphone first, and no more once that board, or the door, is gone", async () => {
    let heard = 0;
    const hear = async () => ({ text: String((heard += 1)), lang: "en" as const });
    const { sessions, join, rooms } = door({ speech: () => ({ hear, say: unsaid }) });
    const other = join([{ ...microphone, id: "far" }]);
    const own = join([microphone, talk], "hall", "own");
    const knob = join([{ ...button("knob"), control: "talk" } as LinkCapability], "hall", "knob");
    for (const board of [other, own, knob]) board.welcomed();
    await waitFor(() => (sessions[0]?.asked.length ?? 0) >= 2);
    press(own);
    expect([listens(other), listens(own)]).toEqual([[], [true]]);
    release(own, 100);
    const turn = () => knob.reader.message({ type: "input", id: "knob", event: "press", ageMs: 0 });
    turn();
    knob.reader.closed();
    expect(listens(other)).toEqual([true, false]);
    press(own);
    rooms.close();
    expect([listens(own), heard]).toEqual([[true, false, true, false], 0]);
  });

  it("is heard as often as words may be typed on it, and no more", async () => {
    let heard = 0;
    const hear = async () => ({ text: String((heard += 1)), lang: "en" as const });
    const { sessions, join, owner } = door({ speech: () => ({ hear, say: unsaid }) });
    owner.answers = { kind: "ignored", reason: "direction" } as unknown as DeviceUtteranceResult;
    const ear = join([microphone, talk]);
    ear.welcomed();
    await waitFor(() => sessions[0]?.asked.length === 2);
    for (let time = 0; time < 7; time += 1) {
      press(ear);
      release(ear);
      sound(ear);
      await delay(5);
    }
    expect(heard).toBe(5);
  });

  it("says once in its log that nothing can hear it, when no speech is set up", async () => {
    const { sessions, join, log } = door();
    const ear = join([microphone, talk]);
    await waitFor(() => sessions[0]?.asked.length === 2);
    for (let time = 0; time < 2; time += 1) {
      press(ear);
      release(ear);
    }
    expect(listens(ear)).toEqual([]);
    expect(log).toEqual(["door: hall: a board was talked to, and no speech is set up here to hear it by"]);
  });
});

describe("a board that speaks", () => {
  const speaker: LinkCapability = { type: "cap", cap: "audio.out", id: "speaker", rate: 16_000 };
  const microphone: LinkCapability = { type: "cap", cap: "audio.in", id: "mic", rate: 16_000, echo: "none" };
  const talk = { ...button("talk"), control: "talk" } as LinkCapability;

  /** A device whose speech says each character in a hundred milliseconds, a clause at each comma, and hears "Hello". */
  async function speaking(
    capabilities: readonly LinkCapability[] = [speaker, microphone, talk],
    options: Pick<RoomsOptions, "heldMs" | "timersOf"> = {},
  ) {
    const hears = { held: Promise.resolve() };
    const said: string[] = [];
    const ahead: string[] = [];
    const speech = {
      hear: async () => {
        await hears.held;
        return { text: "Hello", lang: "en" as const, voicedMs: 10 };
      },
      say: (
        text: string,
        lang: string,
        onSound: (sound: { samples: Int16Array; chars: number; last: boolean }) => void,
        options: { ahead?: boolean } = {},
      ) => {
        (options.ahead === true ? ahead : said).push(`${lang} ${text}`);
        const clauses = text.split(/(?<=,)/u);
        let chars = 0;
        for (const [at, clause] of clauses.entries()) {
          chars += clause.length;
          onSound({ samples: new Int16Array(clause.length * 1_600).fill(9_000), chars, last: at === clauses.length - 1 });
        }
        return { done: Promise.resolve(), drop: () => {} };
      },
    };
    const mine = door({ ...options, speech: () => speech });
    const board = mine.join(capabilities);
    board.welcomed();
    // One with pages asks for more.
    await waitFor(() => (mine.sessions[0]?.asked.length ?? 0) >= 2);
    const asked = () => mine.sessions[0]?.asked.slice(2) ?? [];
    const push = (kind: string, more: object, subscription?: string) => mine.sessions[0]?.push({ kind, ...more }, subscription);
    /** Lets so much of the door's time pass, in steps it is sent ahead of. */
    const pass = async (ms: number): Promise<void> => {
      for (let left = ms; left > 0; left -= 200) {
        await delay(25);
        mine.clock.ms += Math.min(200, left);
      }
      await delay(25);
    };
    const press = () => board.reader.message({ type: "input", id: "talk", event: "press", ageMs: 0 });
    /** Says something to it, which begins a turn. */
    const ask = async (): Promise<void> => {
      const before = asked().filter(({ action }) => action === "timing").length;
      press();
      board.reader.message({ type: "input", id: "talk", event: "release", ageMs: 0, heldMs: 600 });
      board.reader.frame({ channel: "sound-in", slot: 1, last: true, tick: 0, ageMs: 0, ref: 0 }, new Uint8Array(640));
      await waitFor(() => asked().filter(({ action }) => action === "timing").length > before);
    };
    const spoken = () => asked().flatMap((one) => (one.action === "spoken" ? [one] : []));
    return { ...mine, board, hears, said, ahead, asked, push, pass, press, ask, spoken };
  }
  const chunk = (text: string, chunkIndex: number, more: object = {}) => ({ text, lang: "en", chunkIndex, ...more });
  const turn = { kind: "turn", taskId: "t1", created: true, replay: false, subscriptionId: "sub" } as DeviceUtteranceResult;
  const hushes = ({ got }: { got: readonly LinkServerMessage[] }) => got.filter(({ type }) => type === "hush").length;

  it("says a reply whole, tells the owner what was heard of it, and how long the person waited", async () => {
    const { owner, board, push, pass, ask, asked, spoken, log } = await speaking();
    owner.answers = turn;
    await ask();
    push("speech.chunk", chunk("Ten, past.", 0), "sub");
    push("speech.chunk", chunk("Bye.", 1), "sub");
    push("task.completed", {}, "sub");
    await waitFor(() => spoken().length === 1);
    expect(spoken()[0]).toEqual({
      action: "spoken",
      taskId: "t1",
      chunkIndex: 0,
      chars: 0,
      done: false,
      started: true,
      track: { frameMs: 50, levels: "9".repeat(20) },
    });
    expect(
      asked()
        .filter(({ action }) => action === "timing")
        .at(-1),
    ).toMatchObject({ firstAudioMs: 0 });
    expect(log.at(-1)).toBe("door: hall: answered aloud 0 ms after the end of what was said");
    // Never more ahead than a third of a second.
    expect(board.frames.length).toBe(15);
    await pass(1_500);
    expect(spoken().slice(1)).toEqual([
      { action: "spoken", taskId: "t1", chunkIndex: 0, chars: 10, done: true },
      expect.objectContaining({ chunkIndex: 1, started: true }),
      { action: "spoken", taskId: "t1", chunkIndex: 1, chars: 4, done: true },
    ]);
    expect(board.frames.map(({ tick }) => tick)).toEqual(Array.from({ length: board.frames.length }, (_, at) => at));
    expect(board.frames.at(-1)).toEqual({ channel: "sound-out", slot: 0, last: true, tick: board.frames.length - 1, ageMs: 0, ref: 0 });
    expect(hushes(board)).toBe(0);
  });

  it("is silent at once when it is stopped on a screen of its own, and what still comes of the reply is not said", async () => {
    const { owner, board, push, pass, ask, asked, said } = await speaking();
    owner.answers = turn;
    await ask();
    push("speech.chunk", chunk("Ten, past.", 0), "sub");
    await pass(500);
    push("device.effect", { text: "", lang: "en", effects: [{ kind: "interrupt" }] });
    expect(hushes(board)).toBe(1);
    const sent = board.frames.length;
    push("speech.chunk", chunk("Bye.", 1), "sub");
    push("task.stopped", {}, "sub");
    await pass(500);
    expect([board.frames.length, said]).toEqual([sent, ["en Ten, past."]]);
    // The owner stopped the turn itself: it is not asked to.
    expect(asked().at(-1)).toEqual({ action: "spoken", taskId: "t1", chunkIndex: 0, chars: 4, done: false });
  });

  it("is silent at once at a press, and the owner hears how far it came though its turn was over", async () => {
    const { owner, board, push, pass, press, ask, asked } = await speaking();
    owner.answers = turn;
    await ask();
    push("speech.chunk", chunk("Ten, past.", 0), "sub");
    push("speech.chunk", chunk("Bye.", 1), "sub");
    push("task.completed", {}, "sub");
    await pass(500);
    press();
    expect(hushes(board)).toBe(1);
    const sent = board.frames.length;
    await pass(500);
    expect(board.frames.length).toBe(sent);
    const stopped = { taskId: "t1", chunkIndex: 0, chars: 4 };
    expect(asked().slice(-3)).toEqual([
      { action: "spoken", ...stopped, done: false },
      expect.objectContaining({ kind: "button.pressed" }),
      { action: "interrupt", speechMs: 400, heard: stopped },
    ]);
  });

  it("shows the short form of what it said, unless a button was pressed or something was asked since", async () => {
    const { clock, owner, board, push, pass, press, ask, asked, log, waits } = await speaking([
      speaker,
      microphone,
      talk,
      { type: "cap", cap: "text" },
      { type: "cap", cap: "brief" },
    ]);
    const briefs = () => board.got.filter(({ type }) => type === "brief");
    const asks = () => asked().flatMap((one) => (one.action === "brief" ? [one.taskId] : []));
    const brief = { kind: "number", value: "10:10" };
    owner.answers = turn;
    owner.brief = async () => ({ brief, private: true });
    const answered = async (): Promise<void> => {
      clock.ms += 2_000;
      await ask();
      push("speech.chunk", chunk("Ten past ten.", 0), "sub");
      push("task.completed", {}, "sub");
    };
    await answered();
    await waitFor(() => briefs().length === 1);
    expect([asks(), briefs()]).toEqual([["t1"], [{ type: "brief", brief, private: true }]]);
    // It is another call on the model, which takes its time.
    expect(waits).toEqual([["brief", DEVICE_BRIEF_TIMEOUT_MS + 2_000]]);
    // It is being said still as the button stops it.
    let made = (_brief: object): void => {};
    owner.brief = async () => await new Promise((resolve) => (made = resolve));
    await answered();
    await waitFor(() => asks().length === 2);
    press();
    made({ brief });
    await pass(25);
    expect(briefs()).toHaveLength(1);
    await answered();
    await waitFor(() => asks().length === 3);
    // What is typed is another question, and is answered on the screen as it is.
    board.reader.message({ type: "say", id: 0, text: "And in Tokyo?" });
    made({ brief });
    await pass(25);
    push("task.completed", {}, "sub");
    await pass(25);
    expect([briefs().length, asks().length]).toEqual([1, 3]);
    // So is what is typed while a spoken question is being answered.
    clock.ms += 2_000;
    await ask();
    owner.answers = { kind: "intent", text: "It is ten past five.", lang: "en", effects: [] } as unknown as DeviceUtteranceResult;
    board.reader.message({ type: "say", id: 1, text: "And in Tokyo?" });
    await waitFor(() => board.got.some((message) => message.type === "said" && message.id === 1));
    push("task.completed", {}, "sub");
    await pass(25);
    expect([briefs().length, asks().length]).toEqual([1, 3]);
    owner.answers = turn;
    // One with a character that no screen shows.
    owner.brief = async () => ({ brief: { ...brief, value: "10\u000710" } });
    await answered();
    await waitFor(() => log.some((line) => line.includes("short form")));
    // A turn that failed has none, and nor does a device with nowhere to show it.
    await ask();
    push("task.failed", {}, "sub");
    await pass(25);
    expect([briefs().length, asks().length]).toEqual([1, 4]);
    const plain = await speaking();
    plain.owner.answers = turn;
    await plain.ask();
    plain.push("task.completed", {}, "sub");
    await plain.pass(25);
    expect(plain.asked().some(({ action }) => action === "brief")).toBe(false);
  });

  it("draws the numbers of an answer where every screen has the pages for them, and nothing over a page that was opened for it", async () => {
    const screen = [speaker, microphone, talk, { type: "cap", cap: "brief" }] as const;
    const { clock, owner, board, push, pass, ask, asked } = await speaking([...screen, { type: "cap", cap: "home" }]);
    const asks = () => asked().filter(({ action }) => action === "brief");
    const figures = {
      kind: "parts",
      title: "Energy",
      unit: "kWh",
      parts: [
        { name: "Heating", value: 124 },
        { name: "Water", value: 40 },
      ],
    };
    owner.answers = turn;
    owner.brief = async () => ({ figures, private: true });
    const answered = async (page?: object): Promise<void> => {
      clock.ms += 2_000;
      await ask();
      if (page !== undefined) push("device.page", page);
      push("speech.chunk", chunk("Mostly heating.", 0), "sub");
      push("task.completed", {}, "sub");
    };
    await answered();
    await waitFor(() => board.got.some(({ type }) => type === "figures"));
    expect(board.got.at(-1)).toEqual({ type: "figures", figures, private: true });
    expect(asks()).toEqual([{ action: "brief", taskId: "t1", figures: true }]);
    await answered({ page: "rank" });
    await pass(25);
    expect(board.got.at(-1)).toEqual({ type: "page", page: "rank" });
    expect(asks()).toHaveLength(1);
    // The next answer has its own again.
    await answered();
    await waitFor(() => asks().length === 2);

    const plain = await speaking([...screen]);
    plain.owner.answers = turn;
    await plain.ask();
    plain.push("speech.chunk", chunk("Mostly heating.", 0), "sub");
    plain.push("task.completed", {}, "sub");
    await waitFor(() => plain.asked().some(({ action }) => action === "brief"));
    expect(plain.asked().filter(({ action }) => action === "brief")).toEqual([{ action: "brief", taskId: "t1" }]);
  });

  it("puts nothing over the page that somebody just asked for, and the short form where there is no such page", async () => {
    const screen = [speaker, microphone, talk, { type: "cap", cap: "brief" }] as const;
    const brief = { kind: "words", text: "Rain" } as const;
    const pages = [{ id: 2, on: [{ id: 1, kind: "weather", title: "Sofia", deep: 0 }] }];
    const answered = async (room: Awaited<ReturnType<typeof speaking>>, list: object): Promise<void> => {
      room.clock.ms += 2_000;
      await room.ask();
      room.push("device.pages", list);
      room.push("speech.chunk", chunk("Rain, until seven.", 0), "sub");
      room.push("task.completed", {}, "sub");
    };
    const asks = (room: Awaited<ReturnType<typeof speaking>>) => room.asked().filter(({ action }) => action === "brief").length;
    const paged = await speaking([...screen, { type: "cap", cap: "pages", holds: 1 }]);
    paged.owner.answers = turn;
    paged.owner.brief = async () => ({ brief });
    await answered(paged, { pages, go: 2 });
    await paged.pass(25);
    expect([asks(paged), paged.board.got.some(({ type }) => type === "brief")]).toEqual([0, false]);
    // The list came again with nothing to go to: the answer is no page.
    await answered(paged, { pages });
    await waitFor(() => paged.board.got.some(({ type }) => type === "brief"));
    // One with the pages of a home alone has nothing of it to see.
    const home = await speaking([...screen, { type: "cap", cap: "home" }]);
    home.owner.answers = turn;
    home.owner.brief = async () => ({ brief });
    await answered(home, { pages, go: 2 });
    await waitFor(() => home.board.got.some(({ type }) => type === "brief"));
  });

  it("keeps the short form for the screens that have no pages of a home, whatever is drawn on those that do", async () => {
    const { clock, owner, board, join, push, pass, ask, asked } = await speaking([
      ...[speaker, microphone, talk],
      { type: "cap", cap: "brief" },
      { type: "cap", cap: "home" },
    ]);
    const asks = () => asked().filter(({ action }) => action === "brief");
    const brief = { kind: "words", text: "Mostly heating" } as const;
    const figures = { kind: "bars", title: "Energy", days: [10, 20, 30] };
    owner.answers = turn;
    const answered = async (page?: object): Promise<void> => {
      clock.ms += 2_000;
      await ask();
      if (page !== undefined) push("device.page", page);
      push("speech.chunk", chunk("Mostly heating.", 0), "sub");
      push("task.completed", {}, "sub");
    };
    const late: ReturnType<typeof join>[] = [];
    owner.brief = async () => {
      // A screen with none of those pages comes while the numbers are being picked.
      const one = join([{ type: "cap", cap: "brief" }], "hall", "desk");
      one.welcomed();
      late.push(one);
      return { figures };
    };
    await answered();
    await waitFor(() => board.got.some(({ type }) => type === "figures"));
    const kinds = () => late[0]?.got.map(({ type }) => type) ?? [];
    expect(kinds()).not.toContain("figures");
    owner.brief = async () => ({ brief });
    await answered({ page: "rank" });
    await waitFor(() => kinds().includes("brief"));
    expect(late[0]?.got.at(-1)).toEqual({ type: "brief", brief });
    expect(asks().at(-1)).toEqual({ action: "brief", taskId: "t1" });
    await pass(25);
    // The page is the answer there.
    expect(board.got.at(-1)).toEqual({ type: "page", page: "rank" });
  });

  it("covers a silence with a filler, and no sound with one", async () => {
    const { owner, said, push, ask, pass } = await speaking();
    owner.answers = turn;
    await ask();
    push("speech.chunk", chunk("Hm.", 0, { filler: "oneMoment" }), "sub");
    push("speech.chunk", chunk("Wait.", 0, { phrase: "stillWorking" }), "sub");
    await pass(600);
    push("speech.chunk", chunk("Wait.", 0, { phrase: "stillWorking" }), "sub");
    expect(said).toEqual(["en Hm.", "en Wait."]);
  });

  it("makes ahead what is said often, in the languages it may be said in, once it has a speaker and there is speech", async () => {
    const none = await speaking([microphone, talk]);
    none.rooms.speechChanged();
    expect(none.ahead).toEqual([]);
    const { ahead, rooms } = await speaking([speaker]);
    rooms.speechChanged();
    expect([...ahead].sort()).toEqual(
      [
        ...["timerDone", "turnFailed", "modelUnavailable", "stillWorking"].map((name) => `en ${name}`),
        ...SUPPORTED_LOCALES.flatMap((lang) => DEVICE_FILLER_NAMES.map((name) => `${lang} ${name}`)),
      ].sort(),
    );
  });

  it("answers aloud what was spoken and what a button asked, and in text alone what was typed", async () => {
    const { owner, said, board, ask, sessions } = await speaking([speaker, microphone, talk, button("top"), { type: "cap", cap: "text" }]);
    owner.answers = { kind: "intent", intent: "time", text: "Ten.", lang: "en", effects: [] } as unknown as DeviceUtteranceResult;
    await ask();
    expect(said).toEqual(["en Ten."]);
    board.reader.message({ type: "say", id: 1, text: "What time is it?" });
    await waitFor(() => board.got.filter((message) => message.type === "reply" && message.last).length === 2);
    expect(said.length).toBe(1);
    sessions[0]?.push({
      kind: "device.named",
      handle: "hall",
      name: "Hall",
      area: null,
      buttons: [{ button: "top", say: "What time is it?", lang: null, on: "tap" }],
    });
    board.reader.message({ type: "input", id: "top", event: "press", ageMs: 0 });
    board.reader.message({ type: "input", id: "top", event: "release", ageMs: 0, heldMs: 100 });
    await waitFor(() => said.length === 2);
  });

  it("rings a timer until a press, which begins no turn, and stops at the owner's word", async () => {
    const { owner, board, said, pass, press, ask } = await speaking();
    owner.answers = {
      kind: "intent",
      intent: "timer",
      text: "Set.",
      lang: "en",
      effects: [{ kind: "timer.set", seconds: 1 }],
    } as unknown as DeviceUtteranceResult;
    const listens = () => board.got.filter((message) => message.type === "listen" && message.on).length;
    await ask();
    await pass(400);
    await pass(20);
    const before = board.frames.length;
    // The bells look by a timer of their own, which no clock of the test's moves.
    await pass(1_500);
    await waitFor(() => board.frames.length > before + 5);
    press();
    expect([hushes(board), listens()]).toEqual([1, 1]);
    owner.answers = {
      kind: "intent",
      intent: "stop",
      text: "",
      lang: "en",
      effects: [{ kind: "interrupt" }],
    } as unknown as DeviceUtteranceResult;
    await ask();
    expect([said, listens()]).toEqual([["en Set."], 2]);
  });

  it("writes down when a timer runs out by the time of day, whatever its own clock says", async () => {
    const written: (readonly number[])[] = [];
    const { owner, clock, ask } = await speaking(undefined, {
      timersOf: () => ({ read: () => [], write: (dueAt) => written.push(dueAt) }),
    });
    clock.ms = 5_000;
    owner.answers = {
      kind: "intent",
      intent: "timer",
      text: "Set.",
      lang: "en",
      effects: [{ kind: "timer.set", seconds: 60 }],
    } as unknown as DeviceUtteranceResult;
    await ask();
    await waitFor(() => written.length === 1);
    expect(written).toEqual([[clock.wall + 65_000]]);
  });

  it("rings a timer that ran when the door was started again, and keeps none of a device that is gone", async () => {
    const file: { dueAt: readonly number[] } = { dueAt: [Date.parse("2026-07-01T09:00:01Z")] };
    const { rooms, board, pass } = await speaking(undefined, {
      timersOf: () => ({ read: () => file.dueAt, write: (dueAt) => (file.dueAt = dueAt) }),
    });
    await pass(1_500);
    await waitFor(() => board.frames.length > 5);
    expect(file.dueAt).toHaveLength(1);
    rooms.keep([]);
    expect(file.dueAt).toEqual([]);
  });

  it("says a reminder and tells the owner once, though a screen shows it too", async () => {
    const { said, asked, push, pass } = await speaking([speaker, { type: "cap", cap: "remind" }]);
    const notice = {
      noticeId: "notice-0001",
      notice: "reminder",
      say: "Take the bread out.",
      text: "Bread",
      lang: "en",
      dueAt: "2026-07-01T09:00:00Z",
    };
    push("device.notice", notice);
    push("device.notice", notice);
    await waitFor(() => said.length === 1);
    await pass(400);
    await pass(400);
    expect(said).toEqual(["en Take the bread out."]);
    expect(asked()).toEqual([{ action: "notice", noticeId: "notice-0001", answer: "said" }]);
  });

  it("says and shows what a chat has it, and tells the owner how each ended", async () => {
    const { said, board, asked, push, pass } = await speaking([speaker, { type: "cap", cap: "brief" }]);
    push("device.show", { id: "call_1", text: "Dinner is ready" });
    expect(board.got).toContainEqual({ type: "brief", brief: { kind: "words", text: "Dinner is ready" } });
    push("device.say", { id: "call_2", text: "Dinner.", lang: "en", ttlMs: 30_000 });
    await waitFor(() => said.length === 1);
    await pass(2_000);
    expect(asked()).toEqual([
      { action: "result", id: "call_1", outcome: "done" },
      { action: "result", id: "call_2", outcome: "done" },
    ]);
    // One taken back is said no more, and nobody waits to hear of it.
    push("device.say", { id: "call_3", text: "A long, long, long, story.", lang: "en", ttlMs: 30_000 });
    await waitFor(() => said.length === 2);
    const before = hushes(board);
    push("device.cancel", { id: "call_3" });
    await pass(400);
    expect([hushes(board) > before, asked().filter(({ action }) => action === "result").length]).toEqual([true, 2]);
  });

  it("has a board run a tool of its own, and says its lists again to an owner that begins anew", async () => {
    const mine = door();
    const claim: LinkCapability = { type: "cap", cap: "manifest", digest: "0a".repeat(32), bytes: 900 };
    const plain = mine.join([], "hall", "ear");
    const arm = mine.join([claim], "hall", "arm");
    for (const board of [plain, arm]) board.welcomed();
    const session = () => mine.sessions.at(-1);
    await waitFor(() => (session()?.asked.length ?? 0) >= 2);
    const asked = (...actions: string[]) => (session()?.asked ?? []).filter(({ action }) => actions.includes(action));
    const calls = () => asked("accept", "progress", "result");
    const call = (id: string, part?: string) =>
      session()?.push({
        kind: "device.call",
        id,
        n: 4,
        tool: "pose",
        input: { name: "wave" },
        ttlMs: 5_000,
        ...(part === undefined ? {} : { part }),
      });
    call("call_1", "arm");
    expect(arm.got.at(-1)).toEqual({ type: "call", id: "c1", n: 1, tool: "pose", input: { name: "wave" }, ttlMs: 5_000 });
    // One that declares nothing runs nothing, nor one that is not there.
    for (const part of ["ear", "eye", undefined]) call("call_2", part);
    expect(calls()).toEqual(Array.from({ length: 3 }, () => ({ action: "accept", id: "call_2", refused: "not_ready" })));
    arm.reader.message({ type: "accept", id: "c1" });
    arm.reader.message({ type: "result", id: "c1", outcome: "done" });
    expect(calls().slice(3)).toEqual([
      { action: "accept", id: "call_1" },
      { action: "result", id: "call_1", outcome: "done" },
    ]);
    call("call_3", "arm");
    session()?.push({ kind: "device.cancel", id: "call_3" });
    expect(arm.got.at(-1)).toEqual({ type: "cancel", id: "c2" });

    const piece = (n: number, last: boolean, id: string): Extract<LinkClientMessage, { readonly type: "catalog" }> => ({
      type: "catalog",
      ...{ id: "poses", version: 1, n, last },
      entries: [{ id }],
    });
    arm.reader.message(piece(0, false, "wave"));
    expect(asked("catalog")).toEqual([]);
    arm.reader.message(piece(1, true, "rest"));
    const list = { action: "catalog", part: "arm", id: "poses", version: 1, n: 0, last: true, entries: [{ id: "wave" }, { id: "rest" }] };
    expect(asked("catalog")).toEqual([list]);
    const refusals = (got: readonly object[]) => got.filter((one) => "error" in one);
    arm.reader.message(piece(2, true, "nod"));
    plain.reader.message(piece(0, true, "wave"));
    arm.reader.message({ type: "result", id: "c9", outcome: "done" });
    expect([refusals(arm.got), refusals(plain.got)]).toMatchObject([
      [{ error: "malformed" }, { error: "unknown" }],
      [{ error: "unknown" }],
    ]);

    call("call_4", "arm");
    const before = mine.sessions.length;
    mine.sessions.at(-1)?.drop();
    // Nobody is left who could stop it.
    await waitFor(() => arm.got.some((one) => "type" in one && one.type === "cancel" && one.id === "c3"));
    await waitFor(() => mine.sessions.length > before && asked("catalog").length > 0);
    expect(asked("catalog")).toEqual([list]);
    // Its end is known to nobody once the board is gone.
    call("call_5", "arm");
    arm.reader.closed();
    expect(calls().at(-1)).toEqual({ action: "result", id: "call_5", outcome: "failed", reason: "link" });
  });

  it("refuses what no board of it can say or show, and more than a few things to say at once", async () => {
    const mute = await speaking([{ type: "cap", cap: "text" }]);
    mute.push("device.say", { id: "call_1", text: "Dinner.", lang: "en", ttlMs: 30_000 });
    mute.push("device.show", { id: "call_2", text: "Dinner" });
    expect(mute.asked()).toEqual([
      { action: "accept", id: "call_1", refused: "not_ready" },
      { action: "accept", id: "call_2", refused: "not_ready" },
    ]);
    const { asked, push } = await speaking();
    for (const n of [1, 2, 3, 4, 5]) push("device.say", { id: `call_${String(n)}`, text: "Dinner.", lang: "en", ttlMs: 30_000 });
    expect(asked()).toEqual([{ action: "accept", id: "call_5", refused: "busy" }]);
  });

  it("tells the owner that nothing was heard at a press before the first word, a filler or not", async () => {
    const { owner, push, press, ask, asked } = await speaking();
    owner.answers = turn;
    for (const filler of [false, true]) {
      await ask();
      if (filler) push("speech.chunk", chunk("Hm.", 0, { filler: "oneMoment" }), "sub");
      push("speech.chunk", chunk("Ten, past.", 0), "sub");
      push("speech.chunk", chunk("Bye.", 1), "sub");
      press();
      await delay(5);
      expect(asked().at(-1), String(filler)).toEqual({
        action: "interrupt",
        speechMs: 400,
        // Without one the first word was sent at once, and nothing of it had sounded to a clause's end.
        heard: { taskId: "t1", chunkIndex: 0, chars: 0 },
      });
    }
  });

  it("answers in text alone what was said before a press, though its words were known after it", async () => {
    const { owner, board, push, press, ask, said, asked, hears } = await speaking([
      speaker,
      microphone,
      talk,
      { type: "cap", cap: "text" },
    ]);
    owner.answers = turn;
    let known = (): void => {};
    hears.held = new Promise((resolve) => (known = resolve));
    const asking = ask();
    await delay(5);
    press();
    known();
    await asking;
    push("speech.chunk", chunk("Ten.", 0), "sub");
    await waitFor(() => board.got.some((message) => message.type === "reply" && message.text === "Ten."));
    expect([said, board.frames.length]).toEqual([[], 0]);
    expect(asked().some(({ action }) => action === "utterance")).toBe(true);
  });

  it("asks what a card asks only once the person who talks has let go", async () => {
    const { board, said, push, press } = await speaking([speaker, microphone, talk, { type: "cap", cap: "card" }]);
    press();
    push("device.card", { cardId: "card-00001", card: "ask", title: "Milk", say: "Shall I add milk?", lang: "en", seconds: 60 });
    await delay(150);
    expect([said, board.frames.length]).toEqual([[], 0]);
    board.reader.message({ type: "input", id: "talk", event: "release", ageMs: 0, heldMs: 100 });
    await waitFor(() => said.length === 1);
  });

  it("goes on with a reply when a card is answered or a reminder is, and with a card when a reminder is", async () => {
    const { owner, board, push, ask, said, spoken, pass } = await speaking([
      speaker,
      microphone,
      talk,
      { type: "cap", cap: "card" },
      { type: "cap", cap: "remind" },
    ]);
    owner.answers = turn;
    await ask();
    push("speech.chunk", chunk("Ten.", 0), "sub");
    push("device.card", { cardId: "card-00001", card: "ask", title: "Milk", say: "Milk?", lang: "en", seconds: 60 });
    board.reader.message({ type: "answer", id: "notice-0001", answer: "done" });
    expect(hushes(board)).toBe(0);
    board.reader.message({ type: "answer", id: "card-00001", answer: "yes" });
    await pass(600);
    expect(spoken().at(-1)).toEqual({ action: "spoken", taskId: "t1", chunkIndex: 0, chars: 4, done: true });
    expect(said).toEqual(["en Ten.", "en Milk?"]);
  });

  it("ends a reply too at a press that stops a timer between two of its pieces", async () => {
    const { owner, push, pass, press, ask, asked, said, board } = await speaking();
    owner.answers = {
      kind: "intent",
      intent: "timer",
      text: "Set.",
      lang: "en",
      effects: [{ kind: "timer.set", seconds: 1 }],
    } as unknown as DeviceUtteranceResult;
    await ask();
    owner.answers = turn;
    await ask();
    push("speech.chunk", chunk("Ten.", 0), "sub");
    await pass(1_500);
    const before = board.frames.length;
    await waitFor(() => board.frames.length > before + 5);
    push("speech.chunk", chunk("Past.", 1), "sub");
    press();
    await delay(5);
    expect(asked().at(-1)).toEqual({ action: "interrupt", speechMs: 400, heard: { taskId: "t1", chunkIndex: 1, chars: 0 } });
    push("speech.chunk", chunk("Bye.", 2), "sub");
    expect(said).not.toContain("en Bye.");
  });

  it("says what a card asks until it is answered", async () => {
    const { said, board, push } = await speaking([speaker, { type: "cap", cap: "card" }]);
    push("device.card", { cardId: "card-00001", card: "ask", title: "Milk", say: "Shall I add milk?", lang: "en", seconds: 60 });
    await delay(25);
    expect([said, board.frames.length > 0]).toEqual([["en Shall I add milk?"], true]);
    board.reader.message({ type: "answer", id: "card-00001", answer: "yes" });
    expect(hushes(board)).toBe(1);
  });

  it("keeps the device while a timer runs, which another board may let go", async () => {
    const { owner, board, ask, join, sessions } = await speaking([speaker, microphone, talk], { heldMs: 20 });
    const answers = (effect: object) =>
      (owner.answers = { kind: "intent", intent: "timer", text: "Ok.", lang: "en", effects: [effect] } as unknown as DeviceUtteranceResult);
    answers({ kind: "timer.set", seconds: 600 });
    await ask();
    board.reader.closed();
    await delay(150);
    expect(sessions[0]?.closed).toBe(false);
    const other = join([{ type: "cap", cap: "text" }]);
    other.welcomed();
    answers({ kind: "timer.cancel" });
    other.reader.message({ type: "say", id: 1, text: "Stop the timer." });
    await waitFor(() => other.got.some((message) => message.type === "reply" && message.last));
    other.reader.closed();
    await waitFor(() => sessions[0]?.closed === true);
  });

  it("says nothing on once its last speaker is gone", async () => {
    const { owner, board, ask, push, asked, spoken, pass } = await speaking();
    owner.answers = turn;
    await ask();
    push("speech.chunk", chunk("Ten, past.", 0), "sub");
    await pass(200);
    board.reader.closed();
    expect(spoken().at(-1)).toEqual({ action: "spoken", taskId: "t1", chunkIndex: 0, chars: 0, done: false });
    expect(asked().some(({ action }) => action === "interrupt")).toBe(false);
  });
});
