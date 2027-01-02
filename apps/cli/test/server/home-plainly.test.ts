import type { ClientEvent, RunResult, ThingsList } from "@tavi/contracts";
import { fakeLamp, fakePlug, fakeThings, waitFor } from "@tavi/test-support";
import { describe, expect, it } from "vitest";

import { THINGS_SET_TOOL_ID } from "../../src/features/things/ids.js";
import { homeWith, programOf, usesTool } from "../support/device-calls.js";
import { SPEAKER } from "../support/passing-chats.js";

/** A plain sentence about a home's lamps, typed and at a board, on a real owner whose model must not be asked. */

const ID = (n: number): string => `fake:home/${String(n)}`;
const PLACED = [
  [1, "Hall", "hall lamp", undefined],
  [2, "Kitchen", "counter lamp", undefined],
  [3, "Kitchen", "heater", "heater"],
] as const;

async function plainHome() {
  const fake = fakeThings("fake:home", [fakeLamp(ID(1)), fakeLamp(ID(2)), fakePlug(ID(3))]);
  const byModel = { thing: "counter lamp", trait: "onOff", value: false };
  const mine = await homeWith(
    "hall",
    "Hall",
    SPEAKER,
    () => byModel,
    (requests, next) => usesTool(requests, THINGS_SET_TOOL_ID, next),
    undefined,
    "operator",
    {
      thingProviders: [fake.provider],
    },
  );
  const { directory, repositories, runtime, terminal } = mine;
  const things = async (payload: Record<string, unknown>): Promise<ThingsList> => {
    const answer = await terminal.ask("things", payload);
    if (!answer.ok) throw new Error(JSON.stringify(answer.error));
    return answer.result as ThingsList;
  };
  await waitFor(async () => (await things({ action: "list" })).things.length === PLACED.length);
  for (const [id, room, name, holds] of PLACED)
    await things({ action: "change", id: ID(id), room, name, ...(holds === undefined ? {} : { holds }) });
  await runtime.devices.place("hall", "Hall");
  let count = 0;
  /** Typed to Home; the chat, and the line its last turn ended with. */
  const types = async (prompt: string) => {
    const operationKey = `typed-${String((count += 1))}`;
    const run = { target: "home", approval: "client", prompt, principal: "operator", workspaceId: "default", operationKey };
    const answer = await terminal.ask("run", run);
    if (!answer.ok) throw new Error(JSON.stringify(answer.error));
    const { taskId } = answer.result as RunResult;
    return { taskId, line: async () => await lineOf(taskId, prompt) };
  };
  const lineOf = async (taskId: string, prompt: string): Promise<string | undefined> => {
    const { entries } = await repositories.transcripts.page(taskId, { limit: 20 });
    return entries.findLast(({ turn }) => turn.prompt === prompt)?.turn.outcome.finalText;
  };
  /** What a chat's turns kept for a page to show of the home, an item a line: each thing and what of it. */
  const shownIn = async (taskId: string): Promise<readonly string[]> => {
    const { entries } = await repositories.transcripts.page(taskId, { limit: 20 });
    return entries.flatMap(({ turn }) =>
      turn.items.flatMap((item) => (item.kind === "controls" ? [item.shows.map(({ ref }) => `${ref.entry} ${ref.name}`).join(", ")] : [])),
    );
  };
  const program = await programOf(directory, "hall");
  const says = async (text: string, to = program, more: Record<string, unknown> = { lang: "en" }) => {
    const utteranceId = `said-${String((count += 1))}`;
    return (await to.client.request("device", { action: "utterance", text, utteranceId, ...more } as never, utteranceId)).result as {
      readonly kind: string;
      readonly text?: string;
      readonly effects?: readonly unknown[];
      readonly taskId?: string;
    };
  };
  /** The board's own chat, by the line that its last sentence was answered with. */
  const keeps = async (prompt: string): Promise<string | undefined> => {
    const chats = (await repositories.tasks.list(20)).filter(({ creationOperationKey }) =>
      creationOperationKey?.startsWith("device:hall:"),
    );
    const lines = await Promise.all(chats.map(async ({ taskId }) => await lineOf(taskId, prompt)));
    return lines.find((line) => line !== undefined);
  };
  /** What the board's own chat kept for a page to show, of all its sentences. */
  const keepsShown = async (): Promise<readonly string[]> => {
    const chats = (await repositories.tasks.list(20)).filter(({ creationOperationKey }) =>
      creationOperationKey?.startsWith("device:hall:"),
    );
    return (await Promise.all(chats.map(async ({ taskId }) => await shownIn(taskId)))).flat();
  };
  return { ...mine, fake, keeps, keepsShown, program, says, shownIn, things, types };
}

