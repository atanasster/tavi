import type { DeviceDescription, DeviceMotion as DeviceMoves, ManifestTool } from "@tavi/contracts";
import { definedOnly } from "@tavi/contracts/util";

import { onlyOnce, type DeviceCallEnd } from "./calls.js";
import { lastOfBoards, type WatchedDevice } from "./last-heard.js";
import { somebodyIsAt } from "./reach.js";

/**
 * What moves in a room, for whoever asks from another one. One moves a part of a device at a time. Nothing begins to move
 * unless somebody is known to be there, or, of a head or a movement in place, it was said there first. A pickup, a "stop"
 * and somebody talking over the device end what moves on it, whoever asked for that, and a turn that began before does not
 * move it again.
 */

export type { DeviceMoves };

/** A movement: of a head or in place, of an arm. What drives about is moved by nobody from here. */
export interface Movement {
  readonly kind: "gesture" | "move";
  /** The board that moves, and which part of it, where it has several. */
  readonly board: string | null;
  readonly part?: string | undefined;
  /** The device announces itself, for that long, before it moves. */
  readonly warnS?: number | undefined;
}

/** What moves the part that has a tool: a board that is one thing has no part to name, and is itself the mover. */
export const moverOf = ({ capabilities: { moves = [] } }: DeviceDescription, { exec }: ManifestTool): DeviceMoves | undefined =>
  moves.find(({ id }) => id === (exec.part ?? "board"));

/** How soon the first of its movers stands still once told to, by what it says of itself. */
export function soonestStop(manifest: DeviceDescription | undefined): number | undefined {
  const all = (manifest?.capabilities.moves ?? []).flatMap(({ stopMs }) => stopMs ?? []);
  return all.length === 0 ? undefined : Math.min(...all);
}

/** How a tool of its own moves it, if it does, by what its body says of how that moves. */
export const movementOf = (board: string | null, { exec }: ManifestTool, moves: DeviceMoves | undefined): Movement | undefined =>
  exec.class === "gesture" || exec.class === "move"
    ? { kind: exec.class, board, ...definedOnly({ part: exec.part, warnS: moves?.warnS }) }
    : undefined;

/** Whether a manifest is of something that moves, be it in place. */
export const movesAtAll = ({ capabilities, tools }: DeviceDescription): boolean =>
  capabilities.moves !== undefined || tools.some(({ exec }) => exec.class === "move" || exec.class === "gesture");

/** Why it may move now: somebody pressed a button there, is sensed there or spoke there, or it is said there first, by the device or by us. */
export type Hold = "pressed" | "present" | "spoken" | "announces" | "said";
/** How long after somebody was there they are taken to be there still. */
export const THERE_MS = 2 * 60_000;

/** The turn that asks. */
export interface MovingTurn {
  readonly id: string;
  /** The chat it is of; a rule has none. */
  readonly chat?: string | undefined;
  /** When it began, by the owner's clock. */
  readonly startedMs: number;
}

/** Why a turn may not move a device any more: it was stopped since the turn began, something was in the way, or it was refused too often. */
type Barred = "stopped" | "blocked" | "refused";
/** Why it may not move: `nobody`, none is known to be there and it cannot be said there; `away`, it is not connected. */
type Unheld = Barred | "nobody" | "away";
/** What came of a movement: `busy`, another moves it. */
export type MovedEnd = DeviceCallEnd | { readonly how: "held"; readonly why: Unheld | "busy" };

interface MoveAsked {
  readonly target: WatchedDevice;
  readonly movement: Movement;
  /** Whether whoever asks may know that somebody is there. */
  readonly knows: boolean;
  readonly turn: MovingTurn;
  /** The call's own: the same one again is answered as it was, and moves nothing again. */
  readonly key: string;
  readonly signal?: AbortSignal | undefined;
}

export interface Movers {
  /** Why it may move now, or why it may not, as things are known at this moment. */
  readonly held: (asked: Pick<MoveAsked, "target" | "movement" | "knows" | "turn">) => { readonly by: Hold } | { readonly why: Unheld };
  /** Moves it with `run`, once it may. The signal `run` is given ends with whoever asked, and with whatever stops the device. */
  readonly move: (asked: MoveAsked, run: (signal: AbortSignal) => Promise<DeviceCallEnd>) => Promise<MovedEnd>;
  /** Whether anything moves it now, or is about to. */
  readonly moving: (deviceId: string) => boolean;
  /** The same, or it did not say how its last movement ended. */
  readonly mayMove: (deviceId: string) => boolean;
  /** Ends every movement of it, whoever asked. */
  readonly halt: (deviceId: string) => void;
  /** Ends every movement that a turn of that chat asked for, wherever it is, and that turn moves nothing more. */
  readonly haltAskedBy: (chat: string) => void;
  /** Somebody spoke or typed at the device. */
  readonly spoken: (deviceId: string) => void;
  /** A person did not let that turn move it. */
  readonly denied: (deviceId: string, turn: MovingTurn) => void;
}

/** After how many movements refused one after another a turn asks for no more. */
const REFUSED_MAX = 3;
/** How many turns, and how many devices, are kept. */
const KEPT_MAX = 256;

function remember<V>(kept: Map<string, V>, key: string, value: V): void {
  kept.delete(key);
  kept.set(key, value);
  if (kept.size > KEPT_MAX) kept.delete(kept.keys().next().value ?? "");
}

interface Under {
  readonly deviceId: string;
  readonly board: string | null;
  readonly part: string | undefined;
  readonly chat: string | undefined;
  readonly halted: AbortController;
}

