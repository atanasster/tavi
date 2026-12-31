import type { HomeSensorFact, SensorEmission } from "@tavi/contracts";
import { delay, fakeThings } from "@tavi/test-support";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createHomeThings } from "../../../src/features/things/owner.js";
import { createSensedThings } from "../../../src/features/things/sensed.js";

/** What a home's things sense, from the thing that says it to what the home's sensors are told. */

const stops: (() => unknown)[] = [];
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
});

const DOOR = "fake:home/1";
const LEAK = "fake:home/2";

async function home(fails: (sensor: string) => boolean = () => false) {
  const warned: string[] = [];
  const emitted: string[] = [];
  const heard: [string, HomeSensorFact][] = [];
  const quiet: string[] = [];
  const since: (number | undefined)[] = [];
  const clock = { nowMs: 1_000 };
  const sensed = createSensedThings({
    monotonicMs: () => clock.nowMs,
    warn: (message) => void warned.push(message),
    handlers: async () => ({
      emit: ({ sensor, kind }: SensorEmission) => void emitted.push(`${kind} ${sensor}`),
      heard: ({ sensor, fact, sinceMs }) => {
        if (fails(sensor)) throw new Error("it could not be written down");
        since.push(sinceMs);
        if (fact !== undefined) heard.push([sensor, fact]);
      },
      silent: (sensors) => void quiet.push(...sensors.map((one) => `silent ${one}`)),
      back: (sensors) => void quiet.push(...sensors.map((one) => `back ${one}`)),
      down: (sensors) => void quiet.push(...sensors.map((one) => `down ${one}`)),
    }),
  });
  const things = createHomeThings({ monotonicMs: () => clock.nowMs, warn: () => undefined, sensors: sensed });
  const fake = fakeThings("fake:home", [
    { id: DOOR, kind: "sensor", there: true, has: [], reads: [{ part: "1", is: "door" }] },
    { id: LEAK, kind: "sensor", there: true, has: [], reads: [{ part: "1", is: "water" }] },
  ]);
  stops.push(things.attach(fake.provider));
  await vi.waitFor(() => expect(things.state(LEAK)).toBe("there"));
  // All of it is told one after another, with nothing to wait for but the one before.
  const settled = async (): Promise<void> => await delay(0);
  return { sensed, fake, emitted, heard, quiet, since, clock, settled, warned };
}

describe("what the home's things sense", () => {
  it("is told once the home's sensors are on, and starts something only where a person has the thing in the home", async () => {
    const { sensed, fake, emitted, heard, settled } = await home();
    fake.senses(DOOR, "1", { is: "contact", open: true });
    await settled();
    expect([heard, emitted]).toEqual([[], []]);
    sensed.renew(true, new Set());
    await settled();
    expect(heard).toEqual([[`${DOOR}/1`, { is: "contact", open: true }]]);
    expect(emitted).toEqual([]);
    sensed.renew(true, new Set([DOOR]));
    fake.senses(DOOR, "1", { is: "contact", open: false });
    await settled();
    expect(emitted).toEqual([`contact.opened ${DOOR}/1`, `contact.closed ${DOOR}/1`]);
    sensed.renew(false, new Set([DOOR]));
    fake.senses(DOOR, "1", { is: "contact", open: true });
    fake.pressed(DOOR, "1");
    await settled();
    expect(emitted).toHaveLength(2);
  });

  it("starts nothing twice for one state, and an alarm not again until it was over", async () => {
    const { sensed, fake, emitted, settled } = await home();
    sensed.renew(true, new Set([DOOR, LEAK]));
    const wet = (on: boolean) => fake.senses(LEAK, "1", { is: "water", on });
    wet(true);
    wet(true);
    fake.down("no answer");
    fake.back();
    wet(true);
    await settled();
    expect(emitted).toEqual([`safety.water ${LEAK}/1`]);
    wet(false);
    wet(true);
    await settled();
    expect(emitted).toEqual([`safety.water ${LEAK}/1`, `safety.water ${LEAK}/1`]);
  });

  it("starts anew for a door that was away meanwhile, and tells of a button each time", async () => {
    const { sensed, fake, emitted, quiet, settled } = await home();
    sensed.renew(true, new Set([DOOR]));
    fake.senses(DOOR, "1", { is: "contact", open: true });
    fake.away(DOOR);
    fake.senses(DOOR, "1", { is: "contact", open: true });
    fake.pressed(DOOR, "1");
    fake.pressed(DOOR, "1");
    await settled();
    expect(quiet).toContain(`silent ${DOOR}/1`);
    expect(emitted).toEqual([
      `contact.opened ${DOOR}/1`,
      `contact.opened ${DOOR}/1`,
      `button.pressed ${DOOR}/1`,
      `button.pressed ${DOOR}/1`,
    ]);
  });

  it("tells a doorbell from a button, and since when a thing is as it is, also later", async () => {
    const { sensed, fake, emitted, since, clock, settled } = await home();
    fake.senses(DOOR, "1", { is: "contact", open: true }, 400);
    clock.nowMs += 100;
    sensed.renew(true, new Set([DOOR]));
    fake.pressed(DOOR, "2", true);
    await settled();
    expect(since).toEqual([500]);
    expect(emitted).toEqual([`contact.opened ${DOOR}/1`, `audio.event ${DOOR}/2`]);
  });

  it("calls the one part quiet that its thing is unsure of", async () => {
    const { sensed, fake, quiet, settled } = await home();
    sensed.renew(true, new Set([LEAK]));
    fake.senses(LEAK, "1", { is: "water", on: false });
    fake.unsure(LEAK, "1");
    await settled();
    expect(quiet.at(-1)).toBe(`silent ${LEAK}/1`);
  });

  it("is told of the others where one could not be told", async () => {
    const { sensed, fake, heard, settled, warned } = await home((sensor) => sensor.startsWith(DOOR));
    sensed.renew(true, new Set());
    fake.senses(DOOR, "1", { is: "contact", open: true });
    fake.senses(LEAK, "1", { is: "water", on: false });
    await settled();
    expect(heard).toEqual([[`${LEAK}/1`, { is: "water", on: false }]]);
    expect(warned).toHaveLength(1);
  });

  it("is no sign of a sensor that went quiet while the home's sensors were off", async () => {
    const { sensed, fake, heard, quiet, settled } = await home();
    sensed.renew(true, new Set([LEAK]));
    fake.senses(LEAK, "1", { is: "water", on: false });
    await settled();
    sensed.renew(false, new Set([LEAK]));
    fake.away(LEAK);
    await settled();
    quiet.length = 0;
    sensed.renew(true, new Set([LEAK]));
    await settled();
    expect(heard).toHaveLength(2);
    expect(quiet).toEqual([`silent ${LEAK}/1`]);
    // One that was taken out is told of no more.
    fake.gone(LEAK);
    sensed.renew(false, new Set());
    sensed.renew(true, new Set());
    await settled();
    expect(heard).toHaveLength(2);
  });
});
