import {
  IPC_PASSWORD_NEEDED,
  type Home,
  type HomeHistoryMove,
  type ThingCheck,
  type ThingsList,
  type ThingsPayload,
  type ThingsPower,
  type ThingsSystems,
} from "@tavi/contracts";
import { fakeLamp, fakePlug, fakeThings } from "@tavi/test-support";
import { afterEach, expect, vi } from "vitest";

import { createThingAdding } from "../../src/features/things/adding.js";
import { thingsCommand } from "../../src/features/things/command.js";
import { createHomeThings } from "../../src/features/things/owner.js";
import { createHomeAssistantKey, HomeAssistantSignIns } from "../../src/features/things/home-assistant.js";
import { createHomeSystems } from "../../src/features/things/systems.js";
import { coreEnglish } from "@tavi/contracts/locales/core";
import { keptInMemory } from "./secrets.js";

/** A home with a lamp, a bridge with two more and a plug that waits to be added, and all that the owner answers of them. */

export const BRIDGE = "fake:home/9";
/** Those with an account, the main admin first. */
const PEOPLE = [
  { id: "operator", name: "Ana" },
  { id: "p-sam", name: "Sam" },
  { id: "p-kim", name: "Kim" },
];
const behind = (part: number) => ({ ...fakeLamp(`${BRIDGE}-${String(part)}`, `Bulb ${String(part)}`), behind: BRIDGE });
export const CODE = "3497-011-2332";

/** Call once, at a suite's top level: each home is let go of after its test. */
export function houses() {
  const stops: (() => unknown)[] = [];
  afterEach(async () => {
    for (const stop of stops.splice(0)) await stop();
  });
  return async (start?: Home) => await house(stops, start);
}

async function house(stops: (() => unknown)[], start: Home = { rooms: [{ id: "r1", name: "Hall" }], things: [] }) {
  const things = createHomeThings({ monotonicMs: () => 0, warn: () => undefined });
  const fake = fakeThings("fake:home", [fakeLamp("fake:home/1"), behind(1), behind(2)], { [CODE]: fakePlug("fake:home/5") });
  stops.push(things.attach(fake.provider));
  await vi.waitFor(() => expect(things.state(`${BRIDGE}-2`)).toBe("there"));
  const adding = createThingAdding(() => undefined);
  const home = { now: start };
  const own = vi.fn(async () => fake.provider);
  const matter = {
    own,
    running: () => (own.mock.calls.length > 0 ? fake.provider : undefined),
    about: async () => ({ hasBluetooth: true }),
  };
  const kept: {
    now?: { name: string; password: string } | undefined;
    failed?: ThingCheck;
    asks?: boolean;
    wordedBy?: ThingsList["wordedBy"];
    /** The rooms of the home's Tavi devices. */
    standIn?: readonly (string | null)[];
    power?: ThingsPower;
    saved?: number;
    systems?: ThingsSystems["found"];
    /** Nothing of the home can be written down. */
    isShut?: boolean;
  } = {};
  const moved: HomeHistoryMove[] = [];
  const clock = { nowMs: 1_000_000 };
  const now = (): number => clock.nowMs;
  const { secrets, stored } = keptInMemory();
  const warned: string[] = [];
  const warn = (message: string, fields?: Readonly<Record<string, unknown>>): void =>
    void warned.push(`${message} ${JSON.stringify(fields)}`);
  const signIns = new HomeAssistantSignIns(now, warn);
  const systems = createHomeSystems({
    ...{ things, signIns, secrets, now, fetch: globalThis.fetch },
    key: createHomeAssistantKey({ secrets, now, fetch: globalThis.fetch }),
    warn,
  });
  stops.push(async () => await systems.renew(undefined, false));
  /** `as`: a member who asks; an admin does otherwise. */
  const ask = async (payload: ThingsPayload, as?: string) =>
    await thingsCommand(
      {
        ...{ things, adding, matter, by: as ?? "operator", changed: { bySentence: 2, byModel: 1 } },
        checks: async () => kept.failed,
        systems: { ...systems, find: async () => ({ found: kept.systems ?? [] }) },
        words: async () => coreEnglish,
        wifi: {
          get: async () => kept.now,
          keep: async (wifi) => void (kept.now = wifi),
          forget: async () => void (kept.now = undefined),
        },
        unproven: async (password) =>
          kept.asks === true && password === undefined
            ? { ok: false, error: { code: IPC_PASSWORD_NEEDED, message: "the password, please" } }
            : undefined,
        home: async () => home.now,
        asker: { isAdmin: as === undefined, id: as ?? "operator", isHere: (one) => PEOPLE.some(({ id }) => id === one) },
        takers: async () => ({ accountsOn: true, people: PEOPLE }),
        changeHome: async (change, moves) => {
          if (kept.isShut === true) throw new Error("the disk is full");
          const next = change(home.now);
          if (next !== undefined) moved.push(...(moves?.(home.now, next) ?? []));
          if (next !== undefined) home.now = next;
          await systems.renew(home.now, true);
        },
        power: async () => kept.power ?? { places: [], rooms: [], things: [] },
        savePower: async () => void (kept.saved = moved.length),
        wordedBy: async () => kept.wordedBy,
        standIn: () => kept.standIn ?? [],
      },
      payload,
    );
  const result = async <Result>(payload: ThingsPayload, as?: string): Promise<Result> => {
    const answer = await ask(payload, as);
    if (!answer.ok) throw new Error(JSON.stringify(answer.error));
    return answer.result as Result;
  };
  return { things, fake, home, own, ask, result, kept, adding, moved, signIns, stored, clock, warned };
}
