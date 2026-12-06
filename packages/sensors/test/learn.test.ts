import { sensorLimitsOf } from "@tavi/contracts";
import { describe, expect, it } from "vitest";

import {
  BACKOFF_MAX_MS,
  DISMISS_WINDOW_MS,
  LEARN_MAX_SHIFT,
  LEARN_MIN_SAMPLES,
  PRIOR_WEIGHTS,
  createKindLimiter,
  learnShifts,
  periodOf,
  promotes,
  replayDecisions,
  samplesOf,
  shiftStatement,
  weightsWithShifts,
  type LoggedDecision,
} from "../src/index.js";

const LIMITS = sensorLimitsOf("presence.entered", undefined, undefined);

describe("backing off", () => {
  it("doubles a kind's debounce when what it started is dismissed, and halves it back for each let stand", () => {
    const limiter = createKindLimiter();
    limiter.started("presence.entered", 0);
    expect(limiter.dismissed(5_000)).toBe("presence.entered");
    expect(limiter.backoff("presence.entered")).toBe(2);
    expect(limiter.lastDismissedMs("presence.entered")).toBe(5_000);
    // Twice the minute now.
    expect(limiter.refusal("presence.entered", 90_000, LIMITS)).toBe("debounced");
    expect(limiter.refusal("presence.entered", 120_000, LIMITS)).toBeUndefined();
    limiter.started("presence.entered", 120_000);
    // Let stand past the window: halved back.
    expect(limiter.refusal("gesture.wave", 120_000 + DISMISS_WINDOW_MS, LIMITS)).toBeUndefined();
    expect(limiter.backoff("presence.entered")).toBe(1);
  });

  it("keeps a fading rate of what each kind started that was let stand", () => {
    const limiter = createKindLimiter();
    expect(limiter.acceptRate("presence.entered", 0)).toBeUndefined();
    limiter.started("presence.entered", 0);
    expect(limiter.acceptRate("presence.entered", DISMISS_WINDOW_MS)).toBe(1);
    limiter.started("presence.entered", 100_000);
    limiter.dismissed(101_000);
    expect(limiter.acceptRate("presence.entered", 101_000)).toBeCloseTo(0.7);
    expect(limiter.acceptRate("gesture.wave", 101_000)).toBeUndefined();
  });

  it("keeps each kind's start apart, so a wave right after a greeting neither hides nor takes its dismissal", () => {
    const limiter = createKindLimiter();
    limiter.started("presence.entered", 0);
    limiter.dismissed(1_000);
    limiter.started("presence.entered", 200_000);
    limiter.started("gesture.wave", 205_000);
    // The person stops the wave: the wave backs off, and the greeting, let stand, halves back.
    expect(limiter.dismissed(206_000)).toBe("gesture.wave");
    limiter.refusal("presence.entered", 200_000 + DISMISS_WINDOW_MS, LIMITS);
    expect(limiter.backoff("presence.entered")).toBe(1);
    expect(limiter.backoff("gesture.wave")).toBe(2);
  });

  it("dismisses only within the window, never an alarm, and grows to a day at most", () => {
    const limiter = createKindLimiter();
    limiter.started("presence.entered", 0);
    expect(limiter.dismissed(DISMISS_WINDOW_MS)).toBeUndefined();
    limiter.started("safety.smoke", 20_000);
    expect(limiter.dismissed(21_000)).toBeUndefined();
    let at = 100_000;
    for (let index = 0; index < 40; index += 1) {
      limiter.started("gesture.wave", at);
      limiter.dismissed(at + 1);
      at += 1_000;
    }
    expect(limiter.refusal("gesture.wave", at + BACKOFF_MAX_MS - 2_000, LIMITS)).toBe("debounced");
    expect(limiter.refusal("gesture.wave", at + BACKOFF_MAX_MS, LIMITS)).toBeUndefined();
  });
});

/** A decision the owner logged at `local` that started a greeting, `index` minutes into the day. */
function greeted(local: string, index: number, kind = "presence.entered"): LoggedDecision {
  const at = new Date(Date.UTC(2026, 11, 3, 0, index)).toISOString();
  return { at, local, kind, action: "react", outcome: "started", features: {} };
}
const dismissed = (decision: LoggedDecision): LoggedDecision => ({
  ...decision,
  at: new Date(Date.parse(decision.at) + 3_000).toISOString(),
  outcome: "dismissed",
});

