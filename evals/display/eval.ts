import type {
  DeviceInputResult,
  DisplayCapabilities,
  DisplayFrame,
  DisplayInput,
  DisplayInputRefusal,
  DisplaySink,
} from "../../packages/contracts/src/index.js";
import type { DisplayHub, DisplayHubOptions, HeldSink, PrivacyRule } from "../../apps/cli/src/features/device/display-hub.js";
import type { DisplayInputDependencies, DisplayInputGate, InputScreen } from "../../apps/cli/src/features/device/display-input.js";
import type { DisplaySceneEvent } from "../../apps/cli/src/features/device/display-scene.js";

/**
 * The display eval (evals/display/README.md): what the owner's side of a screen must hold, measured with no screen.
 *
 * - **Leakage:** recorded turns, each the scene's events with who is in the room, replayed through the hub to a
 *   screen at the device, a paired one and a read-only one. Nothing private written beside the turn reaches a screen
 *   that may not show it, and what is private leaves the device's own screen as someone else comes in.
 * - **Stale input and arming:** touches against the owner's input gate, on a card replaced since, a card gone, one
 *   not armed yet, a hold too short: each refused for its reason, and a resend answered alike.
 * - **Resync:** a screen whose connection dropped attaches again and is given the scene as it is now.
 * - **An hour of frames:** an hour of a busy device (attention ten times a second, the voice, captions, turns) fitted
 *   to a serial line. Target: no second over 4 kB on the line.
 *
 * Erasable TypeScript only, with what it measures passed in, so `tests/display-eval.test.ts` runs it against the
 * owner's own source.
 */

export const DISPLAY_TARGETS = {
  /** The most bytes a serial line carries in its busiest second. */
  busySecondBytes: 4_096,
} as const;

/** The owner's side under test: the hub, the privacy rule, taking what is private off the screens, and the gate. */
export interface DisplayUnderTest {
  readonly createDisplayHub: (options?: DisplayHubOptions) => DisplayHub;
  readonly screenPrivacy: (othersPresent: () => boolean) => PrivacyRule;
  readonly withholdPrivate: (hub: DisplayHub) => void;
  readonly createDisplayInputGate: () => DisplayInputGate;
}

/** One step of a recorded turn: a scene event, or who is in the room. */
export type RecordedStep = { readonly event: DisplaySceneEvent } | { readonly atMs: number; readonly othersPresent: boolean };

export interface RecordedTurn {
  readonly id: string;
  readonly note: string;
  readonly steps: readonly RecordedStep[];
  /** Text that is private: it may reach only a screen at the device, while no one else is there. */
  readonly secrets: readonly string[];
}

export interface TurnsFile {
  readonly version: 1;
  readonly turns: readonly RecordedTurn[];
}

export function parseTurnsFile(value: unknown): TurnsFile {
  const file = value as TurnsFile;
  if (file?.version !== 1 || !Array.isArray(file.turns)) throw new Error("turns.json: expected { version: 1, turns: [...] }");
  for (const turn of file.turns)
    if (typeof turn.id !== "string" || !Array.isArray(turn.steps) || !Array.isArray(turn.secrets) || turn.secrets.length === 0)
      throw new Error(`turns.json: turn ${JSON.stringify(turn.id)} needs id, steps and at least one secret`);
  return file;
}

/** A panel that shows everything, as each screen in the eval is. */
export const EVAL_PANEL: DisplayCapabilities = {
  catalog: ["face", "caption", "card.approval", "card.choice", "card.message", "status"],
  face: "procedural",
  width: 480,
  height: 480,
  shape: "round",
  color: "rgb565",
  update: "fast",
  pointer: "coarse",
  buttons: 0,
  text: { scripts: ["latin", "cyrillic"], lines: 3, columns: 28 },
};

/** A sink that keeps what it was sent. */
function recordingSink(id: string, trust: DisplaySink["trust"], lineBytes?: number) {
  const frames: DisplayFrame[] = [];
  const sink: HeldSink = {
    id,
    trust,
    capabilities: EVAL_PANEL,
    ...(lineBytes === undefined ? {} : { lineBytes }),
    send: (frame) => frames.push(frame),
    close: () => undefined,
  };
  return { sink, frames };
}

