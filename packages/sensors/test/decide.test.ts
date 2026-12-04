import { SENSOR_DEBOUNCE_MS, SENSOR_TURNS_PER_HOUR, sensorLimitsOf } from "@tavi/contracts";
import { describe, expect, it } from "vitest";

import {
  PRIOR_WEIGHTS,
  SENSOR_FEATURES,
  createHeldItems,
  SAFETY_REPEAT_MS,
  createKindLimiter,
  decideSensor,
  hardRuleOf,
  featuresOf,
  type AttentionSlice,
  type DecisionInput,
  type PresenceSlice,
  type SensorRule,
} from "../src/index.js";

const DEFAULTS = sensorLimitsOf("presence.entered", undefined, undefined);
const TURN_KINDS = ["presence.entered", "presence.left", "gesture.wave"] as const;
const NOTHING_KNOWN = { presence: { state: "unknown" }, attention: {}, localHour: 12, nowMs: 1_000 } as const;

describe("the kind limiter", () => {
  it("lets a kind start once a minute at most, and a handful an hour", () => {
    const limiter = createKindLimiter();
    const admit = (kind: string, at: number) => {
      const refusal = limiter.refusal(kind, at, DEFAULTS);
      if (refusal === undefined) limiter.started(kind, at);
      return refusal;
    };
    // Only what started counts.
    expect(limiter.refusal("presence.entered", 0, DEFAULTS)).toBeUndefined();
    expect(admit("presence.entered", 0)).toBeUndefined();
    // Someone pacing in the doorway is greeted once; a wave is its own kind.
    expect(admit("presence.entered", SENSOR_DEBOUNCE_MS - 1)).toBe("debounced");
    expect(admit("gesture.wave", 1)).toBeUndefined();
    let at = 0;
    for (let turn = 1; turn < SENSOR_TURNS_PER_HOUR; turn += 1) {
      at += SENSOR_DEBOUNCE_MS;
      expect(admit("presence.entered", at)).toBeUndefined();
    }
    expect(admit("presence.entered", at + SENSOR_DEBOUNCE_MS)).toBe("rate-limited");
    // An hour after the first, it may start one again.
    expect(admit("presence.entered", 3_600_000)).toBeUndefined();
  });

  it("takes each kind's own debounce and cap", () => {
    const limiter = createKindLimiter();
    const limits = sensorLimitsOf("gesture.wave", { "gesture.wave": 5_000 }, { "gesture.wave": 2 });
    limiter.started("gesture.wave", 0);
    expect(limiter.refusal("gesture.wave", 4_999, limits)).toBe("debounced");
    expect(limiter.refusal("gesture.wave", 5_000, limits)).toBeUndefined();
    limiter.started("gesture.wave", 5_000);
    expect(limiter.refusal("gesture.wave", 20_000, limits)).toBe("rate-limited");
  });
});

