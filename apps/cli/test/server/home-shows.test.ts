import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  ATTENDED_TASK_POLICY,
  DEVICES_READ_TOOL_ID,
  DEVICES_SET_TOOL_ID,
  TOOL_SHOWS_KEY,
  type Catalogue,
  type CatalogueRead,
  type ClientEvent,
  type Home,
  type ModelOutcome,
  type ModelPort,
  type ModelRequest,
  type Shown,
  type SubscribeResult,
  type ThingDescription,
  type ThingsList,
  type ThingTrait,
  TranscriptPageSchema,
  type TranscriptPage,
} from "@tavi/contracts";
import { fakePlug, fakeThings, waitFor } from "@tavi/test-support";
import { describe, expect, it } from "vitest";

import { HOME_TOOL_ID } from "../../src/features/device/home-tool.js";
import { THINGS_POWER_TOOL_ID, THINGS_SET_TOOL_ID, THINGS_TOOL_ID } from "../../src/features/things/ids.js";
import { addShed, homeDirectory, ID, running } from "../support/catalogue-home.js";
import { householdOf, SAM, withSam } from "../support/household.js";

/**
 * What a home tool says its result was about, on a real owner: the capabilities that a page shows beside the answer. Of the
 * commands that a home is spoken to with, they are just the things that each command names, worked out here from the home's
 * own file; and nothing that a model is sent holds them.
 */

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");
const readJson = <Value>(name: string): Value => JSON.parse(readFileSync(join(root, "evals", "device-commands", name), "utf8")) as Value;

interface Call {
  readonly tool: string;
  readonly input: Record<string, unknown>;
}

/** A model that makes the call it is handed, once in each turn, and then says that it did. */
function calls(requests: ModelRequest[], next: () => Call): ModelPort {
  return {
    stream: async (request): Promise<ModelOutcome> => {
      requests.push(request);
      const { attemptId, messages } = request;
      const asked = messages.findLastIndex(({ role, text }) => role === "user" && !text.startsWith("Runtime facts"));
      const base = { status: "completed", attemptId, usage: {} } as const;
      if (messages.slice(asked + 1).some(({ role }) => role === "tool"))
        return { ...base, text: "Told them.", toolCalls: [], finishReason: "stop" };
      const { tool, input } = next();
      return { ...base, text: "", toolCalls: [{ id: "call-a", name: tool, input }], finishReason: "tool-calls" };
    },
  };
}

interface Done {
  readonly taskId: string;
  readonly shows: readonly Shown[];
  readonly failed?: string;
}

type Asked = { readonly ok: boolean; readonly result?: unknown; readonly error?: unknown };
const answered = async (asked: Promise<Asked>): Promise<unknown> => {
  const answer = await asked;
  if (!answer.ok) throw new Error(JSON.stringify(answer.error));
  return answer.result;
};