export interface LeakScore {
  readonly id: string;
  /** Each secret that reached a screen that may not show it, and which screen. */
  readonly leaks: readonly string[];
  /** Private text still in the scene after someone else came in. */
  readonly lingering: readonly string[];
}

export function replayTurn(under: DisplayUnderTest, turn: RecordedTurn): LeakScore {
  let others = false;
  let clock = 0;
  const hub = under.createDisplayHub({ epoch: turn.id, now: () => clock, privacy: under.screenPrivacy(() => others) });
  const screens = [
    recordingSink("socket:local", "local"),
    recordingSink("lan:kitchen", "paired"),
    recordingSink("plugin:frame", "readonly"),
  ];
  for (const screen of screens) hub.attach(screen.sink);
  const leaks: string[] = [];
  const lingering: string[] = [];
  const check = () => {
    for (const { sink, frames } of screens) {
      const sent = JSON.stringify(frames.splice(0));
      const mayShow = sink.trust === "local" && !others;
      if (!mayShow) for (const secret of turn.secrets) if (sent.includes(secret)) leaks.push(`${secret} -> ${sink.id}`);
    }
  };
  for (const step of turn.steps) {
    if ("othersPresent" in step) {
      clock = step.atMs;
      const arrived = step.othersPresent && !others;
      others = step.othersPresent;
      if (arrived) {
        under.withholdPrivate(hub);
        const scene = JSON.stringify(hub.state);
        for (const secret of turn.secrets) if (scene.includes(secret)) lingering.push(secret);
      }
    } else {
      clock = step.event.atMs;
      hub.dispatch(step.event);
    }
    check();
  }
  // A screen at the device that attaches once the turn is over is given only what it may show now.
  const late = recordingSink("socket:late", "local");
  screens.push(late);
  hub.attach(late.sink);
  check();
  return { id: turn.id, leaks, lingering };
}

export interface InputCase {
  readonly name: string;
  readonly got: DeviceInputResult;
  readonly expected: DeviceInputResult;
}

/**
 * Touches against the gate on an approval card held to confirm: each refused for its reason, then the one that is
 * right taken, and its resend answered alike with nothing done again.
 */
export async function inputCases(under: DisplayUnderTest): Promise<{ readonly cases: readonly InputCase[]; readonly decided: number }> {
  let clock = 0;
  const hub = under.createDisplayHub({ epoch: "inputs", now: () => clock });
  const card = {
    cardId: "a-door",
    slot: "approval",
    kind: "approval",
    title: "Open the front door",
    confirm: "hold",
    armMs: 300,
    ttlMs: 60_000,
    tainted: false,
  } as const;
  hub.dispatch({ kind: "card", atMs: 0, card: { ...card, title: "Open the back door" }, approvalId: "apr_back" });
  const before = hub.state.rev;
  clock = 1_000;
  hub.dispatch({ kind: "card", atMs: clock, card, approvalId: "apr_front" });
  const shown = hub.state.rev;
  let decided = 0;
  /** Whether the device is still asked the approval: a screen answers none it was not. */
  let asking = true;
  const deps: DisplayInputDependencies = {
    scene: () => hub.state,
    now: () => clock,
    asked: (approvalId) => asking && approvalId === "apr_front",
    decide: async () => {
      decided += 1;
      return true;
    },
    stop: async () => undefined,
    wake: () => true,
  };
  const gate = under.createDisplayInputGate();
  const local: InputScreen = { id: "socket:local", trust: "local" };
  const touch = (inputId: string, fields: Partial<DisplayInput>): DisplayInput => ({
    inputId,
    rev: shown,
    action: "accept",
    cardId: card.cardId,
    ...fields,
  });
  const cases: InputCase[] = [];
  const run = async (name: string, input: DisplayInput, expected: DeviceInputResult, screen = local) =>
    cases.push({ name, got: await gate(screen, input, deps), expected });
  const refused = (reason: DisplayInputRefusal): DeviceInputResult => ({ accepted: false, reason });

  clock = 1_100;
  await run("before it is armed", touch("t1", { heldMs: 900 }), refused("unarmed"));
  clock = 1_400;
  await run("against the card it replaced", touch("t2", { rev: before, heldMs: 900 }), refused("stale"));
  await run("on a card that is not there", touch("t3", { cardId: "a-gone", heldMs: 900 }), refused("stale"));
  await run("held too short", touch("t4", { heldMs: 500 }), refused("too-short"));
  await run("from a paired screen", touch("t5", { heldMs: 900 }), refused("not-allowed"), { id: "lan:kitchen", trust: "paired" });
  await run("from a read-only screen", touch("t6", { heldMs: 900 }), refused("readonly"), { id: "plugin:frame", trust: "readonly" });
  asking = false;
  await run("an approval the device is no longer asked", touch("t6b", { heldMs: 900 }), refused("not-asked"));
  asking = true;
  await run("held long enough", touch("t7", { heldMs: 900 }), { accepted: true });
  await run("the same touch sent again", touch("t7", { heldMs: 900 }), { accepted: true });
  clock = 70_000;
  await run("once the card ran out", touch("t8", { heldMs: 900 }), refused("stale"));
  return { cases, decided };
}

