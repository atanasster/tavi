import type {
  CapabilityRef,
  CataloguePayload,
  ControlNow,
  LookedEntry,
  ThingCheck,
  ThingKind,
  ThingNow,
  ThingsAdding,
  ThingsChecks,
  ThingsConnecting,
  ThingsList,
  ThingsPayload,
  ThingsPower,
  ThingsRemoved,
  ThingsSet,
  ThingsSystems,
} from "@tavi/contracts";
import { capabilityAt, caredCannot, catalogueOf, heldView, IPC_PASSWORD_NEEDED, requestOf, viewsOf } from "@tavi/contracts";
import { definedOnly } from "@tavi/contracts/util";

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
  unchecked,
  comes = [],
  adds = [],
  near,
  found = [],
  ends = "done",
  needsPassword = false,
  isTold = true,
  blinks = true,
  others = [],
  isFull = false,
  power = { places: [], rooms: [], things: [] },
  wordedBy,
  systems = [],
  homeAssistant,
  connects = [{ how: "waiting" }, { how: "done" }],
  isMember = false,
  noControls,
  controlsAfter,
}: {
  /** Whoever looks is no admin: what takes care is not theirs to switch. */
  isMember?: boolean;
  things?: ThingNow[];
  rooms?: string[];
  /** What is wrong with this computer, a check each time it is asked; the last stands. */
  checks?: ThingsChecks | readonly ThingsChecks[];
  /** Why this computer cannot even be looked at. */
  unchecked?: string;
  /** What an added code brings. */
  comes?: ThingNow[];
  /** How adding goes, a look each; done once they are over. */
  adds?: readonly Pick<ThingsAdding, "stage" | "how" | "why" | "missing">[];
  /** The room of the home's Tavi devices. */
  near?: string;
  found?: readonly { key: string; title?: string; by: "network" }[];
  /** What becomes of what is switched. */
  ends?: ThingsSet["ends"][number]["how"];
  needsPassword?: boolean;
  isTold?: boolean;
  /** Whether one that is asked to shows which it is. */
  blinks?: boolean;
  /** These came with every other, and go with it. */
  others?: readonly string[];
  /** No more can be placed in the home. */
  isFull?: boolean;
  power?: ThingsPower;
  wordedBy?: ThingsList["wordedBy"];
  systems?: ThingsSystems["found"];
  homeAssistant?: ThingsList["homeAssistant"];
  /** How signing in goes, a look each; the last stands. Once it is done, what `comes` is there. */
  connects?: readonly Omit<ThingsConnecting, "page">[];
  /** Why the owner does not say what each has to switch. */
  noControls?: string;
  /** Each question about the controls is answered once this is over, as one is that a thing itself has to answer. */
  controlsAfter?: () => Promise<void>;
} = {}) {
  const state = {
    things,
    asked: [] as ThingsPayload[],
    adding: undefined as ThingsAdding | undefined,
    ends,
    wifi: undefined as string | undefined,
    homeAssistant,
    connecting: undefined as string | undefined,
    also: new Map<string, readonly string[]>(),
  };
  const looks = [...adds];
  const signs = [...connects];
  const seen = [...[checks].flat()] as ThingsChecks[];
  const list = (): ThingsList => ({
    rooms: rooms.map((name) => ({ name, ...(state.also.has(name) ? { also: [...(state.also.get(name) ?? [])] } : {}) })),
    things: state.things,
    down: [],
    changed: { bySentence: 0, byModel: 0 },
    ...(wordedBy === undefined ? {} : { wordedBy }),
    ...(near === undefined ? {} : { near }),
    ...(state.homeAssistant === undefined ? {} : { homeAssistant: state.homeAssistant }),
  });
  const refused = (code: string, message: string) => ({ ok: false, error: { code, message } });
  const answer = (payload: ThingsPayload): unknown => {
    switch (payload.action) {
      case "list":
        return { ok: true, result: list() };
      case "checks":
        if (unchecked !== undefined) return refused("UNAVAILABLE", unchecked);
        return { ok: true, result: (seen.length > 1 ? seen.shift() : seen[0]) ?? { hasBluetooth: true } };
      case "room-names":
        state.also.set(payload.room, payload.also);
        return { ok: true, result: list() };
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
      case "change-all": {
        for (const one of payload.things) {
          const said = answer({ action: "change", together: true, ...one }) as { readonly ok: boolean };
          if (!said.ok) return said;
        }
        return { ok: true, result: list() };
      }
      case "systems":
        return { ok: true, result: { found: systems } };
      case "connect":
        if (!payload.url.startsWith("http")) return refused("INVALID_INPUT", "That is not the address of a Home Assistant");
        state.connecting = payload.url;
        return { ok: true, result: { how: "waiting", page: `${payload.url}/auth/authorize` } };
      case "connecting": {
        if (state.connecting === undefined) return { ok: true, result: { how: "none" } };
        const now = (signs.length > 1 ? signs.shift() : signs[0]) ?? { how: "done" };
        if (now.how === "waiting") return { ok: true, result: { ...now, page: `${state.connecting}/auth/authorize` } };
        if (now.how === "done" && state.homeAssistant?.how !== "there") {
          state.homeAssistant = { url: state.connecting, how: "there" };
          state.things = [...state.things, ...comes];
        }
        return { ok: true, result: now };
      }
      case "disconnect":
        state.homeAssistant = undefined;
        state.things = state.things.filter(({ id }) => !id.startsWith("ha:"));
        return { ok: true, result: list() };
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
        const isSet = (has: ThingNow["has"][number]): boolean =>
          has.trait === payload.trait && (payload.part === undefined || has.part === payload.part);
        if (state.ends === "done")
          state.things = state.things.map((one) =>
            aimed.includes(one)
              ? { ...one, has: one.has.map((has) => (isSet(has) ? { ...has, value: payload.value as boolean } : has)) }
              : one,
          );
        const result: ThingsSet = { ends: aimed.map(({ id, name = "" }) => ({ id, name, how: state.ends })), leftOut: [], unknown: [] };
        return { ok: true, result };
      }
      case "power":
        return { ok: true, result: power };
      case "blink":
        return { ok: true, result: { blinks } };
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
  /** All that the home has, as the owner makes it of its things, with what whoever looks may not set. */
  const looked = (): readonly LookedEntry[] => {
    const placed = state.things.filter(({ isNew }) => isNew !== true);
    const home = {
      rooms: rooms.map((name, at) => ({ id: `r${String(at + 1)}`, name })),
      things: placed.map(({ id, kind, name, foreign, room, holds, remember, has }) => ({
        ...{ id, kind, has: has.map(({ part, trait }) => ({ part, is: trait })) },
        ...definedOnly({ name, foreign, room, holds, remember }),
      })),
    };
    const entries = catalogueOf({ home, devices: [] });
    return entries.map((entry) => ({
      ...entry,
      views: viewsOf(entry).map((view) => {
        const capability = capabilityAt([entry], view.ref);
        return heldView(view, isMember && capability !== undefined ? caredCannot(capability) : undefined);
      }),
    }));
  };
  /** How one capability is now: a thing's as it says, and of several that are one, as the first that answers says. */
  const nowOf = (entries: readonly LookedEntry[], { entry: id, name, part }: CapabilityRef): ControlNow => {
    const entry = entries.find((one) => one.id === id);
    const its = state.things.filter((one) => (entry?.members ?? [id]).includes(one.id));
    const said = its
      .filter(({ state: how }) => how === "there")
      .flatMap(({ has }) => has.filter((one) => one.trait === name && (part === undefined || one.part === part)))
      .flatMap(({ value }) => (value === undefined ? [] : [value]));
    const [first] = its;
    if (entry === undefined || first === undefined) return { untold: "gone" };
    const value = name === "onOff" && entry.is === "group" ? said.includes(true) : said[0];
    return { ...definedOnly({ value }), ...(entry.is === "group" ? {} : { state: first.state }) };
  };
  const catalogue = (payload: CataloguePayload): unknown => {
    if (noControls !== undefined) return refused("UNAVAILABLE", noControls);
    const entries = looked();
    if (payload.action === "look") return { ok: true, result: { entries } };
    if (payload.action === "read") return { ok: true, result: { now: payload.refs.map((ref) => nowOf(entries, ref)) } };
    // What sets it is the very request that the owner makes of it.
    const asked = requestOf(entries, payload.ref, payload.value);
    if (asked?.command !== "things") return refused("NOT_FOUND", "There is no such thing");
    // The made-up ids of these tests are none that a home would take: it is the owner that checks a request.
    const set = asked.payload as ThingsPayload;
    state.asked.push(set);
    const done = answer(set) as { readonly ok: boolean; readonly result?: ThingsSet };
    return done.ok ? { ok: true, result: { now: nowOf(looked(), payload.ref), things: done.result } } : done;
  };
  const client: SettingsClient = {
    request: (command, given) => {
      if (command === "catalogue")
        return (controlsAfter?.() ?? Promise.resolve()).then(() => catalogue(given as CataloguePayload) as never);
      if (command !== "things") return new Promise<never>(() => undefined);
      const payload = given as ThingsPayload;
      if (!["list", "adding", "power", "systems", "connecting"].includes(payload.action)) state.asked.push(payload);
      if (needsPassword && ["add", "remove", "replace", "connect", "disconnect"].includes(payload.action) && !("password" in payload))
        return Promise.resolve(refused(IPC_PASSWORD_NEEDED, "Your password again") as never);
      return Promise.resolve(answer(payload) as never);
    },
  };
  return { client, state };
}

export const failing = (failed: ThingCheck): ThingsChecks => ({ failed, hasBluetooth: false });
