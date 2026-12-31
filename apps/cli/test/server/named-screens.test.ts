import {
  canonicalJson,
  TODO_ALLOW_RULE_ID,
  type ClientEvent,
  type DisplayCapabilities,
  type DisplayCard,
  type ModelOutcome,
  type ModelPort,
} from "@tavi/contracts";
import { sha256Hex, sleep } from "@tavi/node-kit";
import { manifestOf, waitFor } from "@tavi/test-support";
import { describe, expect, it } from "vitest";

import { displayHubOf } from "../../src/features/device/display-hub.js";
import { connectToDevice } from "../../src/features/device/endpoint-client.js";
import { namedDeviceFolder } from "../../src/features/device/named.js";
import { homeWith, programOf, running } from "../support/device-calls.js";

/** A device served by name has a screen: its own face, words and cards, and nothing of the owner's or of another's. */

const SCREEN = {
  catalog: ["face", "caption", "card.message", "card.choice", "status"],
  face: "procedural",
  width: 240,
  height: 240,
  shape: "round",
  color: "rgb565",
  update: "fast",
  pointer: "coarse",
  buttons: 0,
  text: { scripts: ["latin"], lines: 4, columns: 20 },
} satisfies DisplayCapabilities;
const manifest = (shows?: object) =>
  manifestOf({
    device: { model: "hall-panel" },
    capabilities: { speaks: { rateHz: 16_000, duplex: "half" }, ...(shows === undefined ? {} : { shows }) },
  });

/** Its screen, on a connection of its own as a renderer opens it. */
async function screenOf(directory: string, id: string) {
  const client = await connectToDevice(namedDeviceFolder(directory, id));
  running.push(() => client.close());
  const events: ClientEvent[] = [];
  client.onEvent(({ event }) => void events.push(event as ClientEvent));
  let asked = 0;
  const ask = async (payload: object) => await client.request("device", payload as never, `screen-${String((asked += 1))}`);
  return {
    ask,
    attach: async (capabilities: object = SCREEN, more: object = {}) => await ask({ action: "display", capabilities, ...more }),
    touch: async (input: object) => await ask({ action: "input", input: { inputId: `i${String(asked)}`, rev: 9_999, ...input } }),
    of: <Kind extends ClientEvent["kind"]>(kind: Kind) =>
      events.filter((event): event is Extract<ClientEvent, { kind: Kind }> => event.kind === kind),
    cards: (): DisplayCard[] => events.flatMap((event) => (event.kind === "display.card" ? [event.card] : [])),
  };
}

/** The device's own program, which says something to it and follows what is said back. */
async function programAt(directory: string, id: string, repositories: Awaited<ReturnType<typeof homeWith>>["repositories"]) {
  const { client } = await programOf(directory, id);
  const events: ClientEvent[] = [];
  client.onEvent(({ event }) => void events.push(event as ClientEvent));
  let said = 0;
  let sounded = 0;
  const tells = async (payload: object) =>
    expect(await client.request("device", payload as never, `tell-${String((said += 1))}`)).toMatchObject({ ok: true });
  const of = <Kind extends ClientEvent["kind"]>(kind: Kind) =>
    events.filter((event): event is Extract<ClientEvent, { kind: Kind }> => event.kind === kind);
  return {
    of,
    says: async (text: string) => {
      const utteranceId = `u${String((said += 1))}`;
      const answer = await client.request("device", { action: "utterance", text, utteranceId } as never, utteranceId);
      return (answer.result as { readonly taskId: string }).taskId;
    },
    over: async (taskId: string) =>
      await waitFor(async () => ((await repositories.tasks.latestAdmission(taskId))?.result ?? null) !== null),
    /** Says the newest of its words, or only begins to: they may come a little after its turn is over. */
    sounds: async (taskId: string, whole = true) => {
      await waitFor(() => of("speech.chunk").length > sounded);
      sounded = of("speech.chunk").length;
      const { chunkIndex = 0, text = "" } = of("speech.chunk").at(-1) ?? {};
      await tells({ action: "spoken", taskId, chunkIndex, chars: 0, done: false, started: true });
      if (whole) await tells({ action: "spoken", taskId, chunkIndex, chars: text.length, done: true });
    },
  };
}

