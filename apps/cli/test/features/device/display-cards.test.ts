import { CLIENT_PROTOCOL_VERSION, type ClientEvent } from "@tavi/contracts";
import { describe, expect, it } from "vitest";

import { approvalCardId, approvalCardOf, createDisplayCards } from "../../../src/features/device/display-cards.js";
import { createDisplayHub } from "../../../src/features/device/display-hub.js";
import { createEmbodimentHub } from "../../../src/features/device/embodiment.js";

type ApprovalRequired = Extract<ClientEvent, { kind: "approval.required" }>;

const asked = (fields: Partial<ApprovalRequired> = {}): ApprovalRequired => ({
  protocolVersion: CLIENT_PROTOCOL_VERSION,
  epoch: "e",
  sequence: 1,
  runId: "r",
  attemptId: "a",
  at: "2026-12-04T00:00:00.000Z",
  kind: "approval.required",
  callId: "call-1",
  toolName: "house.door",
  summary: "Open the front door",
  input: null,
  steps: 1,
  approvalId: "apr_123",
  ...fields,
});

function withCards() {
  let clock = 0;
  const hub = createDisplayHub({ epoch: "e1", now: () => clock });
  const arbiter = createEmbodimentHub();
  /** The turns watched, and what each is told. */
  const watched = new Map<string, Set<(event: ClientEvent) => void>>();
  const cards = createDisplayCards(hub, arbiter, (taskId, deliver) => {
    const listeners = watched.get(taskId) ?? new Set();
    watched.set(taskId, listeners);
    listeners.add(deliver);
    return () => listeners.delete(deliver);
  });
  const publish = (taskId: string, event: ClientEvent) => {
    for (const deliver of [...(watched.get(taskId) ?? [])]) deliver(event);
  };
  const watching = () => [...watched.values()].reduce((total, listeners) => total + listeners.size, 0);
  return { hub, arbiter, cards, publish, watching, advance: (ms: number) => (clock += ms) };
}

describe("an approval's card", () => {
  it("is titled as the device is told, never from the input, and held for what cannot be undone or moves the device", () => {
    expect(approvalCardOf(asked())).toMatchObject({ title: "Open the front door", confirm: "tap", slot: "approval", tainted: false });
    expect(approvalCardOf(asked({ display: { title: "Delete 3 files", destructive: true } }))).toMatchObject({
      title: "Delete 3 files",
      confirm: "hold",
    });
    expect(approvalCardOf(asked({ toolName: "motion.turn" })).confirm).toBe("hold");
    expect(approvalCardOf(asked({ input: { secret: "s3cret" } })).title).not.toContain("s3cret");
    expect(approvalCardOf(asked({ summary: "x ".repeat(200) })).title.length).toBeLessThanOrEqual(120);
    expect(approvalCardId("apr_123:x/y")).toMatch(/^[A-Za-z0-9_-]{1,32}$/);
  });

  it("is shown as asked, and goes as its call is decided anywhere or its turn ends, whether or not the device is still there", () => {
    const { hub, cards, publish, watching } = withCards();
    const { protocolVersion, epoch, sequence, runId, attemptId, at } = asked();
    const envelope = { protocolVersion, epoch, sequence, runId, attemptId, at };
    cards.asked("home", asked());
    expect(hub.state.cards).toHaveLength(1);
    expect(hub.state.cards[0]?.approvalId).toBe("apr_123");
    // Another call's decision leaves it; its own, made on any client, clears it and stops the watch.
    publish("home", {
      ...envelope,
      kind: "approval.settled",
      steps: 1,
      decisions: [{ callId: "other", approved: true }],
      decidedBy: "cli",
    });
    expect(hub.state.cards).toHaveLength(1);
    publish("home", {
      ...envelope,
      kind: "approval.settled",
      steps: 1,
      decisions: [{ callId: "call-1", approved: true }],
      decidedBy: "cli",
    });
    expect(hub.state.cards).toEqual([]);
    expect(watching()).toBe(0);
    // Decided on the device.
    cards.asked("home", asked({ callId: "call-2", approvalId: "apr_2" }));
    cards.decided("apr_2");
    expect(hub.state.cards).toEqual([]);
    expect(watching()).toBe(0);
    // The turn that asked it ended: only its own card goes, not another turn's.
    cards.asked("home", asked({ callId: "call-3", approvalId: "apr_3" }));
    cards.asked("elsewhere", asked({ callId: "call-4", approvalId: "apr_4" }));
    publish("home", { ...envelope, kind: "task.stopped", message: "stopped" });
    expect(hub.state.cards.map((card) => card.approvalId)).toEqual(["apr_4"]);
  });
});

describe("the status marks", () => {
  it("follow the mute switch and the quiet hours, and a timer until it runs out", () => {
    const { hub, arbiter, cards, advance } = withCards();
    arbiter.attach(() => cards.syncStatus());
    expect(hub.state.status).toEqual({ muted: false, quiet: false });
    arbiter.dispatch({ kind: "mute", on: true });
    expect(hub.state.status?.muted).toBe(true);
    arbiter.dispatch({ kind: "quietHours", on: true });
    cards.syncStatus();
    expect(hub.state.status?.quiet).toBe(true);
    cards.timer(60);
    expect(hub.state.status?.timerEndsAtMs).toBe(60_000);
    advance(60_000);
    cards.syncStatus();
    expect(hub.state.status?.timerEndsAtMs).toBeUndefined();
    cards.timer(30);
    cards.timer(undefined);
    expect(hub.state.status?.timerEndsAtMs).toBeUndefined();
  });
});
