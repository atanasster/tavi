import assert from "node:assert/strict";

import {
  HomeThingIdSchema,
  type HomeSensorFact,
  isSameValue,
  THING_VALUES,
  type SetTrait,
  type ThingDescription,
  type ThingHears,
  type ThingProvider,
  type ThingSent,
  type ThingTrait,
  type ThingValue,
} from "@tavi/contracts";

import { delay, waitFor } from "./wait.js";

/** A way in with nothing behind it: things that do what they are told, unless a test has them not to. */
export interface FakeThings {
  readonly provider: ThingProvider;
  /** What was sent, each call once however many it was for. */
  readonly sent: readonly { readonly to: readonly string[]; readonly trait: SetTrait; readonly value: ThingValue }[];
  /** These take what they are told and never say so. */
  readonly silent: Set<string>;
  /** Somebody used the thing itself, or its meter says another figure. */
  says<Trait extends ThingTrait>(id: string, part: string, trait: Trait, value: ThingValue<Trait>): void;
  senses(id: string, part: string, fact: HomeSensorFact, sinceMs?: number): void;
  /** It cannot say of this part how it is. */
  unsure(id: string, part: string): void;
  pressed(id: string, part: string, isDoorbell?: true): void;
  away(id: string): void;
  gone(id: string): void;
  down(why: string): void;
  back(): void;
  /** Its maker's update: it can do something else now. */
  describes(thing: ThingDescription): void;
  readonly blinked: readonly string[];
  readonly removed: readonly string[];
}

type Values = ReadonlyMap<string, Map<ThingTrait, ThingValue>>;
const START: Partial<Record<ThingTrait, ThingValue>> = {
  ...{ onOff: true, level: 254, colorTemp: 370, color: { hue: 0, saturation: 0 } },
  ...{ power: 8_000, energy: 1_500_000, voltage: 230_000, current: 35 },
};
const LIGHTING: ReadonlySet<SetTrait> = new Set(["level", "colorTemp", "color"]);

/** `waiting`: what is not added yet, by its code, or by the passcode of one that a phone hands over. */
export function fakeThings(
  id: string,
  things: readonly ThingDescription[],
  waiting: Readonly<Record<string, ThingDescription>> = {},
): FakeThings {
  const all = new Map(things.map((thing) => [thing.id, thing]));
  const values: Values = new Map(
    [...things, ...Object.values(waiting)].flatMap((thing) =>
      [...new Set(thing.has.map(({ part }) => part))].map((part) => [
        `${thing.id} ${part}`,
        new Map(thing.has.flatMap((one) => (one.part === part ? [[one.trait, START[one.trait] ?? 0] as const] : []))),
      ]),
    ),
  );
  let hears: ThingHears | undefined;
  const sent: { to: string[]; trait: SetTrait; value: ThingValue }[] = [];
  const silent = new Set<string>();
  const blinked: string[] = [];
  const removed: string[] = [];
  const says: FakeThings["says"] = (thing, part, trait, value) => {
    values.get(`${thing} ${part}`)?.set(trait, value);
    hears?.value({ id: thing, part, trait }, value);
  };
  const tells = (thing: ThingDescription): void => {
    hears?.thing(thing);
    if (thing.there)
      for (const { part, trait } of thing.has) says(thing.id, part, trait, values.get(`${thing.id} ${part}`)?.get(trait) ?? 0);
  };
  const provider: ThingProvider = {
    id,
    find: async () =>
      Object.values(waiting).flatMap((thing) =>
        all.has(thing.id) ? [] : [{ key: thing.id, by: "network" as const, ...(thing.title === undefined ? {} : { title: thing.title }) }],
      ),
    add: async (secret, saysStage, signal) => {
      const thing = waiting["code" in secret ? secret.code : String(secret.handed.passcode)];
      if (thing === undefined) return { ok: false, stage: "finding", why: "notFound" };
      for (const stage of ["securing", "joining", "finishing"] as const) {
        await delay(5);
        if (signal.aborted) return { ok: false, stage, why: "stopped" };
        saysStage(stage);
      }
      all.set(thing.id, thing);
      tells(thing);
      return { ok: true, things: [thing], ...("code" in secret && secret.wifi !== undefined ? { byWifi: true } : {}) };
    },
    start: async (its, signal) => {
      hears = its;
      its.back();
      for (const thing of all.values()) tells(thing);
      await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
      hears = undefined;
    },
    set: async (to, trait, value) => {
      sent.push({ to: to.map((one) => one.id), trait, value });
      return to.map(({ id: thing, part }): ThingSent => {
        const its = values.get(`${thing} ${part}`);
        if (its === undefined || !all.has(thing)) return { id: thing, part, refused: "gone" };
        if (!its.has(trait)) return { id: thing, part, refused: "cannot" };
        if (silent.has(thing)) return { id: thing, part };
        setTimeout(() => {
          if (LIGHTING.has(trait) && its.get("onOff") === false) says(thing, part, "onOff", true);
          says(thing, part, trait, value);
          if (trait === "colorTemp" && its.has("color")) says(thing, part, "color", { hue: 0, saturation: 0 });
        }, 5);
        return { id: thing, part };
      });
    },
    blink: async (thing) => {
      blinked.push(thing);
      return all.has(thing);
    },
    remove: async (thing) => {
      removed.push(thing);
      hears?.gone(thing);
      return all.delete(thing);
    },
  };
  return {
    ...{ provider, sent, silent, says, blinked, removed },
    senses: (thing, part, fact, sinceMs) => hears?.senses({ id: thing, part }, fact, 0, sinceMs),
    unsure: (thing, part) => hears?.unsure({ id: thing, part }),
    pressed: (thing, part, isDoorbell) => hears?.pressed({ id: thing, part, ...(isDoorbell === undefined ? {} : { isDoorbell }) }),
    away: (thing) => hears?.away(thing),
    gone: (thing) => {
      all.delete(thing);
      hears?.gone(thing);
    },
    down: (why) => hears?.down(why),
    back: () => hears?.back(),
    describes: (thing) => {
      all.set(thing.id, thing);
      tells(thing);
    },
  };
}

