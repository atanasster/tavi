import { SHIPPED_TOOL_RULES, type ToolRule } from "@tavi/contracts";
import { describe, expect, it } from "vitest";

import { createWorldState, type StampedObservation } from "@tavi/sensors";

import { matchDeviceCommand } from "../../../src/features/device/commands.js";
import { worldAnswer } from "../../../src/features/device/owner.js";
import { assessMotion, motionAllowedBy } from "../../../src/features/device/motion-tools.js";

describe("the device command model", () => {
  it("reads a command's directions and numbers", async () => {
    expect(await matchDeviceCommand("look 60 degrees to the right", "en")).toEqual({ kind: "look", panDeg: 60, tiltDeg: 0 });
    expect(await matchDeviceCommand("tavi look down", "en")).toEqual({ kind: "look", panDeg: 0, tiltDeg: -20 });
    expect(await matchDeviceCommand("turn left 45 degrees", "en")).toEqual({ kind: "turn", degrees: -45 });
    expect(await matchDeviceCommand("please turn around", "en")).toEqual({ kind: "turn", degrees: 180 });
    expect(await matchDeviceCommand("go back 20 cm", "en")).toEqual({ kind: "move", distanceCm: -20 });
    expect(await matchDeviceCommand("move forward half a meter", "en")).toEqual({ kind: "move", distanceCm: 50 });
    expect(await matchDeviceCommand("could you time three minutes", "en")).toMatchObject({ intent: { kind: "timer.set", seconds: 180 } });
    expect(await matchDeviceCommand("мини напред петдесет сантиметра", "bg")).toEqual({ kind: "move", distanceCm: 50 });
    expect(await matchDeviceCommand("сложи звука на шест", "bg")).toEqual({ kind: "volume.set", level: 6 });
  });

  it("reads “is anyone there?” and “is the door open?”, and not a request near them", async () => {
    expect(await matchDeviceCommand("is anybody there", "en")).toEqual({ kind: "world.presence" });
    expect(await matchDeviceCommand("is the front door open", "en")).toEqual({ kind: "world.door" });
    expect(await matchDeviceCommand("има ли някой тук", "bg")).toEqual({ kind: "world.presence" });
    expect(await matchDeviceCommand("отворена ли е вратата", "bg")).toEqual({ kind: "world.door" });
    expect(await matchDeviceCommand("is anyone there who can help me with taxes", "en")).toBeUndefined();
    expect(await matchDeviceCommand("open the window please", "en")).toBeUndefined();
  });

  it("answers them from what the sensors say, and leaves them to Home when nothing knows or nobody is seen", () => {
    let now = 1_000;
    const world = createWorldState({ monotonicMs: () => now });
    const seen = (kind: string, source: string, data?: Record<string, number>): void => {
      const observation: StampedObservation = {
        eventId: `${kind}-${String(now)}`,
        source,
        kind,
        trust: "external",
        arrivedMs: now,
        observedMs: now,
        ...(data === undefined ? {} : { data }),
      };
      world.observe(observation);
    };
    expect(worldAnswer("world.presence", world.snapshot())).toBeUndefined();
    expect(worldAnswer("world.door", world.snapshot())).toBeUndefined();
    seen("presence.entered", "device:radar", { count: 2 });
    expect(worldAnswer("world.presence", world.snapshot())).toBe("command.world.several");
    seen("presence.left", "device:radar");
    now += 60_000;
    // Asked aloud, someone is there whatever the sensor says: Home answers, never "nobody".
    expect(worldAnswer("world.presence", world.snapshot())).toBeUndefined();
    seen("contact.closed", "ha:binary_sensor.front");
    expect(worldAnswer("world.door", world.snapshot())).toBe("command.world.closed");
    // With another door that is not heard, that they are closed is not known.
    seen("contact.closed", "ha:binary_sensor.shed");
    world.down(["ha:binary_sensor.shed"]);
    expect(worldAnswer("world.door", world.snapshot())).toBeUndefined();
    seen("contact.opened", "ha:binary_sensor.back");
    expect(worldAnswer("world.door", world.snapshot())).toBe("command.world.open");
  });

  it("looks at the person only when it knows where their voice came from", async () => {
    expect(await matchDeviceCommand("look at me", "en")).toBeUndefined();
    expect(await matchDeviceCommand("look at me", "en", { azimuthDeg: -42.4 })).toEqual({
      kind: "look",
      panDeg: -42,
      tiltDeg: 0,
      toward: "me",
    });
  });

  it("abstains when the slots do not read cleanly, or the sentence only shares a command's words", async () => {
    for (const text of [
      "move forward",
      "look lift",
      "turn the lights on",
      "stop by the shop later",
      "look up the weather",
      "set the volume to eleven",
    ])
      expect(await matchDeviceCommand(text, "en"), text).toBeUndefined();
    expect(await matchDeviceCommand("x".repeat(200), "en")).toBeUndefined();
  });

  it("leaves a number written with a separator to the model rather than read its parts as two numbers", async () => {
    for (const text of ["go back 0.5 meters", "move forward 1.5 meters", "look right 22.5 degrees", "set a timer for 2.5 minutes"])
      expect(await matchDeviceCommand(text, "en"), text).toBeUndefined();
    expect(await matchDeviceCommand("мини напред 1,5 метра", "bg")).toBeUndefined();
    expect(await matchDeviceCommand("go back 50 centimeters", "en")).toEqual({ kind: "move", distanceCm: -50 });
  });
});

describe("a spoken motion command's permission", () => {
  const allow = (toolPattern: string, decision: ToolRule["decision"] = "allow"): ToolRule => ({
    ruleId: `r-${toolPattern}-${decision}`,
    toolPattern,
    decision,
    workspaceId: "default",
    source: "operator",
    createdBy: "operator",
    createdVia: "cli",
    createdAt: "2026-12-03T00:00:00.000Z",
  });

  it("moves only where a rule allows the tool outright", () => {
    expect(motionAllowedBy(SHIPPED_TOOL_RULES, "motion.look_at")).toBe(false);
    expect(motionAllowedBy([...SHIPPED_TOOL_RULES, allow("motion.look_at")], "motion.look_at")).toBe(true);
    expect(motionAllowedBy([...SHIPPED_TOOL_RULES, allow("motion.look_at")], "motion.move")).toBe(false);
    expect(motionAllowedBy([allow("motion.*"), allow("motion.move", "ask")], "motion.move")).toBe(false);
  });
});

describe("a move's approval card", () => {
  it("says the move in words, not the tool's id, in the workspace's language (SER8 DEV-15)", () => {
    expect(assessMotion("motion.turn", { degrees: 30 }).display?.title).toBe("Turn 30° to the right");
    expect(assessMotion("motion.turn", { degrees: -90 }).display?.title).toBe("Turn 90° to the left");
    expect(assessMotion("motion.move", { distanceCm: -20 }).display?.title).toBe("Drive 20 cm back");
    expect(assessMotion("motion.look_at", { panDeg: -15, tiltDeg: 10 }).display?.title).toBe("Look 15° left and 10° up");
    expect(assessMotion("motion.turn", { degrees: "far" }).display?.title).toBe("Move the device");
    expect(assessMotion("motion.turn", { degrees: 30 }, { locale: "bg" } as never).display?.title).toBe("Завърти се на 30° надясно");
  });
});