describe("the decision model", () => {
  it("acts on every kind that answers when nothing else is known, as before the model", () => {
    for (const kind of [...TURN_KINDS, "audio.event", "safety.smoke", "safety.co", "safety.water"])
      expect(decideSensor({ kind, ...NOTHING_KNOWN }).action).toBe("react");
    expect(featuresOf({ kind: "presence.entered", ...NOTHING_KNOWN })).toEqual({ night: 0 });
  });

  it("holds a doorbell while the person is on a call, and drops a greeting instead", () => {
    const onCall = { ...NOTHING_KNOWN, attention: { micInUse: true, speaking: true } };
    expect(decideSensor({ kind: "audio.event", ...onCall })).toMatchObject({ action: "defer", holdMs: 1_800_000 });
    expect(decideSensor({ kind: "presence.entered", ...onCall }).action).toBe("ignore");
    // An alarm is said whatever the person is doing.
    expect(decideSensor({ kind: "safety.smoke", ...onCall }).action).toBe("react");
  });

  it("reads a doubtful detector and a recent dismissal as reasons to let it pass", () => {
    expect(decideSensor({ kind: "gesture.wave", ...NOTHING_KNOWN, confidence: 0.1 }).action).toBe("ignore");
    expect(decideSensor({ kind: "presence.entered", ...NOTHING_KNOWN, lastDismissedMs: 900, attention: { busy: true } }).action).toBe(
      "ignore",
    );
  });

  it("lets a rule's veto stand, whatever the model would say", () => {
    const decision = decideSensor({ kind: "presence.entered", ...NOTHING_KNOWN, rule: "debounced" });
    expect(decision).toMatchObject({ action: "ignore", rule: "debounced" });
    expect(decision.p).toBeGreaterThan(0.5);
  });

  it("never acts on a non-safety kind in quiet hours, for any feature vector (property)", () => {
    // A small deterministic generator: every run checks the same vectors.
    let seed = 42;
    const random = () => {
      seed = (seed * 1_103_515_245 + 12_345) % 2 ** 31;
      return seed / 2 ** 31;
    };
    const maybe = <T>(value: T): T | undefined => (random() < 0.3 ? undefined : value);
    const kinds = [...TURN_KINDS, "audio.event", "contact.opened", "env.reading"];
    const rules: readonly SensorRule[] = ["quiet-hours", "muted", "busy", "debounced", "rate-limited"];
    for (let index = 0; index < 5_000; index += 1) {
      const attention: AttentionSlice = Object.fromEntries(
        Object.entries({
          speaking: maybe(random() < 0.5),
          facing: maybe(random() < 0.5),
          micInUse: maybe(random() < 0.5),
          busy: maybe(random() < 0.5),
          lastSpokeMs: maybe(random() * 1_000_000),
        }).filter(([, value]) => value !== undefined),
      );
      const presence: PresenceSlice = { state: "present", ...(random() < 0.5 ? { count: Math.floor(random() * 5) } : {}) };
      const input: DecisionInput = {
        kind: kinds[Math.floor(random() * kinds.length)] ?? "presence.entered",
        presence,
        attention,
        localHour: Math.floor(random() * 24),
        nowMs: 1_000_000,
        rule: rules[Math.floor(random() * rules.length)] ?? "quiet-hours",
        ...(random() < 0.5 ? { confidence: random() } : {}),
        ...(random() < 0.5 ? { acceptRate: random() } : {}),
        ...(random() < 0.5 ? { lastDismissedMs: random() * 1_000_000 } : {}),
      };
      expect(decideSensor(input).action).toBe("ignore");
    }
  });

  it("always says an alarm the rules let through, for any feature vector (property)", () => {
    let seed = 7;
    const random = () => {
      seed = (seed * 1_103_515_245 + 12_345) % 2 ** 31;
      return seed / 2 ** 31;
    };
    for (let index = 0; index < 2_000; index += 1) {
      const attention: AttentionSlice = {
        speaking: random() < 0.5,
        micInUse: random() < 0.5,
        busy: random() < 0.5,
        facing: random() < 0.5,
        idle: random() < 0.5 ? "away" : "active",
      };
      const input: DecisionInput = {
        kind: ["safety.smoke", "safety.co", "safety.water"][Math.floor(random() * 3)] ?? "safety.smoke",
        presence: { state: "present", count: Math.floor(random() * 5) },
        attention,
        localHour: Math.floor(random() * 24),
        nowMs: 1_000_000,
        confidence: random(),
        acceptRate: random(),
        lastDismissedMs: 999_999,
      };
      expect(decideSensor(input).action).toBe("react");
    }
  });

  it("ships a prior with a weight for every feature it reads", () => {
    for (const feature of SENSOR_FEATURES) expect(PRIOR_WEIGHTS.weights[feature]).toBeTypeOf("number");
  });
});

describe("the hard rules", () => {
  const base = { nowMs: 0, muted: false, quiet: false, busy: false, limits: DEFAULTS };
  it("veto in order: muted, quiet hours, busy, then too soon or too often", () => {
    const limiter = createKindLimiter();
    expect(hardRuleOf(limiter, { ...base, kind: "presence.entered", muted: true, quiet: true })).toBe("muted");
    expect(hardRuleOf(limiter, { ...base, kind: "presence.entered", quiet: true, busy: true })).toBe("quiet-hours");
    expect(hardRuleOf(limiter, { ...base, kind: "presence.entered", busy: true })).toBe("busy");
    limiter.started("presence.entered", 0);
    expect(hardRuleOf(limiter, { ...base, kind: "presence.entered", nowMs: 1 })).toBe("debounced");
  });

  it("let an alarm through quiet hours and every cap, said again only after half a minute", () => {
    const limiter = createKindLimiter();
    expect(hardRuleOf(limiter, { ...base, kind: "safety.smoke", quiet: true })).toBeUndefined();
    for (let index = 0; index < 100; index += 1) limiter.started("safety.smoke", index * SAFETY_REPEAT_MS);
    expect(hardRuleOf(limiter, { ...base, kind: "safety.smoke", nowMs: 100 * SAFETY_REPEAT_MS - 1 })).toBe("debounced");
    expect(hardRuleOf(limiter, { ...base, kind: "safety.smoke", nowMs: 100 * SAFETY_REPEAT_MS })).toBeUndefined();
    // The mute switch still holds an alarm back: the device hears nothing while it is on.
    expect(hardRuleOf(limiter, { ...base, kind: "safety.smoke", muted: true })).toBe("muted");
  });
});

describe("the held items", () => {
  it("keep one item a kind until it may go, and drop one past its hold", () => {
    const held = createHeldItems<string>();
    held.hold("audio.event", "first", 1_000);
    held.hold("audio.event", "second", 2_000);
    held.hold("contact.opened", "door", 500);
    expect(held.size).toBe(2);
    expect(held.release(100, () => false)).toBeUndefined();
    expect(held.release(600, (entry) => entry.kind === "contact.opened")).toBeUndefined();
    expect(held.size).toBe(1);
    expect(held.release(700, () => true)).toMatchObject({ kind: "audio.event", item: "second" });
    expect(held.size).toBe(0);
  });
});