/** A lamp that is dimmed and coloured. */
export const fakeLamp = (id: string, title = "Bulb A19"): ThingDescription => ({
  ...{ id, kind: "light", title, maker: "Lumen", there: true },
  has: [
    { part: "1", trait: "onOff" },
    { part: "1", trait: "level" },
    { part: "1", trait: "colorTemp", mireds: [153, 454] },
    { part: "1", trait: "color" },
  ],
});
/** One that is only on or off, and a plug with a meter. */
export const fakeSwitch = (id: string): ThingDescription => ({ id, kind: "light", there: true, has: [{ part: "1", trait: "onOff" }] });
export const fakePlug = (id: string, title = "Smart Plug"): ThingDescription => ({
  ...{ id, kind: "plug", title, there: true },
  has: [
    { part: "1", trait: "onOff" },
    { part: "2", trait: "power" },
    { part: "2", trait: "energy" },
  ],
});

/** What a way in is tried with: two things at least, and two lamps that are dimmed where it switches. */
export interface ThingProviderTried {
  readonly provider: ThingProvider;
  /** Has one of its things lose its power, where that can be done here. */
  readonly unplugs?: (id: string) => Promise<void> | void;
  readonly stops?: () => Promise<void> | void;
  /** How long it may take to say something, in ms. */
  readonly withinMs?: number;
}

/** What it said, in its order. */
function listening(provider: ThingProvider) {
  const said = {
    things: new Map<string, ThingDescription>(),
    values: new Map<string, ThingValue>(),
    away: new Set<string>(),
    isUp: false,
    after: 0,
  };
  const controller = new AbortController();
  const isLate = (): void => {
    if (controller.signal.aborted) said.after += 1;
  };
  const ran = provider.start(
    {
      thing: (thing) => (isLate(), void said.things.set(thing.id, thing)),
      value: ({ id, part, trait }, value) => {
        isLate();
        said.away.delete(id);
        said.values.set(`${id} ${part} ${trait}`, value);
      },
      senses: () => isLate(),
      unsure: () => isLate(),
      pressed: () => isLate(),
      away: (id) => (isLate(), void said.away.add(id)),
      gone: (id) => (isLate(), void said.things.delete(id)),
      down: () => (isLate(), void (said.isUp = false)),
      back: () => (isLate(), void (said.isUp = true)),
    },
    controller.signal,
  );
  const valueOf = <Trait extends ThingTrait>(id: string, part: string, trait: Trait) =>
    said.values.get(`${id} ${part} ${trait}`) as ThingValue<Trait> | undefined;
  /** Whether it has said of each of its things that is there how it is; one that only senses has nothing to say so of. */
  const isTold = (): boolean =>
    said.isUp &&
    said.things.size > 1 &&
    [...said.things.values()].every(
      ({ id, has, there }) => !there || has.every(({ part, trait }) => said.values.has(`${id} ${part} ${trait}`)),
    );
  return { said, valueOf, isTold, ends: async () => (controller.abort(), await ran) };
}

