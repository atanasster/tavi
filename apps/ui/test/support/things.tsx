import type {
  ThingCheck,
  ThingKind,
  ThingNow,
  ThingsAdding,
  ThingsChecks,
  ThingsList,
  ThingsPayload,
  ThingsPower,
  ThingsRemoved,
  ThingsSet,
} from "@tavi/contracts";
import { IPC_PASSWORD_NEEDED } from "@tavi/contracts";

import type { SettingsClient } from "../../src/lib/ipc.js";

/** The owner of a home with lights and plugs, for the pages that show and add them. */

export const thing = (id: string, over: Partial<ThingNow> = {}): ThingNow => ({
  id,
  kind: "light" satisfies ThingKind,
  state: "there",
  has: [
    { part: "1", trait: "onOff", value: false },
    { part: "1", trait: "level", value: 60 },
  ],
  ...over,
});

export const CODE = "34970112332";

export function thingsOwner({
  things = [],
  rooms = ["Kitchen", "Hall"],
  checks = { hasBluetooth: true },
  comes = [],
  adds = [],
  found = [],
  ends = "done",
  needsPassword = false,
  isTold = true,
  others = [],
  isFull = false,
  power = { places: [], rooms: [], things: [] },
  wordedBy,
}: {
  things?: ThingNow[];
  rooms?: string[];
  /** What is wrong with this computer, a check each time it is asked; the last stands. */
  checks?: ThingsChecks | readonly ThingsChecks[];
  /** What an added code brings. */
  comes?: ThingNow[];
  /** How adding goes, a look each; done once they are over. */
  adds?: readonly Pick<ThingsAdding, "stage" | "how" | "why">[];
  found?: readonly { key: string; title?: string; by: "network" }[];
  /** What becomes of what is switched. */
  ends?: ThingsSet["ends"][number]["how"];
  needsPassword?: boolean;
  isTold?: boolean;
  /** These came with every other, and go with it. */
  others?: readonly string[];
  /** No more can be placed in the home. */
  isFull?: boolean;
  power?: ThingsPower;
  wordedBy?: ThingsList["wordedBy"];
} = {}) {
  const state = {
    things,
    asked: [] as ThingsPayload[],
    adding: undefined as ThingsAdding | undefined,
    ends,
    wifi: undefined as string | undefined,
  };
  const looks = [...adds];
  const seen = [...[checks].flat()] as ThingsChecks[];
  const list = (): ThingsList => ({
    rooms: rooms.map((name) => ({ name })),
    things: state.things,
    down: [],
    changed: { bySentence: 0, byModel: 0 },
    ...(wordedBy === undefined ? {} : { wordedBy }),
  });
  const refused = (code: string, message: string) => ({ ok: false, error: { code, message } });
  const answer = (payload: ThingsPayload): unknown => {
    switch (payload.action) {
      case "list":
        return { ok: true, result: list() };
      case "checks":
        return { ok: true, result: (seen.length > 1 ? seen.shift() : seen[0]) ?? { hasBluetooth: true } };
      case "find":
        return { ok: true, result: { found } };
      case "add":
        state.adding = { job: "add_1", stage: "finding", how: "going" };
        return { ok: true, result: state.adding };
      case "stop":
        looks.splice(0, looks.length, { stage: "finding", how: "failed", why: "stopped" });
        return { ok: true, result: state.adding };
      case "adding": {
        if (state.adding === undefined) return refused("NOT_FOUND", "Nothing is being added");
        // Who asks for the last one only looks.
        if (payload.job !== undefined && state.adding.how === "going") {
          const next = looks.shift() ?? { stage: "finishing" as const, how: "done" as const };
          state.adding = { job: "add_1", ...next, ...(next.how === "done" ? { things: comes.map(({ id }) => id) } : {}) };
          if (next.how === "done") state.things = [...state.things, ...comes];
        }
        return { ok: true, result: state.adding };
      }
      case "change": {
        const { id, name, room, holds, remember, whole, together } = payload;
        const its = state.things.find((one) => one.id === id);
        if (its === undefined) return refused("NOT_FOUND", "There is no such thing");
        if (isFull) return refused("CONFLICT", "The home has as many as it can hold");
        const called = name ?? its.name;
        const stands = room === undefined ? its.room : (room ?? undefined);
        const isTwice = state.things.some((one) => one.id !== id && one.name === called && one.room === stands && one.isNew !== true);
        if (name !== undefined && isTwice && together !== true) return refused("DUPLICATE", "That name is there already");
        const { isNew: _isNew, foreign: _foreign, ...rest } = its;
        const next = { ...rest, ...(called === undefined ? {} : { name: called }), ...(holds == null ? {} : { holds }) };
        if (remember === null) delete next.remember;
        else if (remember !== undefined) next.remember = remember;
        if (whole === null) delete next.whole;
        else if (whole !== undefined) next.whole = whole;
        delete next.room;
        // A sensor that has its place is with the sensors.
        if (its.kind === "sensor") state.things = state.things.filter((one) => one.id !== id);
        state.things = state.things.map((one) => (one.id === id ? { ...next, ...(stands === undefined ? {} : { room: stands }) } : one));
        return { ok: true, result: list() };
      }
      case "set": {
        const aimed = state.things.filter(
          (one) =>
            (payload.id === undefined || one.id === payload.id) &&
            (payload.thing === undefined || one.name === payload.thing) &&
            (payload.room === undefined || one.room === payload.room) &&
            (payload.kind === undefined || one.kind === payload.kind),
        );
        if (state.ends === "done")
          state.things = state.things.map((one) =>
            aimed.includes(one)
              ? { ...one, has: one.has.map((has) => (has.trait === payload.trait ? { ...has, value: payload.value as boolean } : has)) }
              : one,
          );
        const result: ThingsSet = { ends: aimed.map(({ id, name = "" }) => ({ id, name, how: state.ends })), leftOut: [], unknown: [] };
        return { ok: true, result };
      }
      case "power":
        return { ok: true, result: power };
      case "blink":
        return { ok: true, result: { blinks: true } };
      case "remove": {
        if (!state.things.some(({ id }) => id === payload.id)) return refused("NOT_FOUND", "There is no such thing");
        if (others.length > 0 && payload.withOthers !== true) return refused("CONFLICT", `It came with ${others.join(", ")}`);
        const result: ThingsRemoved = { isTold, names: [] };
        state.things = state.things.filter(({ id }) => id !== payload.id && !others.includes(id));
        return { ok: true, result };
      }
      case "replace": {
        const old = state.things.find(({ id }) => id === payload.id);
        state.things = state.things.flatMap((one) =>
          one.id === payload.id ? [] : one.id === payload.by ? [{ ...one, ...(old?.name === undefined ? {} : { name: old.name }) }] : [one],
        );
        return { ok: true, result: { isTold, names: [] } satisfies ThingsRemoved };
      }
      default:
        return { ok: true, result: list() };
    }
  };
  const client: SettingsClient = {
    request: (command, given) => {
      if (command !== "things") return new Promise<never>(() => undefined);
      const payload = given as ThingsPayload;
      if (!["list", "adding", "power"].includes(payload.action)) state.asked.push(payload);
      if (needsPassword && ["add", "remove", "replace"].includes(payload.action) && !("password" in payload))
        return Promise.resolve(refused(IPC_PASSWORD_NEEDED, "Your password again") as never);
      return Promise.resolve(answer(payload) as never);
    },
  };
  return { client, state };
}

export const failing = (failed: ThingCheck): ThingsChecks => ({ failed, hasBluetooth: false });