const settled = async (line: () => Promise<string | undefined>): Promise<string | undefined> => {
  await waitFor(async () => (await line()) !== undefined, 5_000);
  return await line();
};

describe("a plain sentence about a lamp", () => {
  it("typed in a chat, is done with one line and no model", async () => {
    const { fake, requests, shownIn, things, types } = await plainHome();
    const off = await types("Turn off the kitchen lights, please.");
    expect(await settled(off.line)).toBe("Switched off counter lamp.");
    const asked = await types("which lights are on?");
    expect(await settled(asked.line)).toBe("On: hall lamp.");
    // Each turn of Home keeps what it was about for a page to show beside its line: the switch it changed, then those it told of.
    expect(asked.taskId).toBe(off.taskId);
    expect(await shownIn(asked.taskId)).toEqual([`${ID(2)} onOff`, `${ID(1)} onOff, ${ID(2)} onOff`]);
    // In the same chat, which brings a notice of its device with the next message: that is no reason to ask.
    expect(await settled((await types("turn the kitchen lights on")).line)).toBe("Switched on counter lamp.");
    expect(await settled((await types("undo that")).line)).toBe("Switched off counter lamp.");
    expect(requests).toEqual([]);
    expect(fake.sent.map(({ to, value }) => [to, value])).toEqual([
      [[ID(2)], false],
      [[ID(2)], true],
      [[ID(2)], false],
    ]);
    expect((await things({ action: "list" })).changed).toEqual({ bySentence: 3, byModel: 0 });
    // What is no plain sentence is the model's, and so counted.
    expect(await settled((await types("I am done cooking for today")).line)).toBe("Told them.");
    expect((await things({ action: "list" })).changed).toEqual({ bySentence: 3, byModel: 1 });
  });

  it("sent as the next message of an open chat, is done so too", async () => {
    const { fake, repositories, requests, terminal, types } = await plainHome();
    const { taskId } = await types("turn off the kitchen lights");
    await waitFor(async () => ((await repositories.tasks.latestAdmission(taskId))?.result ?? null) !== null);
    const next = { workspaceId: "default", taskId, text: "undo that", clientMessageId: "next-1" };
    expect(await terminal.ask("reply", next)).toMatchObject({ ok: true });
    await waitFor(() => fake.sent.length === 2);
    expect(fake.sent.map(({ value }) => value)).toEqual([false, true]);
    expect(requests).toEqual([]);
  });

  it("said once and sent twice, as after a dropped connection, is done once", async () => {
    const { adds, fake, program } = await plainHome();
    // With another device to wait for, the second comes while the first is still being done.
    await adds("kitchen", "Kitchen", SPEAKER);
    const said = { action: "utterance", text: "dim the lights", utteranceId: "said-twice", lang: "en" };
    const both = await Promise.all(["one", "two"].map(async (id) => (await program.client.request("device", said as never, id)).result));
    expect(both[0]).toMatchObject({ kind: "intent", intent: "home" });
    expect(both[1]).toEqual(both[0]);
    expect(fake.sent).toHaveLength(1);
  });

  it("asks a person first where that thing needs it, with the call made already", async () => {
    const { approves, fake, repositories, requests, shownIn, statusIs, types } = await plainHome();
    const { taskId } = await types("turn on the heater");
    await statusIs(taskId, "waiting");
    expect(fake.sent).toEqual([]);
    await approves(taskId, "once");
    await statusIs(taskId, "completed");
    const last = async (): Promise<string | undefined> =>
      (await repositories.transcripts.page(taskId, { limit: 5 })).entries.at(-1)?.turn.outcome.finalText;
    expect(await settled(last)).toBe("Switched on heater.");
    expect(requests).toEqual([]);
    // Two turns are kept of it, the one that waited and the one that went on, and the heater's switch is shown once.
    expect((await repositories.transcripts.page(taskId, { limit: 5 })).entries.length).toBeGreaterThan(1);
    expect(await shownIn(taskId)).toEqual([`${ID(3)} onOff`]);
  });

  it("said to a board, is done with a tone in the room it stands in, and written to its chat", async () => {
    const { fake, keeps, keepsShown, requests, says } = await plainHome();
    expect(await says("turn the lights on")).toMatchObject({
      kind: "intent",
      intent: "home",
      text: "",
      effects: [{ kind: "chime", name: "done" }],
    });
    expect(await settled(async () => await keeps("turn the lights on"))).toBe("Switched on hall lamp.");
    expect(await says("is the counter lamp on")).toMatchObject({ kind: "intent", text: "counter lamp is on.", effects: [] });
    await settled(async () => await keeps("is the counter lamp on"));
    // No tool ran, and its chat keeps what each sentence was about all the same: the switch it changed, and all of the one lamp it told of.
    const counter = ["onOff", "level", "colorTemp", "color"].map((name) => `${ID(2)} ${name}`).join(", ");
    expect(await keepsShown()).toEqual([`${ID(1)} onOff`, counter]);
    // Typed there, it is read, and nothing sounds.
    expect(await says("lights off", undefined, { typed: true })).toMatchObject({ text: "Switched off hall lamp.", effects: [] });
    expect(fake.sent.map(({ value }) => value)).toEqual([true, false]);
    expect(requests).toEqual([]);
  });

  it("is said by the board to have failed, where the lamp never answers", async () => {
    const { fake, keeps, program, says } = await plainHome();
    fake.silent.add(ID(1));
    expect(await says("lights off")).toMatchObject({ text: "", effects: [{ kind: "chime", name: "done" }] });
    await waitFor(() => program.said().length > 0, 5_000);
    expect(program.said().map((event: Extract<ClientEvent, { kind: "device.say" }>) => event.text)).toEqual(["No answer from hall lamp."]);
    expect(await settled(async () => await keeps("lights off"))).toBe("No answer from hall lamp.");
  });

  it("with no room said, is a turn where two boards heard it, and done where one did", async () => {
    const { adds, directory, fake, runtime, says } = await plainHome();
    await adds("kitchen", "Kitchen", SPEAKER);
    await runtime.devices.place("kitchen", "Kitchen");
    const kitchen = await programOf(directory, "kitchen");
    const before = fake.sent.length;
    const [one, other] = await Promise.all([says("turn on the lights"), says("Turn on the lights.", kitchen)]);
    expect([one.kind, other.kind].sort()).toEqual(["ignored", "turn"]);
    // A room was said: it is the same whoever heard it.
    const both = await Promise.all([says("turn off the kitchen lights"), says("turn off the kitchen lights", kitchen)]);
    expect(both.map(({ kind }) => kind)).toContain("ignored");
    await waitFor(() => fake.sent.length > before);
    expect(await says("lights off")).toMatchObject({ kind: "intent", text: "" });
  });

  it("with no room said, is a turn too where this computer's own speaker heard it", async () => {
    const { says, terminal } = await plainHome();
    expect(await terminal.ask("device", { action: "watch" })).toMatchObject({ ok: true });
    const own = { action: "utterance", text: "lights off", utteranceId: "own-1", lang: "en" };
    const [board, speaker] = await Promise.all([says("lights off"), terminal.ask("device", own)]);
    const kinds = [board.kind, (speaker.result as { readonly kind?: string } | undefined)?.kind];
    expect(kinds.sort()).toEqual(["ignored", "turn"]);
  });
});
