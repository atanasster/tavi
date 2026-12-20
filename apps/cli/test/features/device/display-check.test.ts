import { createServer, type Server, type Socket } from "node:net";

import {
  DISPLAY_HOLD_MS,
  DISPLAY_LIVENESS_MS,
  type DisplayCapabilities,
  type DisplayCard,
  type DisplayInput,
  decodeMotionLine,
  encodeMotionFrame,
  OwnerMotionFrameSchema,
} from "@tavi/contracts";
import { socketEndpoint, temporaryDirectories } from "@tavi/test-support";
import { afterEach, describe, expect, it } from "vitest";

import {
  checkDisplay,
  DISPLAY_RECONNECT_TARGET_MS,
  type DisplayCheckAsk,
  displayReportText,
} from "../../../src/features/device/display-check.js";

const directories = temporaryDirectories();
const servers: Server[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) await new Promise((resolve) => server.close(resolve));
  directories.cleanup();
});

const PANEL: DisplayCapabilities = {
  catalog: ["face", "caption", "card.approval", "status"],
  face: "procedural",
  width: 480,
  height: 480,
  shape: "round",
  color: "rgb565",
  update: "fast",
  pointer: "coarse",
  buttons: 0,
  text: { scripts: ["latin"], lines: 3, columns: 24 },
};

/** A rule a screen in the tests breaks: each of the rules the check tests. */
type Broken = "rev" | "arming" | "hold" | "input-rev" | "future-rev" | "expiry" | "silence" | "epoch" | "slow-reconnect";

/**
 * A screen board on a socket, speaking version 4: it keeps the scene's cards by the rules (or breaks one), answers
 * beats, and is touched by a person who does what the check asks, as they see the screen.
 */