describe("learning from dismissals", () => {
  it("learns a kind greets less often in the part of the day it is mostly stopped, within bounds", () => {
    const log: LoggedDecision[] = [];
    for (let index = 0; index < 10; index += 1) {
      const morning = greeted("07:30", index * 10);
      log.push(morning, dismissed(morning));
      log.push(greeted("12:00", index * 10 + 5));
    }
    const shifts = learnShifts(samplesOf(log));
    // Every midday greeting was let stand: it greets more readily then.
    expect(shifts.map(shiftStatement)).toEqual(["Greets you more readily between 09:00 and 18:00", "Greets you less often before 09:00"]);
    const shift = shifts.find((one) => one.period === "early");
    expect(shift).toMatchObject({ kind: "presence.entered", period: "early", samples: 10, acceptRate: 0 });
    expect(shift?.shift).toBeLessThan(0);
    expect(shift?.shift).toBeGreaterThanOrEqual(-LEARN_MAX_SHIFT);
    if (shift === undefined) return;
    expect(weightsWithShifts(PRIOR_WEIGHTS, shifts, 7).bias["presence.entered"]).toBe(
      (PRIOR_WEIGHTS.bias["presence.entered"] ?? 0) + shift.shift,
    );
    expect(weightsWithShifts(PRIOR_WEIGHTS, shifts, 20)).toBe(PRIOR_WEIGHTS);
  });

  it("promotes a lesson from a group the person mostly stopped, though it misses the few they let stand", () => {
    const log: LoggedDecision[] = [];
    for (let index = 0; index < 10; index += 1) {
      const morning = greeted("07:30", index * 10);
      log.push(morning, ...(index < 7 ? [dismissed(morning)] : []));
    }
    const lesson = learnShifts(samplesOf(log));
    const candidate = replayDecisions(log, lesson);
    const current = replayDecisions(log, []);
    expect(current).toMatchObject({ falseInterrupts: 7, missedWanted: 0 });
    expect(candidate).toMatchObject({ falseInterrupts: 0, missedWanted: 3 });
    expect(promotes(candidate, current)).toBe(true);
  });

  it("learns nothing from a few answers, from alarms, or from before a reset", () => {
    const few = Array.from({ length: LEARN_MIN_SAMPLES - 1 }, (_, index) => greeted("07:00", index));
    expect(learnShifts(samplesOf(few.flatMap((one) => [one, dismissed(one)])))).toEqual([]);
    const alarms = Array.from({ length: 20 }, (_, index) => greeted("07:00", index, "safety.smoke"));
    expect(samplesOf(alarms.flatMap((one) => [one, dismissed(one)]))).toEqual([]);
    const many = Array.from({ length: 20 }, (_, index) => greeted("07:00", index));
    expect(samplesOf(many, { "presence.entered@early": "2026-12-04T00:00:00.000Z" })).toEqual([]);
    expect(periodOf(8)).toBe("early");
    expect(periodOf(18)).toBe("evening");
  });

  it("scores the replay on the answers learning may read: none from before a reset, while rules still hold on them", () => {
    const log: LoggedDecision[] = [];
    for (let index = 0; index < 10; index += 1) {
      const morning = greeted("07:30", index * 10);
      log.push(morning, dismissed(morning));
    }
    const reset = { "presence.entered@early": "2026-12-04T00:00:00.000Z" };
    // The person reset the mornings after these answers: they no longer count for or against a lesson.
    expect(replayDecisions(log, [])).toMatchObject({ samples: 10, falseInterrupts: 10 });
    expect(replayDecisions(log, [], PRIOR_WEIGHTS, reset)).toMatchObject({ samples: 0, falseInterrupts: 0, missedWanted: 0 });
    // A rule's veto and an alarm still hold on decisions from before the reset.
    const vetoed: LoggedDecision = { ...greeted("07:30", 500), outcome: "ignored", action: "ignore", rule: "quiet-hours" };
    const alarm = greeted("07:30", 501, "safety.smoke");
    expect(replayDecisions([vetoed, alarm], [], PRIOR_WEIGHTS, reset).guardrailViolations).toBe(0);
  });

  it("promotes a lesson only when the replay of the stored log scores it no worse", () => {
    const log: LoggedDecision[] = [];
    for (let index = 0; index < 10; index += 1) {
      const morning = greeted("07:30", index * 10);
      log.push(morning, dismissed(morning));
    }
    const current = replayDecisions(log, []);
    expect(current).toMatchObject({ samples: 10, falseInterrupts: 10, missedWanted: 0, guardrailViolations: 0 });
    const lesson = learnShifts(samplesOf(log));
    expect(promotes(replayDecisions(log, lesson), current)).toBe(true);
    // A rule's veto holds whatever the shift.
    const vetoed: LoggedDecision = { ...greeted("07:30", 500), outcome: "ignored", action: "ignore", rule: "quiet-hours" };
    expect(
      replayDecisions([vetoed], [{ kind: "presence.entered", period: "early", shift: 9, samples: 10, acceptRate: 1 }]).guardrailViolations,
    ).toBe(0);
    // Worse than what is in use: kept out.
    const wanted = Array.from({ length: 10 }, (_, index) => greeted("12:00", index));
    const harsh = [{ kind: "presence.entered", period: "day" as const, shift: -40, samples: 10, acceptRate: 0 }];
    expect(promotes(replayDecisions(wanted, harsh), replayDecisions(wanted, []))).toBe(false);
  });
});