/** A real owner with `things` behind a way in that has no radio, and a chat whose model makes the call that `now.call` is. */
async function ownerWith(things: readonly ThingDescription[]) {
  const fake = fakeThings("fake:home", things);
  const requests: ModelRequest[] = [];
  const now: { call: Call } = { call: { tool: THINGS_TOOL_ID, input: {} } };
  const mine = await householdOf(homeDirectory(), running, {
    prepare: withSam,
    runtime: { defaultConnectionId: "fixture-conn", scheduleSweepEnabled: false, thingProviders: [fake.provider] },
    overrides: { modelOverride: calls(requests, () => now.call) },
  });
  const admin = await mine.signIn("Laptop");
  const { terminal } = mine;
  const { runtime } = mine.owner.handle;
  const { repositories } = runtime.store.asPort();
  const events: { readonly subscriptionId: string; readonly event: ClientEvent }[] = [];
  terminal.connection.onEvent((pushed) => void events.push(pushed));
  const asks = async (command: string, payload: object): Promise<unknown> => await answered(terminal.ask(command as never, payload));
  await waitFor(async () => ((await asks("things", { action: "list" })) as ThingsList).things.length === things.length);
  let count = 0;
  /** Waits for the turn to end: the model made its call and was asked again with what came of it. A person who is asked first says yes. */
  const ends = async (taskId: string, before: number): Promise<void> => {
    const isOver = async (): Promise<boolean> =>
      requests.length >= before + 2 && (await repositories.tasks.get(taskId))?.status === "completed";
    const waits = async (): Promise<boolean> => (await repositories.tasks.get(taskId))?.status === "waiting";
    await waitFor(async () => (await isOver()) || (await waits()), 20_000);
    if (await isOver()) return;
    const waiting = (await repositories.approvals.listForTask(taskId)).findLast(({ state }) => state === "pending");
    const verdict = { workspaceId: "default", taskId, expectedSteps: waiting?.steps ?? 0, verdict: "approve", scope: "once" };
    await answered(mine.bridge.ask("approve", verdict, admin.caller));
    await waitFor(isOver, 20_000);
  };
  /** What the call's result showed, in its order: read from the chat's own events, as a page hears them. A call that failed says why. */
  const shownBy = async (taskId: string): Promise<Done> => {
    const { subscriptionId, replayed } = (await asks("subscribe", { taskId, from: "beginning" })) as SubscribeResult;
    const its = (): readonly ClientEvent[] => events.flatMap((one) => (one.subscriptionId === subscriptionId ? [one.event] : []));
    await waitFor(() => its().length >= replayed);
    const told = its().findLast((event) => event.kind === "tool.completed" || event.kind === "tool.failed");
    await asks("unsubscribe", { subscriptionId });
    if (told?.kind === "tool.failed") return { taskId, shows: [], failed: told.message };
    return { taskId, shows: told?.kind === "tool.completed" ? (told.shows ?? []) : [] };
  };
  /** Has the model make `call` in a new chat of `principalId`'s, or as the next turn of the chat `inChat`. */
  const does = async (call: Call, inChat?: string, principalId = "operator"): Promise<Done> => {
    now.call = call;
    const before = requests.length;
    const admitted = await runtime.workflow?.admit({
      context: { workspaceId: "default", principalId, runId: inChat ?? "pending-admission", caller: "test" },
      operationKey: `shows-${String((count += 1))}`,
      kind: inChat === undefined ? "start" : "reply",
      prompt: `Please see to number ${String(count)}.`,
      origin: "web",
      executionPolicy: ATTENDED_TASK_POLICY,
      ...(inChat === undefined ? {} : { taskId: inChat }),
    });
    const taskId = admitted?.taskId ?? "";
    await ends(taskId, before);
    return await shownBy(taskId);
  };
  const look = async (): Promise<Catalogue["entries"]> => ((await asks("catalogue", { action: "look" })) as Catalogue).entries;
  /** Whether a page of the main admin's that reads these is told each. */
  const areRead = async (shows: readonly Shown[]): Promise<boolean> => {
    if (shows.length === 0) return true;
    const { now: read } = (await asks("catalogue", { action: "read", refs: shows.map(({ ref }) => ref) })) as CatalogueRead;
    return read.length === shows.length && read.every(({ untold }) => untold === undefined);
  };
  return { mine, admin, asks, does, look, areRead, requests, runtime, fake, things };
}

/** The key is in nothing that a model was sent, and neither is what it held. */
const unseenByModels = (requests: readonly ModelRequest[]): void => {
  const sent = JSON.stringify(requests);
  expect(sent).not.toContain(TOOL_SHOWS_KEY);
  expect(sent).not.toContain('"shows"');
};