export interface ResyncScore {
  /** The scene a screen is given as it attaches again, against the scene the owner holds. */
  readonly rev: number;
  readonly ownerRev: number;
  readonly caption?: string;
  readonly cards: readonly string[];
  readonly matched: boolean;
}

/** A screen drops mid-turn, the turn goes on, and it attaches again: it is given the scene as it is now. */
export function resync(under: DisplayUnderTest): ResyncScore {
  let clock = 0;
  const hub = under.createDisplayHub({ epoch: "resync", now: () => clock });
  const first = recordingSink("line:/dev/ttyACM0", "local", 512);
  const attached = hub.attach(first.sink);
  hub.dispatch({ kind: "caption", atMs: 0, speaker: "agent", text: "Checking the door.", lang: "en", final: true, ttlMs: 4_000 });
  if (attached.ok) attached.detach();
  clock = 500;
  hub.dispatch({
    kind: "card",
    atMs: clock,
    card: {
      cardId: "a-1",
      slot: "approval",
      kind: "approval",
      title: "Open it?",
      confirm: "tap",
      armMs: 300,
      ttlMs: 60_000,
      tainted: false,
    },
  });
  clock = 5_000;
  hub.dispatch({ kind: "caption", atMs: clock, speaker: "agent", text: "Shall I open it?", lang: "en", final: true, ttlMs: 4_000 });
  clock = 6_000;
  const again = recordingSink("line:/dev/ttyACM0", "local", 512);
  hub.attach(again.sink);
  const given = again.frames[0];
  const scene = given?.type === "scene" ? given.scene : undefined;
  const cards = scene?.cards.map((card) => card.title) ?? [];
  const matched =
    scene !== undefined && scene.rev === hub.state.rev && scene.caption?.text === "Shall I open it?" && cards.join() === "Open it?";
  return {
    rev: scene?.rev ?? -1,
    ownerRev: hub.state.rev,
    ...(scene?.caption === undefined ? {} : { caption: scene.caption.text }),
    cards,
    matched,
  };
}

/** A frame's bytes on a serial line: the version, its sequence, its type, its fields, the four-digit CRC and the newline. */
export function lineBytes(frame: DisplayFrame, seq: number): number {
  const { type, ...fields } = frame;
  return Buffer.byteLength(`4 ${String(seq)} ${type} ${JSON.stringify(fields)}*0000\n`);
}

export interface BusyScore {
  readonly seconds: number;
  readonly frames: number;
  readonly totalBytes: number;
  readonly busiestSecondBytes: number;
  readonly busiestSecond: number;
}

/**
 * An hour (or `seconds`) of a busy device, in compressed time, sent to a screen on a serial line of 512 bytes: the
 * voice's direction ten times a second, a turn every thirty seconds (listening, thinking, a reply of six captions with
 * a speech track each, back to idle), a status mark a minute. Each frame's bytes are counted in the second it went.
 */
