import { type MadeDevice, type MadeTool, manifestOf, waitFor } from "@tavi/test-support";
import { describe, expect, it } from "vitest";

import { programOf } from "../support/device-calls.js";
import { movingHome, SPEAKS } from "../support/moving-home.js";

/** A chat moves an arm in the room it is in. How it points a head is in `door/motion-tunnel.test.ts`, beside the line to it. */

const ARM: MadeDevice = {
  device: { model: "so-101" },
  capabilities: { inputs: [{ id: "here" }], moves: { kind: "arm", goals: [], stopMs: 400 } },
  tools: ["reach", "stop"].map((name) => ({
    name,
    description: `Does ${name}.`,
    inputSchema: { type: "object", properties: {} },
    exec: { class: name === "stop" ? "write" : "move", maxMs: 20_000, cancel: name !== "stop" },
  })),
};

describe("a chat that moves an arm in another room", () => {
  it("moves an arm only once somebody is there, ends it with the turn, and begins none of it again after a reconnect", async () => {
    const { directory, runtime, repositories, asks, statusIs, approves, terminal, desk, tells, told } = await movingHome(
      () => ({ device: "desk", tool: "reach", input: {} }),
      manifestOf(ARM),
    );
    const holder = { kind: "person", id: "operator" } as const;
    await repositories.permits.set({ holder, device: "desk", can: ["see", "read", "operate", "presence"] }, runtime.clock.now());
    await statusIs(await asks("arm-0"), "completed");
    expect(told()).toContain("nothing is moved from afar where nobody is known to be");
    expect(desk.called()).toEqual([]);

    await tells({ action: "sensor", kind: "button.pressed", eventId: "p1", data: { button: "here" }, source: "pi" });
    const chat = await asks("arm-1");
    await statusIs(chat, "waiting");
    await approves(chat, "once");
    await waitFor(() => desk.called().length === 1);
    const [first] = desk.called();
    expect(first).toMatchObject({ tool: "reach", part: "pi" });
    await tells({ action: "accept", id: first?.id });
    const cancelled: string[] = [];
    desk.client.onEvent(({ event }) => {
      const { kind, id } = event as { readonly kind: string; readonly id?: string };
      if (kind === "device.cancel") cancelled.push(id ?? "");
    });
    expect(await terminal.ask("cancel", { taskId: chat, reason: "not now", operator: "operator" })).toMatchObject({ ok: true });
    await waitFor(() => cancelled.length > 0);
    expect(cancelled).toEqual([first?.id]);
    await tells({ action: "result", id: first?.id, outcome: "stopped", reason: "person" });

    // Its connection goes as it moves: what became of that is not known, and it is not sent again to the next.
    const next = await asks("arm-2");
    await statusIs(next, "waiting");
    await approves(next, "once");
    await waitFor(() => desk.called().length === 2);
    desk.client.close();
    await statusIs(next, "completed");
    expect(told()).toContain("unknown");
    const again = await programOf(directory, "desk");
    await again.client.request(
      "device",
      { action: "sensor", kind: "button.pressed", eventId: "p2", data: { button: "here" } } as never,
      "p2",
    );
    expect(again.called()).toEqual([]);
  }, 40_000);

  /** The desk's arm reaches for a chat, once somebody pressed the button there and that chat's person let it. */
  async function reaching(made: Awaited<ReturnType<typeof movingHome>>, begins: () => Promise<string>) {
    const { repositories, statusIs, approves, desk, tells } = made;
    const reaches = () => desk.called().filter(({ tool }) => tool === "reach");
    const before = reaches().length;
    await tells({ action: "sensor", kind: "button.pressed", eventId: `here-${String(before)}`, data: { button: "here" }, source: "pi" });
    const chat = await begins();
    await statusIs(chat, "waiting");
    expect((await repositories.approvals.listForTask(chat)).length).toBeGreaterThan(0);
    await approves(chat, "once");
    await waitFor(() => reaches().length === before + 1);
    const { id = "" } = reaches().at(-1) ?? {};
    await tells({ action: "accept", id });
    return { chat, id };
  }
  /** Which calls the desk was told to leave, and its answer to each `stop` it is told. */
  function obeys({ desk, tells }: Awaited<ReturnType<typeof movingHome>>): string[] {
    const left: string[] = [];
    desk.client.onEvent(({ event }) => {
      const { kind, id = "", tool } = event as { readonly kind: string; readonly id?: string; readonly tool?: string };
      if (kind === "device.cancel") left.push(id);
      if (kind === "device.cancel" || tool === "stop")
        void tells({ action: "result", id, outcome: tool === "stop" ? "done" : "stopped" }).catch(() => undefined);
    });
    return left;
  }
  const LETS = ["see", "read", "operate", "presence"] as const;

  it("ends it whoever asked, as somebody there lifts it, talks to it or stops it, and says how it ended", async () => {
    const made = await movingHome(
      () => ({ device: "desk", tool: "reach", input: {} }),
      manifestOf({
        ...ARM,
        capabilities: { ...ARM.capabilities, inputs: ["here", "red"].map((id) => ({ id })) },
        events: [{ id: "lifted", kind: "motion.pickup" }],
      }),
    );
    const { repositories, runtime, requests, asks, statusIs, terminal, tells } = made;
    await repositories.permits.set({ holder: { kind: "person", id: "operator" }, device: "desk", can: [...LETS] }, runtime.clock.now());
    const rule = { when: { kind: "button.pressed", button: "red" }, does: { do: "stop", device: "desk" } };
    expect(await terminal.ask("hardware", { action: "add-rule", id: "desk", rule })).toMatchObject({ ok: true });
    const left = obeys(made);
    const ways = [
      { action: "sensor", kind: "motion.pickup", eventId: "up", source: "pi" },
      { action: "sensor", kind: "button.pressed", eventId: "red", data: { button: "red" }, source: "pi" },
      // Answered with no model: whoever says it is there, and talks to it, all the same.
      { action: "utterance", text: "what time is it?", utteranceId: "u1" },
      { action: "utterance", text: "stop", utteranceId: "u2" },
      { action: "interrupt", speechMs: 900, transcript: "no, wait a moment" },
      { action: "utterance", text: "what are you doing?", utteranceId: "u3" },
    ];
    for (const [at, how] of ways.entries()) {
      const { chat, id } = await reaching(made, async () => await asks(`arm-${String(at)}`));
      expect(await tells(how), JSON.stringify(how)).toMatchObject({ ok: true });
      await waitFor(() => left.includes(id));
      await statusIs(chat, "completed");
      // Whoever talks to it has a turn of its own beside.
      expect(JSON.stringify(requests.findLast(({ runId }) => runId === chat))).toContain("It was stopped before its end.");
    }
  }, 60_000);

  it("shows that it is about to move where its speaker is not there, before it moves", async () => {
    const nods: MadeTool = { name: "nod", description: "Nods.", exec: { class: "gesture", maxMs: 5_000, cancel: true } };
    const shows = {
      ...{ catalog: ["card.message"], face: "none", width: 128, height: 64, shape: "rect", color: "mono" },
      ...{ update: "fast", pointer: "none", buttons: 0, text: { scripts: ["latin"], lines: 5, columns: 21 } },
    };
    const { asks, statusIs, approves, desk, tells } = await movingHome(
      () => ({ device: "desk", tool: "nod", input: {} }),
      manifestOf({
        ...ARM,
        capabilities: { speaks: SPEAKS, shows, moves: { kind: "head", goals: [] } },
        tools: [nods],
      }),
    );
    const chat = await asks("nod");
    await statusIs(chat, "waiting");
    await approves(chat, "once");
    await waitFor(() => desk.said().length === 1);
    await tells({ action: "accept", id: desk.said()[0]?.id, refused: "not_ready" });
    await waitFor(() => desk.shown().length === 1);
    expect(desk.shown()[0]).toMatchObject({ text: "Careful, please. I am about to move." });
    expect(desk.called()).toEqual([]);
    await tells({ action: "result", id: desk.shown()[0]?.id, outcome: "done" });
    await waitFor(() => desk.called().length === 1);
    await tells({ action: "result", id: desk.called()[0]?.id, outcome: "done" });
    await statusIs(chat, "completed");
  }, 40_000);

  it("ends it as somebody stops, or talks over, the device whose chat had it done in another room", async () => {
    const made = await movingHome(() => ({ device: "desk", tool: "reach", input: {} }), manifestOf(ARM));
    const { directory, repositories, runtime, requests, desk } = made;
    await repositories.permits.set({ holder: { kind: "device", id: "hall" }, device: "desk", can: [...LETS] }, runtime.clock.now());
    const hall = await programOf(directory, "hall");
    let sent = 0;
    const saysThere = async (payload: object) => await hall.client.request("device", payload as never, `hall-${String((sent += 1))}`);
    const left = obeys(made);
    for (const [at, how] of [
      { action: "utterance", text: "stop", utteranceId: "stop" },
      { action: "interrupt", speechMs: 900, transcript: "no, wait a moment" },
    ].entries()) {
      const before = requests.length;
      const { id } = await reaching(made, async () => {
        await saysThere({ action: "utterance", text: `Have the desk reach out, number ${String(at)}`, utteranceId: `do-${String(at)}` });
        await waitFor(() => requests.length > before);
        return requests.at(-1)?.runId ?? "";
      });
      expect(await saysThere(how)).toMatchObject({ ok: true });
      await waitFor(() => left.includes(id));
      // The desk itself was told nothing else: nobody stopped it there.
      expect(desk.called().map(({ tool }) => tool)).not.toContain("stop");
      await waitFor(() => !runtime.abortRegistry.has(requests.at(-1)?.runId ?? ""));
    }
  }, 60_000);
});