describe("what a home tool says its result was about", () => {
  it("is just the things that each command of the home names, and is in nothing a model reads", async () => {
    const { home } = readJson<{ readonly home: Home }>("home.json");
    const commands = readJson<readonly { readonly means: Call | null }[]>("home.en.json").flatMap(({ means }) => means ?? []);
    expect(commands).toHaveLength(55);
    const { asks, does, look, areRead, requests, fake, things } = await ownerWith(
      home.things.map(({ id, kind, name, foreign, has }) => ({
        ...{ id, kind, there: true },
        // A name that its maker gave it is no person's.
        ...(foreign === true && name !== undefined ? { title: name } : {}),
        has: has.map(({ is, mireds }) => ({ part: "1", trait: is as ThingTrait, ...(mireds === undefined ? {} : { mireds }) })),
      })),
    );
    for (const { id, room, name, holds, foreign } of home.things)
      await asks("things", {
        ...{ action: "change", id, room },
        ...(name === undefined || foreign === true ? {} : { name }),
        ...(holds === undefined ? {} : { holds }),
      });
    const entries = await look();
    const membersOf = new Map(entries.map(({ id, is, members = [] }) => [id, is === "group" ? members : [id]]));
    /** The things that a command names, by the home's file alone. */
    const named = ({ room, kind, thing, things }: Record<string, unknown>): readonly string[] => {
      // `home.set` and `home.power` name one thing, `home.things` a list of them.
      const names = [...(thing === undefined ? [] : [thing]), ...(Array.isArray(things) ? things : [])].map((name) =>
        String(name).toLowerCase(),
      );
      return home.things
        .filter(
          (one) =>
            (room === undefined || one.room === room) &&
            (kind === undefined || one.kind === kind) &&
            (names.length === 0 || names.includes(one.name?.toLowerCase() ?? "")),
        )
        .map(({ id }) => id)
        .sort();
    };
    /** One thing was named that does not have what it is to be set to: a lamp that is only on or off is not dimmed. */
    const cannot = ({ thing, trait }: Record<string, unknown>): boolean =>
      thing !== undefined &&
      trait !== undefined &&
      home.things.every((one) => one.name?.toLowerCase() !== String(thing).toLowerCase() || !one.has.some(({ is }) => is === trait));
    const thingsOf = (shows: readonly Shown[]): readonly string[] =>
      [...new Set(shows.flatMap(({ ref }) => membersOf.get(ref.entry) ?? [`not in the catalogue: ${ref.entry}`]))].sort();
    const seen = new Map<string, readonly Shown[]>();
    /** Each is on and half as bright as it goes: a command is judged by what it names, and not by what the one before it left. */
    const asAtFirst = (): void => {
      for (const { id, has } of things)
        for (const { part, trait } of has) {
          if (trait === "onOff") fake.says(id, part, trait, true);
          if (trait === "level") fake.says(id, part, trait, 127);
        }
    };
    for (const call of commands) {
      const said = JSON.stringify(call);
      asAtFirst();
      if (call.input["undo"] === true) {
        // What is taken back is what this chat changed last.
        const before: Call = { tool: THINGS_SET_TOOL_ID, input: { room: "Kitchen", kind: "light", trait: "onOff", value: false } };
        const { taskId } = await does(before);
        const { shows, failed } = await does(call, taskId);
        expect(failed, said).toBeUndefined();
        expect(thingsOf(shows), said).toEqual(named(before.input));
        continue;
      }
      const { shows, failed } = await does(call);
      if (cannot(call.input)) {
        // A call that failed shows nothing.
        expect(failed, said).toContain("denied");
        expect(shows, said).toEqual([]);
        continue;
      }
      expect(failed, said).toBeUndefined();
      expect(thingsOf(shows), said).toEqual(named(call.input));
      expect(await areRead(shows), said).toBe(true);
      seen.set(said, shows);
    }
    const shown = (call: Call): readonly (readonly [string, string, string])[] =>
      (seen.get(JSON.stringify(call)) ?? []).map(({ ref }) => [ref.entry, ref.sort, ref.name] as const);
    const kitchen = entries.find(({ is, room, types }) => is === "group" && room === "Kitchen" && types.includes("light"))?.id ?? "";
    // A room's lights are the group first, and each light after it.
    expect(shown({ tool: THINGS_SET_TOOL_ID, input: { room: "Kitchen", kind: "light", trait: "onOff", value: true } })).toEqual([
      [kitchen, "set", "onOff"],
      [ID(4), "set", "onOff"],
      [ID(5), "set", "onOff"],
    ]);
    expect(shown({ tool: THINGS_TOOL_ID, input: { room: "Kitchen", kind: "light" } })).toEqual([
      [kitchen, "set", "onOff"],
      [ID(4), "set", "onOff"],
      [ID(5), "set", "onOff"],
    ]);
    // A change shows what was changed, and a question about one thing all that was told of it.
    expect(shown({ tool: THINGS_SET_TOOL_ID, input: { thing: "Floor lamp", trait: "color", value: "red" } })).toEqual([
      [ID(1), "set", "color"],
    ]);
    expect(shown({ tool: THINGS_TOOL_ID, input: { things: ["TV"] } })).toEqual([
      [ID(3), "set", "onOff"],
      [ID(3), "read", "power"],
    ]);
    // One of a room that cannot do it is shown as it is: the ceiling light has no colour, and the room no group that has.
    expect(shown({ tool: THINGS_SET_TOOL_ID, input: { room: "Living room", kind: "light", trait: "color", value: "green" } })).toEqual([
      [ID(1), "set", "color"],
      [ID(2), "set", "onOff"],
    ]);
    unseenByModels(requests);
  }, 300_000);

  it("is what the home draws, what its sensors measure, and what a device says and is set to", async () => {
    const { mine, asks, does, areRead, requests, runtime } = await ownerWith([fakePlug(ID(1)), fakePlug(ID(2)), fakePlug(ID(3))]);
    for (const [id, more] of [
      [1, { room: "Kitchen", name: "kettle" }],
      [2, { room: "Kitchen", name: "oven" }],
      [3, { room: "Hall", name: "lamp" }],
    ] as const)
      await asks("things", { action: "change", id: ID(id), ...more });
    await addShed(runtime.devices);
    // What the shed measures is the kitchen's, by a person's own word.
    await asks("hardware", { action: "room", id: "shed", room: "Kitchen" });
    await asks("hardware", { action: "room", id: "shed", reading: "temperature", room: "Kitchen" });
    await asks("hardware", { action: "room", id: "shed", reading: "humidity", room: "Kitchen" });
    await waitFor(() => runtime.tools.has(HOME_TOOL_ID));
    const power = (n: number) => [ID(n), "read", "power", "2"];
    const shed = (sort: string, name: string, part: string) => ["device:shed", sort, name, part];
    const table: readonly (readonly [string, Call, readonly (readonly string[])[]])[] = [
      ["one meter", { tool: THINGS_POWER_TOOL_ID, input: { thing: "kettle" } }, [power(1)]],
      ["a room's meters", { tool: THINGS_POWER_TOOL_ID, input: { room: "Kitchen" } }, [power(1), power(2)]],
      [
        "a room's sensors",
        { tool: HOME_TOOL_ID, input: { room: "Kitchen" } },
        [shed("read", "temperature", "air"), shed("read", "humidity", "air")],
      ],
      ["one reading of a room", { tool: HOME_TOOL_ID, input: { room: "Kitchen", what: "humidity" } }, [shed("read", "humidity", "air")]],
      [
        "one reading of a device",
        { tool: DEVICES_READ_TOOL_ID, input: { device: "shed", reading: "temperature" } },
        [shed("read", "temperature", "air")],
      ],
      [
        "a setting of a device",
        { tool: DEVICES_SET_TOOL_ID, input: { device: "shed", values: { strength: 5 } } },
        [shed("set", "strength", "mist")],
      ],
    ];
    for (const [what, call, refs] of table) {
      const { shows, failed } = await does(call);
      expect(failed, what).toBeUndefined();
      expect(
        shows.map(({ ref }) => [ref.entry, ref.sort, ref.name, ref.part]),
        what,
      ).toEqual(refs);
      expect(await areRead(shows), what).toBe(true);
    }

    // Somebody who is no admin is shown what is theirs to see, by the catalogue that their own page asks for.
    const sam = await mine.join("Sam");
    const samsRead = async (shows: readonly Shown[]): Promise<readonly (string | undefined)[]> => {
      const payload = { action: "read", refs: shows.map(({ ref }) => ref) };
      const { now } = (await answered(mine.bridge.ask("catalogue", payload as never, sam.caller) as Promise<Asked>)) as CatalogueRead;
      return now.map(({ untold }) => untold);
    };
    const asSam = async (call: Call): Promise<readonly Shown[]> => {
      const { shows, failed } = await does(call, undefined, SAM);
      expect(failed, JSON.stringify(call)).toBeUndefined();
      return shows;
    };
    const refsOf = (shows: readonly Shown[]) => shows.map(({ ref }) => [ref.entry, ref.sort, ref.name, ref.part]);
    const onOff = (n: number) => [ID(n), "set", "onOff", "1"];
    // Of a plug its switch, which their page reads, and not what it draws, which is the admins'.
    const kettle = await asSam({ tool: THINGS_TOOL_ID, input: { things: ["kettle"] } });
    expect(refsOf(kettle)).toEqual([onOff(1)]);
    expect(await samsRead(kettle)).toEqual([undefined]);
    expect(refsOf(await asSam({ tool: THINGS_TOOL_ID, input: {} }))).toEqual(expect.arrayContaining([onOff(1), onOff(2), onOff(3)]));
    // What the home senses is not theirs to ask a chat for: a call that was refused shows nothing.
    const sensed = await does({ tool: HOME_TOOL_ID, input: { room: "Kitchen" } }, undefined, SAM);
    expect(sensed.failed).toContain("denied");
    expect(sensed.shows).toEqual([]);

    // A room that is one person's is not there for another.
    await asks("things", { action: "room", room: "Hall", whose: "operator" });
    const left = refsOf(await asSam({ tool: THINGS_TOOL_ID, input: {} }));
    expect(left).toEqual(expect.arrayContaining([onOff(1), onOff(2)]));
    expect(left.map(([entry]) => entry)).not.toContain(ID(3));
    unseenByModels(requests);
  }, 180_000);

  it("is kept with its turn as one item, which a chat opened again is sent, and each reader only what they have of it", async () => {
    const { mine, asks, does, requests } = await ownerWith([fakePlug(ID(1)), fakePlug(ID(2)), fakePlug(ID(3))]);
    for (const [id, more] of [
      [1, { room: "Kitchen", name: "kettle" }],
      [2, { room: "Kitchen", name: "oven" }],
      [3, { room: "Hall", name: "lamp" }],
    ] as const)
      await asks("things", { action: "change", id: ID(id), ...more });
    const pageFor = async (taskId: string, ask: (command: string, payload: object) => Promise<unknown>): Promise<TranscriptPage> =>
      (await ask("tasks", { action: "transcript", taskId, workspaceId: "default" })) as TranscriptPage;
    const itemsOf = ({ entries }: TranscriptPage) => entries.map(({ turn }) => turn.items);
    /** The entries that each item shows something of. */
    const shownOf = (page: TranscriptPage): readonly (readonly string[])[] =>
      itemsOf(page).flatMap((items) =>
        items.flatMap((item) => (item.kind === "controls" ? [[...new Set(item.shows.map(({ ref }) => ref.entry))]] : [])),
      );

    // A turn that read the whole home, then one of the same chat that read the hall alone.
    const whole = await does({ tool: THINGS_TOOL_ID, input: {} });
    const { taskId } = whole;
    const hall = await does({ tool: THINGS_TOOL_ID, input: { room: "Hall" } }, taskId);
    const mineOf = await pageFor(taskId, asks);
    // One item a turn, its last, which holds what the call's event said and nothing of how anything is. (This model
    // streams no text: its line is the turn's outcome.)
    expect(itemsOf(mineOf).map((items) => items.map(({ kind }) => kind))).toEqual([
      ["tool", "controls"],
      ["tool", "controls"],
    ]);
    expect(itemsOf(mineOf).map((items) => items.at(-1))).toEqual([
      { kind: "controls", shows: whole.shows },
      { kind: "controls", shows: hall.shows },
    ]);
    // The kitchen's two plugs are one switch too, which is shown before them.
    const both = whole.shows[0]?.ref.entry ?? "";
    expect(both).toMatch(/^group:/);
    const all = [[both, ID(1), ID(2), ID(3)], [ID(3)]];
    expect(shownOf(mineOf)).toEqual(all);
    expect(TranscriptPageSchema.safeParse(mineOf).success).toBe(true);

    // The hall becomes one person's own, and the chat is opened to somebody else: the page that they are sent names
    // nothing of the hall, and the turn that showed the hall alone shows them nothing.
    await asks("things", { action: "room", room: "Hall", whose: "operator" });
    await asks("tasks", { action: "share", taskId, workspaceId: "default", with: [SAM] });
    const sam = await mine.join("Sam");
    const asSam = async (command: string, payload: object): Promise<unknown> =>
      await answered(mine.bridge.ask(command, payload as never, sam.caller) as Promise<Asked>);
    const sams = await pageFor(taskId, asSam);
    expect(shownOf(sams)).toEqual([[both, ID(1), ID(2)]]);
    expect(itemsOf(sams).map((items) => items.map(({ kind }) => kind))).toEqual([["tool", "controls"], ["tool"]]);
    expect(JSON.stringify(sams)).not.toContain(ID(3));
    // Followed as a page that has the chat open follows it, what its events show of the home is Sam's part too: the
    // call that showed the hall alone shows them nothing. (What a tool answered is in the event for every follower, as
    // it is in the chat.)
    const heard: { readonly subscriptionId: string; readonly event: ClientEvent }[] = [];
    mine.bridge.connection.onEvent((pushed) => void heard.push(pushed));
    const { subscriptionId, replayed } = (await asSam("subscribe", { taskId, from: "beginning" })) as SubscribeResult;
    const followed = (): readonly ClientEvent[] => heard.flatMap((one) => (one.subscriptionId === subscriptionId ? [one.event] : []));
    await waitFor(() => followed().length >= replayed);
    const told = followed().flatMap((event) => (event.kind === "tool.completed" ? [event] : []));
    expect(told.map(({ shows }) => (shows === undefined ? undefined : [...new Set(shows.map(({ ref }) => ref.entry))]))).toEqual([
      [both, ID(1), ID(2)],
      undefined,
    ]);
    // In the order they were sent, though some waited for what is Sam's of the home to be read.
    expect(followed().map(({ sequence }) => sequence)).toEqual(
      followed()
        .map(({ sequence }) => sequence)
        .sort((one, other) => one - other),
    );
    // Whose chat it is still reads all of it.
    expect(shownOf(await pageFor(taskId, asks))).toEqual(all);

    // Saved as a file, it names what was shown and not how it was, to each as what they have.
    const fileFor = async (ask: typeof asks): Promise<string> =>
      ((await ask("chat-context", { action: "export", taskId, workspaceId: "default" })) as { readonly markdown: string }).markdown;
    const shownLines = (markdown: string) => markdown.split("\n").filter((line) => line.startsWith("**Shown:**"));
    expect(shownLines(await fileFor(asks))).toEqual([
      "**Shown:** All plugs, Kitchen: switch · kettle: switch · oven: switch · lamp: switch",
      "**Shown:** lamp: switch, power, energy used",
    ]);
    expect(shownLines(await fileFor(asSam))).toEqual(["**Shown:** All plugs, Kitchen: switch · kettle: switch · oven: switch"]);

    // A turn that runs while Sam follows: its events come as they are made, and show the kitchen alone again.
    const before = followed().length;
    await does({ tool: THINGS_TOOL_ID, input: {} }, taskId);
    await waitFor(() => followed().some((event, at) => at >= before && event.kind === "task.completed"));
    const live = followed().slice(before);
    expect(live.flatMap((event) => (event.kind === "tool.completed" ? [event.shows?.map(({ ref }) => ref.entry)] : []))).toEqual([
      [both, ID(1), ID(2)],
    ]);
    expect(live.map(({ sequence }) => sequence)).toEqual(live.map(({ sequence }) => sequence).sort((one, other) => one - other));
    await asSam("unsubscribe", { subscriptionId });
    unseenByModels(requests);
  }, 180_000);
});