/** What every way for things to come in keeps, whatever it speaks: each is a test of its own, run on one made for it. */
export const THING_PROVIDER_KEEPS: readonly {
  readonly name: string;
  /** It is about switching: not of a way in that only reads. */
  readonly isSwitching?: true;
  readonly holds: (tried: ThingProviderTried) => Promise<void>;
}[] = [
  {
    name: "says of each of its things what it is and how it is, under ids that begin with its own",
    holds: async ({ provider, withinMs = 2_000 }) => {
      const { said, isTold, ends } = listening(provider);
      await waitFor(isTold, withinMs);
      for (const { id, has, reads } of said.things.values()) {
        assert.ok(id.startsWith(`${provider.id}/`), id);
        assert.ok(HomeThingIdSchema.safeParse(id).success, id);
        assert.ok(has.length + (reads ?? []).length > 0, id);
        for (const { part, trait } of has) {
          const value = said.values.get(`${id} ${part} ${trait}`);
          if (value !== undefined) assert.ok(THING_VALUES[trait].safeParse(value).success, `${id} ${trait}: ${JSON.stringify(value)}`);
        }
      }
      await ends();
    },
  },
  {
    name: "tells several at once, and each says by itself that it did it",
    isSwitching: true,
    holds: async ({ provider, withinMs = 2_000 }) => {
      const { said, valueOf, ends } = listening(provider);
      const lamps = () => [...said.things.values()].filter(({ has }) => has.some(({ trait }) => trait === "level"));
      await waitFor(() => lamps().length > 1 && said.values.size > 1, withinMs);
      const to = lamps().map(({ id, has }) => ({ id, part: has.find(({ trait }) => trait === "level")?.part ?? "" }));
      for (const [trait, value] of [
        ["onOff", false],
        // One that is off is lit by it.
        ["level", 100],
        ["level", 200],
      ] as const) {
        const sent = await provider.set<SetTrait>(to, trait, value);
        assert.deepEqual(
          sent.map(({ id, refused }) => ({ id, refused })),
          to.map(({ id }) => ({ id, refused: undefined })),
        );
        await waitFor(
          () =>
            to.every(({ id, part }) => {
              const now = valueOf(id, part, trait);
              return (
                now !== undefined &&
                isSameValue<ThingTrait>(trait, now, value) &&
                (trait === "onOff" || valueOf(id, part, "onOff") === true)
              );
            }),
          withinMs,
        );
      }
      await ends();
    },
  },
  {
    name: "refuses one that it does not have, and what one cannot do, without failing for the rest",
    isSwitching: true,
    holds: async ({ provider, withinMs = 2_000 }) => {
      const { said, valueOf, ends } = listening(provider);
      await waitFor(() => said.things.size > 1 && said.values.size > 1, withinMs);
      const [lamp] = [...said.things.values()].filter(({ has }) => has.some(({ trait }) => trait === "level"));
      assert.ok(lamp !== undefined);
      const part = lamp.has.find(({ trait }) => trait === "onOff")?.part ?? "";
      const isOn = valueOf(lamp.id, part, "onOff") === true;
      const sent = await provider.set(
        [
          { id: `${provider.id}/nobody`, part: "1" },
          { id: lamp.id, part },
        ],
        "onOff",
        !isOn,
      );
      assert.notEqual(sent.find(({ id }) => id !== lamp.id)?.refused, undefined);
      assert.equal(sent.find(({ id }) => id === lamp.id)?.refused, undefined);
      await waitFor(() => valueOf(lamp.id, part, "onOff") === !isOn, withinMs);
      await ends();
    },
  },
  {
    name: "says when one does not answer any more",
    holds: async ({ provider, unplugs, withinMs = 2_000 }) => {
      if (unplugs === undefined) return;
      const { said, isTold, ends } = listening(provider);
      await waitFor(isTold, withinMs);
      const [first = ""] = said.things.keys();
      await unplugs(first);
      await waitFor(() => said.away.has(first), withinMs);
      await ends();
    },
  },
  {
    name: "says nothing more once it is let go, and ends",
    holds: async ({ provider, withinMs = 2_000 }) => {
      const { said, isTold, ends } = listening(provider);
      await waitFor(isTold, withinMs);
      const lamp = [...said.things.values()].find(({ has }) => has.some(({ trait }) => trait === "onOff"));
      const part = lamp?.has.find(({ trait }) => trait === "onOff")?.part ?? "";
      await ends();
      if (lamp !== undefined) await provider.set([{ id: lamp.id, part }], "onOff", false).catch(() => undefined);
      await delay(50);
      assert.equal(said.after, 0);
    },
  },
];