/** Uses the tool that its chat's last words name, once in a turn, and then says what came of it. */
const uses = (calls: Readonly<Record<string, object>>): ModelPort => ({
  stream: async ({ attemptId, messages }, { onEvent }): Promise<ModelOutcome> => {
    const asked = messages.findLastIndex(({ role, text }) => role === "user" && !text.startsWith("Runtime facts"));
    const name = Object.keys(calls).find((one) => messages[asked]?.text.includes(one));
    const base = { status: "completed", attemptId, usage: {} } as const;
    if (name === undefined || messages.slice(asked + 1).some(({ role }) => role === "tool")) {
      const text = "All is well here.";
      onEvent({ type: "text.delta", attemptId, blockId: "b1", text });
      return { ...base, text, toolCalls: [], finishReason: "stop" };
    }
    return { ...base, text: "", toolCalls: [{ id: "c1", name, input: calls[name] ?? {} }], finishReason: "tool-calls" };
  },
});

describe("the screen of a device served by name", () => {
  it("is held once what it says it is was approved with one, for as long as that is in force", async () => {
    const { directory, runtime } = await homeWith("hall", "Hall", manifest(), () => ({}));
    const screen = await screenOf(directory, "hall");
    expect(await screen.attach()).toMatchObject({
      ok: false,
      error: { code: "NOT_AUTHORIZED", message: expect.stringContaining("hall was not approved with a screen") as string },
    });
    const approves = async (shows?: object) => {
      const text = canonicalJson(manifest(shows));
      await runtime.devices.describe("hall", null, text);
      await runtime.devices.approve("hall", null, sha256Hex(text));
    };
    await approves({ ...SCREEN, catalog: ["face", "status"] });
    // It is no board's: the hall is one thing.
    expect(await screen.attach(SCREEN, { part: "panel" })).toMatchObject({ ok: false });
    expect(await screen.attach({ ...SCREEN, catalog: [...SCREEN.catalog, "card.approval"] })).toMatchObject({ ok: true });
    await waitFor(() => screen.of("display.beat").length > 0);
    expect(screen.of("display.scene")).toHaveLength(1);
    await approves();
    const beats = async (forMs: number) => {
      const before = screen.of("display.beat").length;
      await sleep(forMs);
      return screen.of("display.beat").length - before;
    };
    await waitFor(async () => (await beats(1_200)) === 0);
    expect(await screen.touch({ action: "stop" })).toMatchObject({ ok: false });
    // Though it never said that it is a screen, it may not go on as a sidecar.
    expect(await screen.ask({ action: "utterance", text: "Hello", utteranceId: "u" })).toMatchObject({
      ok: false,
      error: { code: "NOT_AUTHORIZED" },
    });
  });

  it("shows what the device says as it is heard, and a card its own chat makes, answered there", async () => {
    const { directory, repositories } = await homeWith(
      "hall",
      "Hall",
      manifest(SCREEN),
      () => ({}),
      () =>
        uses({
          "display.show": { title: "Bins go out", text: "Before seven." },
          "display.ask": { question: "Which one?", choices: ["Paper", "Glass"] },
        }),
    );
    const { client } = await programOf(directory, "hall");
    const screen = await screenOf(directory, "hall");
    expect(await screen.attach()).toMatchObject({ ok: true });
    const chunks: Extract<ClientEvent, { kind: "speech.chunk" }>[] = [];
    client.onEvent(({ event }) => {
      if (event.kind !== "speech.chunk") return;
      chunks.push(event);
    });
    const says = async (text: string, utteranceId: string) => {
      const answer = await client.request("device", { action: "utterance", text, utteranceId } as never, utteranceId);
      return (answer.result as { readonly taskId: string }).taskId;
    };
    const taskId = await says("How are you?", "u1");
    await waitFor(() => chunks.length > 0);
    expect(screen.of("display.caption")).toEqual([]);
    const spoken = { action: "spoken", taskId, chunkIndex: chunks[0]?.chunkIndex, chars: 0, done: false, started: true };
    expect(await client.request("device", spoken as never, "spoken")).toMatchObject({ ok: true });
    await waitFor(() => screen.of("display.caption").length === 1);
    expect(screen.of("display.caption")[0]?.caption).toMatchObject({ speaker: "agent", text: "All is well here." });
    expect(screen.of("device.cue").map(({ cue }) => cue.lifecycle)).toContain("speaking");
    await waitFor(async () => (await repositories.tasks.latestAdmission(taskId))?.result !== null);

    await says("Use display.show", "u2");
    await waitFor(() => screen.cards().length === 1);
    expect(screen.cards()[0]).toMatchObject({ kind: "message", title: "Bins go out", body: "Before seven." });
    await waitFor(async () => (await repositories.tasks.latestAdmission(taskId))?.result !== null);

    await says("Use display.ask", "u3");
    await waitFor(() => screen.cards().length === 2);
    const [, question] = screen.cards();
    expect(question).toMatchObject({ kind: "choice", title: "Which one?" });
    await sleep(question?.armMs ?? 0);
    const glass = question?.choices?.[1]?.id;
    expect(await screen.touch({ action: "select", cardId: question?.cardId, choiceId: glass })).toMatchObject({
      result: { accepted: true },
    });
    await waitFor(async () => (await repositories.tasks.latestAdmission(taskId))?.result !== null);
    // Nothing of its microphones is a screen's to begin; what it says is.
    expect(await screen.touch({ action: "wake" })).toMatchObject({ result: { accepted: false, reason: "not-allowed" } });
    expect(await screen.touch({ action: "stop" })).toMatchObject({ result: { accepted: true } });
  });

  it("takes the answer to its question, though another device heard it first", async () => {
    const calls = { "display.ask": { question: "Which one?", choices: ["Paper", "Glass"] } };
    const { directory, repositories, adds } = await homeWith(
      "hall",
      "Hall",
      manifest(SCREEN),
      () => ({}),
      () => uses(calls),
    );
    await adds("kitchen", "Kitchen", manifest());
    const kitchen = await programOf(directory, "kitchen");
    const hall = await programOf(directory, "hall");
    const screen = await screenOf(directory, "hall");
    expect(await screen.attach()).toMatchObject({ ok: true });
    let count = 0;
    const hears = async ({ client }: typeof hall, text: string) => {
      const utteranceId = `u${String((count += 1))}`;
      return (await client.request("device", { action: "utterance", text, utteranceId, lang: "en" } as never, utteranceId)).result;
    };
    const { taskId } = (await hears(hall, "Use display.ask")) as { readonly taskId: string };
    await waitFor(() => screen.cards().length === 1);
    expect(await hears(kitchen, "Glass")).toMatchObject({ kind: "turn" });
    expect(await hears(hall, "glass")).toMatchObject({ kind: "intent", intent: "answer" });
    await waitFor(async () => ((await repositories.tasks.latestAdmission(taskId))?.result ?? null) !== null);
    // With no question there, they are the kitchen's alone.
    expect(await hears(hall, "glass")).toEqual({ kind: "ignored", reason: "elsewhere" });
  });

  it("shows nothing of another device's, nor of the owner's own", async () => {
    const shows = { "display.show": { title: "Bins go out" } };
    const { directory, runtime, repositories, adds } = await homeWith(
      "hall",
      "Hall",
      manifest(SCREEN),
      () => ({}),
      () => uses(shows),
    );
    await adds("den", "Den", manifest(SCREEN));
    const [hall, den] = [await screenOf(directory, "hall"), await screenOf(directory, "den")];
    for (const screen of [hall, den]) expect(await screen.attach()).toMatchObject({ ok: true });
    const program = await programAt(directory, "hall", repositories);
    const taskId = await program.says("Use display.show");
    await program.over(taskId);
    await program.sounds(taskId);
    // The device's own program never says that it did it.
    const shown = runtime.deviceCalls.show({ deviceId: "hall", text: "Hello", key: "k" });
    await waitFor(() => hall.cards().length === 1 && hall.of("display.caption").length === 1);
    await sleep(300);
    runtime.deviceCalls.stop("hall");
    await shown;
    expect([den.of("device.cue"), den.of("display.caption"), den.cards(), den.of("display.speech")]).toEqual([[], [], [], []]);
    const { cards, caption } = displayHubOf(runtime).state;
    expect([cards, caption]).toEqual([[], undefined]);
  });

  it("is sent only what was approved, and no approval that its device's chat waits for", async () => {
    const calls = { "display.show": { title: "Bins go out" }, "todos.add": { text: "milk", operationKey: "milk" } };
    const { directory, runtime, repositories, statusIs } = await homeWith(
      "hall",
      "Hall",
      manifest({ ...SCREEN, catalog: ["face", "status"] }),
      () => ({}),
      () => uses(calls),
    );
    await repositories.toolPolicy.deleteRule("default", TODO_ALLOW_RULE_ID);
    const screen = await screenOf(directory, "hall");
    const all = { ...SCREEN, catalog: [...SCREEN.catalog, "card.approval"] };
    expect(await screen.attach(all)).toMatchObject({ ok: true });
    const program = await programAt(directory, "hall", repositories);
    const taskId = await program.says("Use display.show");
    await program.over(taskId);
    await program.sounds(taskId);
    const text = canonicalJson(manifest(SCREEN));
    await runtime.devices.describe("hall", null, text);
    await runtime.devices.approve("hall", null, sha256Hex(text));
    const again = await screenOf(directory, "hall");
    expect(await again.attach(all)).toMatchObject({ ok: true });
    await program.says("Use todos.add");
    await statusIs(taskId, "waiting");
    await waitFor(() => program.of("approval.required").length === 1);
    await sleep(300);
    for (const one of [screen, again]) expect([one.cards(), one.of("display.caption")]).toEqual([[], []]);
    const late = await screenOf(directory, "hall");
    expect(await late.attach(all)).toMatchObject({ ok: true });
    await waitFor(() => late.of("display.scene").length === 1);
    expect(late.of("display.scene")[0]?.scene.cards).toEqual([]);
  });

  it("has a face that keeps to the voice: through a second screen, a stop, and a reply in text alone", async () => {
    const { directory, repositories } = await homeWith(
      "hall",
      "Hall",
      manifest(SCREEN),
      () => ({}),
      () => uses({}),
    );
    const screen = await screenOf(directory, "hall");
    expect(await screen.attach()).toMatchObject({ ok: true });
    const face = () => screen.of("device.cue").at(-1)?.cue.lifecycle;
    const program = await programAt(directory, "hall", repositories);
    const taskId = await program.says("How are you?");
    await program.over(taskId);
    await program.sounds(taskId, false);
    await waitFor(() => face() === "speaking");
    expect(await (await screenOf(directory, "hall")).attach()).toMatchObject({ ok: true });
    await sleep(200);
    expect(face()).toBe("speaking");
    expect(await screen.touch({ action: "stop" })).toMatchObject({ result: { accepted: true } });
    await waitFor(() => program.of("device.effect").length === 1);
    expect(program.of("device.effect")[0]?.effects).toEqual([{ kind: "interrupt" }]);
    await waitFor(() => face() === "idle");
    // Nothing of this one is said to sound.
    await program.over(await program.says("And you?"));
    await waitFor(() => face() === "speaking");
    await waitFor(() => face() === "idle", 8_000);
  });

  it("shows what another chat was let show there, and is told so where the device shows no words itself", async () => {
    const { directory, requests, repositories, asks } = await homeWith("hall", "Hall", manifest(SCREEN), () => ({
      device: "hall",
      tool: "show",
      input: { text: "Dinner is ready." },
    }));
    await repositories.permits.set(
      { holder: { kind: "person", id: "operator" }, device: "hall", can: ["see", "read", "operate"] },
      new Date().toISOString(),
    );
    const screen = await screenOf(directory, "hall");
    expect(await screen.attach()).toMatchObject({ ok: true });
    await asks("show-1");
    await waitFor(() => screen.cards().length === 1);
    expect(screen.cards()[0]).toMatchObject({ kind: "message", title: "Dinner is ready." });
    await waitFor(() => JSON.stringify(requests.at(-1)).includes("It is on the screen for a short while"));
  });
});