async function startScreen(broken?: Broken, capabilities: DisplayCapabilities = PANEL, absent = false) {
  const path = socketEndpoint(directories.create(), "screen.sock");
  let socket: Socket | undefined;
  let seq = 0;
  let epoch: string | undefined;
  let lastRev = -1;
  let heardAt = performance.now();
  /** The cards shown, by slot, with when each came and when it goes. */
  const shown = new Map<string, { readonly card: DisplayCard; readonly cameAt: number }>();
  /** A frame from the board: an answer on the connection it answers, a touch on the newest one. */
  const sendFrame = (frame: Parameters<typeof encodeMotionFrame>[1], to: Socket | undefined = socket) => {
    seq += 1;
    to?.write(`${encodeMotionFrame(seq, frame, 4)}\n`);
  };
  const fresh = (rev: number, frameEpoch?: string) => {
    if (frameEpoch !== undefined && frameEpoch !== epoch) {
      if (broken === "epoch" && epoch !== undefined && rev <= lastRev) return false;
      epoch = frameEpoch;
      lastRev = -1;
    }
    if (rev <= lastRev && broken !== "rev") return false;
    lastRev = Math.max(lastRev, rev);
    return true;
  };
  const showing = () => {
    const now = performance.now();
    return [...shown.values()].filter(({ card, cameAt }) => broken === "expiry" || now - cameAt < card.ttlMs);
  };
  let connections = 0;
  const server = createServer((connection) => {
    socket = connection;
    connections += 1;
    // A board slow to come back: each beat after a reconnect is answered 400 ms late.
    const lateBy = broken === "slow-reconnect" && connections > 1 ? 400 : 0;
    // The check closes its line while a beat's answer may still be on its way.
    connection.on("error", () => {});
    let buffered = "";
    connection.on("data", (chunk) => {
      buffered += chunk.toString("utf8");
      for (let newline = buffered.indexOf("\n"); newline >= 0; newline = buffered.indexOf("\n")) {
        const text = buffered.slice(0, newline);
        buffered = buffered.slice(newline + 1);
        const decoded = decodeMotionLine(text, OwnerMotionFrameSchema, 4, 1024);
        if (!decoded.ok) continue;
        heardAt = performance.now();
        const frame = decoded.frame;
        if (frame.type === "hello") sendFrame({ type: "hello", version: 4, display: capabilities }, connection);
        else if (frame.type === "beat" && frame.n !== undefined) {
          const n = frame.n;
          if (lateBy === 0) sendFrame({ type: "beat", n }, connection);
          else setTimeout(() => sendFrame({ type: "beat", n }, connection), lateBy);
        } else if (frame.type === "scene" && fresh(frame.scene.rev, frame.scene.epoch)) {
          shown.clear();
          for (const card of frame.scene.cards) shown.set(card.slot, { card, cameAt: performance.now() });
        } else if (frame.type === "card" && fresh(frame.card.rev))
          shown.set(frame.card.slot, { card: frame.card, cameAt: performance.now() });
      }
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(path, resolve));
  let inputs = 0;
  const input = (fields: Omit<DisplayInput, "inputId" | "rev">) => {
    inputs += 1;
    // A screen that names no rev it was shown (every touch says rev 0), or one it was never sent.
    const rev = broken === "input-rev" ? 0 : broken === "future-rev" ? lastRev + 5 : Math.max(0, lastRev);
    sendFrame({ type: "input", input: { inputId: `i${String(inputs)}`, rev, ...fields } });
  };
  /** A person's tap (or hold) on the card in the approval slot: the screen decides whether it is an accept. */
  const touch = (heldMs?: number) => {
    const found = showing().find(({ card }) => card.slot === "approval");
    if (found === undefined) return;
    const { card, cameAt } = found;
    if (performance.now() - cameAt < card.armMs && broken !== "arming") return;
    if (card.confirm === "hold" && (heldMs ?? 0) < DISPLAY_HOLD_MS && broken !== "hold") return;
    input({ action: "accept", cardId: card.cardId, ...(heldMs === undefined ? {} : { heldMs }) });
  };
  const lostOwner = () => broken !== "silence" && performance.now() - heardAt > DISPLAY_LIVENESS_MS;
  /** What a person does as the check asks. */
  const person = (_line: string, ask?: DisplayCheckAsk) => {
    if (absent) return;
    // A card is dimmed until it is armed: the person waits for it, as one would.
    if (ask === "accept") setTimeout(() => touch(), 400);
    if (ask === "tap-if-shown") setTimeout(() => touch(), 20);
    if (ask === "tap-then-hold") {
      setTimeout(() => touch(), 400);
      setTimeout(() => touch(DISPLAY_HOLD_MS + 100), 900);
    }
    // The card comes just after the ask: the person keeps tapping until it takes, past its arming.
    if (ask === "accept-at-once") for (let at = 20; at <= 5_000; at += 100) setTimeout(() => touch(), at);
    if (ask === "tap-if-lost" && lostOwner()) setTimeout(() => input({ action: "wake" }), 20);
  };
  return { path, person };
}

const run = async (broken?: Broken, capabilities?: DisplayCapabilities, absent?: boolean) => {
  const screen = await startScreen(broken, capabilities, absent);
  return checkDisplay(screen.path, { say: screen.person, touchMs: absent === true ? 500 : 6_000, answerMs: 1_000 });
};
const resultOf = (report: Awaited<ReturnType<typeof checkDisplay>>) =>
  Object.fromEntries(report.checks.map((check) => [check.name, check.result]));

describe("tavi device check-display", () => {
  it("passes a screen that keeps every rule, and says what it measured", async () => {
    const report = await run();
    expect(resultOf(report)).toEqual({
      handshake: "pass",
      scene: "pass",
      stale: "pass",
      arming: "pass",
      hold: "pass",
      rev: "pass",
      expiry: "pass",
      silence: "pass",
      reconnect: "pass",
    });
    expect(report.ok).toBe(true);
    // The reconnect is timed from the hello, against its target.
    expect(report.checks.find((one) => one.name === "reconnect")?.ms).toBeLessThan(DISPLAY_RECONNECT_TARGET_MS);
    const text = displayReportText(report);
    expect(text).toContain("version 4; 480×480 round, rgb565, fast updates, pointer coarse");
    expect(text).toMatch(/ok {3}arming: accepted \d+(\.\d)? ms after it was sent, armed for 4000 ms/);
    expect(text.endsWith("It conforms.")).toBe(true);
  }, 60_000);

  it.each<[Broken, string]>([
    ["rev", "stale"],
    ["arming", "arming"],
    ["hold", "hold"],
    ["input-rev", "rev"],
    ["future-rev", "rev"],
    ["expiry", "expiry"],
    ["silence", "silence"],
    ["epoch", "reconnect"],
    ["slow-reconnect", "reconnect"],
  ])(
    "fails a screen that breaks the %s rule, at its check",
    async (broken, check) => {
      const report = await run(broken);
      expect(report.checks.find((one) => one.name === check)?.result).toBe("fail");
      expect(report.ok).toBe(false);
    },
    60_000,
  );

  it("passes nothing a person must show when no one is at the screen", async () => {
    const report = await run(undefined, undefined, true);
    expect(resultOf(report)).toEqual({
      handshake: "pass",
      scene: "pass",
      stale: "skipped",
      arming: "skipped",
      hold: "skipped",
      rev: "skipped",
      expiry: "skipped",
      silence: "skipped",
      reconnect: "skipped",
    });
  }, 60_000);

  it("skips what a screen with nothing to touch cannot show, and fails a board that names no screen", async () => {
    const report = await run(undefined, { ...PANEL, catalog: ["caption", "status"], pointer: "none" });
    expect(resultOf(report)).toMatchObject({
      stale: "skipped",
      arming: "skipped",
      hold: "skipped",
      rev: "skipped",
      expiry: "skipped",
      reconnect: "pass",
    });
    const path = socketEndpoint(directories.create(), "head.sock");
    const server = createServer((connection) =>
      connection
        .on("error", () => {})
        .on("data", () =>
          connection.write(
            `${encodeMotionFrame(1, { type: "hello", version: 3, limits: { panDeg: 90, tiltDeg: 30, turnDeg: 0, moveCm: 0 } }, 1)}\n`,
          ),
        ),
    );
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(path, resolve));
    const head = await checkDisplay(path, { answerMs: 500, touchMs: 500 });
    expect(head.checks).toEqual([
      expect.objectContaining({ name: "handshake", result: "fail", detail: expect.stringContaining("naming no screen") }),
    ]);
  }, 60_000);
});