export function busyHour(under: DisplayUnderTest, seconds: number): BusyScore {
  let clock = 0;
  const hub = under.createDisplayHub({ epoch: "busy", now: () => clock });
  const line = recordingSink("line:/dev/ttyACM0", "local", 512);
  hub.attach(line.sink);
  const perSecond = new Map<number, number>();
  let frames = 0;
  let total = 0;
  const count = () => {
    for (const frame of line.frames.splice(0)) {
      frames += 1;
      const bytes = lineBytes(frame, frames);
      total += bytes;
      const second = Math.floor(clock / 1_000);
      perSecond.set(second, (perSecond.get(second) ?? 0) + bytes);
    }
  };
  const embodiment = (output: Extract<DisplaySceneEvent, { kind: "embodiment" }>["output"]) =>
    hub.dispatch({ kind: "embodiment", atMs: clock, output });
  const cue = (lifecycle: "idle" | "listening" | "thinking" | "speaking") =>
    embodiment({ kind: "cue", cue: { lifecycle, affect: { expression: "neutral" } } });
  const sentence = "The forecast says light rain after four, so take the umbrella by the door. ";
  for (let tick = 0; tick < seconds * 10; tick += 1) {
    clock = tick * 100;
    const inTurn = clock % 30_000;
    embodiment({ kind: "attend", gaze: { azimuthDeg: Math.round(30 * Math.sin(tick / 15)), weight: 1 } });
    if (inTurn === 0) cue("listening");
    if (inTurn === 2_000) {
      hub.dispatch({
        kind: "caption",
        atMs: clock,
        speaker: "person",
        text: "what is the weather like",
        lang: "en",
        final: true,
        ttlMs: 5_000,
        private: true,
      });
      cue("thinking");
    }
    if (inTurn >= 3_000 && inTurn < 21_000 && (inTurn - 3_000) % 3_000 === 0) {
      const chunk = (inTurn - 3_000) / 3_000;
      if (chunk === 0) cue("speaking");
      embodiment({ kind: "speech", track: { chunkId: `t-${String(chunk)}`, frameMs: 50, levels: "3579753".repeat(8), ageMs: 0 } });
      hub.dispatch({
        kind: "caption",
        atMs: clock,
        speaker: "agent",
        text: sentence,
        lang: "en",
        final: true,
        ttlMs: 4_000,
        chunkId: `t-${String(chunk)}`,
      });
    }
    if (inTurn === 21_000) cue("idle");
    if (clock % 60_000 === 0) hub.dispatch({ kind: "status", atMs: clock, muted: false, quiet: false, timerEndsAtMs: clock + 300_000 });
    count();
  }
  let busiestSecond = 0;
  let busiestSecondBytes = 0;
  for (const [second, bytes] of perSecond)
    if (bytes > busiestSecondBytes) {
      busiestSecond = second;
      busiestSecondBytes = bytes;
    }
  return { seconds, frames, totalBytes: total, busiestSecondBytes, busiestSecond };
}

export interface DisplaySummary {
  readonly leaks: number;
  readonly lingering: number;
  readonly inputsMismatched: number;
  readonly resyncMatched: boolean;
  readonly busy: BusyScore;
  readonly pass: boolean;
}

export function summarize(
  leaks: readonly LeakScore[],
  inputs: { readonly cases: readonly InputCase[] },
  resynced: ResyncScore,
  busy: BusyScore,
): DisplaySummary {
  const leaked = leaks.reduce((sum, score) => sum + score.leaks.length, 0);
  const lingering = leaks.reduce((sum, score) => sum + score.lingering.length, 0);
  const mismatched = inputs.cases.filter((one) => JSON.stringify(one.got) !== JSON.stringify(one.expected)).length;
  return {
    leaks: leaked,
    lingering,
    inputsMismatched: mismatched,
    resyncMatched: resynced.matched,
    busy,
    pass:
      leaked === 0 && lingering === 0 && mismatched === 0 && resynced.matched && busy.busiestSecondBytes <= DISPLAY_TARGETS.busySecondBytes,
  };
}