export function deviceMovers({
  now,
  canSay,
  say,
}: {
  /** Milliseconds, by the owner's clock. */
  readonly now: () => number;
  /** Whether the device has a voice or a screen to say it with. */
  readonly canSay: (target: WatchedDevice) => boolean;
  /** Says there that it is about to move, and answers how that ended. */
  readonly say: (target: WatchedDevice, key: string, signal: AbortSignal) => Promise<DeviceCallEnd>;
}): Movers {
  const under = new Set<Under>();
  /** The devices of which nobody knows whether they still move. */
  const unsure = new Set<string>();
  const haltedAt = new Map<string, number>();
  const chatHaltedAt = new Map<string, number>();
  const spokenAt = new Map<string, number>();
  const turns = new Map<string, { readonly refused: number; readonly blocked: boolean }>();
  const once = onlyOnce<MovedEnd>((end) => end.how === "held" || (end.how === "ended" ? end.outcome === "expired" : end.how !== "unknown"));

  const nameOf = (deviceId: string, { id }: MovingTurn): string => `${deviceId}\u0000${id}`;
  const barred = (deviceId: string, turn: MovingTurn): Barred | undefined => {
    const lastHalt = Math.max(haltedAt.get(deviceId) ?? -Infinity, chatHaltedAt.get(turn.chat ?? "") ?? -Infinity);
    if (lastHalt >= turn.startedMs) return "stopped";
    const of = turns.get(nameOf(deviceId, turn));
    if (of?.blocked === true) return "blocked";
    return (of?.refused ?? 0) >= REFUSED_MAX ? "refused" : undefined;
  };
  const refusedOnce = (deviceId: string, turn: MovingTurn): void => {
    const name = nameOf(deviceId, turn);
    const of = turns.get(name);
    remember(turns, name, { blocked: of?.blocked === true, refused: (of?.refused ?? 0) + 1 });
  };

  const whoIsThere = (target: WatchedDevice): Hold | undefined => {
    if (now() - (spokenAt.get(target.device.id) ?? -Infinity) <= THERE_MS) return "spoken";
    if (lastOfBoards(target).some(({ pressed }) => pressed !== undefined && pressed.ageMs <= THERE_MS)) return "pressed";
    return somebodyIsAt(target) === true ? "present" : undefined;
  };
  const held: Movers["held"] = ({ target, movement: { kind, warnS }, knows, turn }) => {
    if (!target.connected) return { why: "away" };
    // Before what stopped it: that would tell of somebody there.
    if (kind === "move" && !knows) return { why: "nobody" };
    const why = barred(target.device.id, turn);
    if (why !== undefined) return { why };
    const there = knows ? whoIsThere(target) : undefined;
    if (there !== undefined) return { by: there };
    if (kind !== "gesture") return { why: "nobody" };
    if (warnS !== undefined && warnS > 0) return { by: "announces" };
    return canSay(target) ? { by: "said" } : { why: "nobody" };
  };

  /** What became of it, as it bears on what the turn asks for next. */
  const noted = (deviceId: string, turn: MovingTurn, end: DeviceCallEnd): DeviceCallEnd => {
    if (end.how === "unknown") unsure.add(deviceId);
    else if (end.how === "refused") refusedOnce(deviceId, turn);
    else if (end.how === "ended") {
      unsure.delete(deviceId);
      remember(turns, nameOf(deviceId, turn), {
        refused: 0,
        blocked: end.outcome === "blocked" || turns.get(nameOf(deviceId, turn))?.blocked === true,
      });
    }
    return end;
  };

  return {
    held,
    move: async (asked, run) =>
      await once(asked.key, async () => {
        const { target, movement, turn, key, signal } = asked;
        const deviceId = target.device.id;
        const { board, part } = movement;
        const isSame = (one: Under): boolean =>
          one.deviceId === deviceId && one.board === board && (one.part === undefined || part === undefined || one.part === part);
        const before = held(asked);
        if ("why" in before) return { how: "held", why: before.why };
        // Two that both waited to be announced must not both begin after.
        if ([...under].some(isSame)) return { how: "held", why: "busy" };
        const mine: Under = { deviceId, board, part, chat: turn.chat, halted: new AbortController() };
        under.add(mine);
        const either = signal === undefined ? mine.halted.signal : AbortSignal.any([signal, mine.halted.signal]);
        try {
          if (before.by === "said") {
            const said = await say(target, `${key}:first`, either).catch((): DeviceCallEnd => ({ how: "unknown" }));
            signal?.throwIfAborted();
            const since = barred(deviceId, turn);
            if (since !== undefined) return { how: "held", why: since };
            if (said.how === "away") return said;
            if (said.how !== "ended" || said.outcome !== "done") return { how: "held", why: "nobody" };
          }
          // Halted or not, it ended as the device says, or nobody knows how: `mine` is under way until then.
          const end = noted(deviceId, turn, await run(either));
          signal?.throwIfAborted();
          return end;
        } finally {
          under.delete(mine);
        }
      }),
    moving: (deviceId) => [...under].some((one) => one.deviceId === deviceId),
    mayMove: (deviceId) => unsure.has(deviceId) || [...under].some((one) => one.deviceId === deviceId),
    halt: (deviceId) => {
      remember(haltedAt, deviceId, now());
      unsure.delete(deviceId);
      for (const one of [...under]) if (one.deviceId === deviceId) one.halted.abort();
    },
    haltAskedBy: (chat) => {
      remember(chatHaltedAt, chat, now());
      for (const one of [...under]) if (one.chat === chat) one.halted.abort();
    },
    spoken: (deviceId) => remember(spokenAt, deviceId, now()),
    denied: refusedOnce,
  };
}
