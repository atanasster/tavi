import { spawn } from "node:child_process";
import { Readable } from "node:stream";
import { createInterface } from "node:readline";

import { ATTENDED_TASK_POLICY, canonicalJson, deviceOfChat, type ModelOutcome, type ModelPort } from "@tavi/contracts";
import { sha256Hex } from "@tavi/node-kit";
import { capture, freePort, waitFor } from "@tavi/test-support";
import { describe, expect, it, vi } from "vitest";

import { main } from "../../src/main.js";
import { declares, greenhouse, joined, running } from "../support/door-home.js";

/**
 * A little billboard's own code, against a real server and its door: only in tavi-device's `scripts/billboard-lane.sh`, which builds
 * that code as a program (`TAVI_BILLBOARD_BOARD`, its `clients/tavi-digits/test/board.c`) and runs this file.
 */
const program = process.env["TAVI_BILLBOARD_BOARD"];

/** The board with its power on: what its lights show, and the code that is on them. */
function powered(port: number) {
  const child = spawn(program ?? "", [String(port)], { stdio: ["pipe", "pipe", "inherit"] });
  running.push(() => child.kill());
  const shown: string[] = [];
  let code: string | undefined;
  createInterface({ input: child.stdout }).on("line", (line) => {
    if (line.startsWith("shows ")) shown.push(line.slice(6));
    code = /^code (\d{8})$/u.exec(line)?.[1] ?? code;
  });
  return {
    /** Until its lights show this, now. */
    shows: async (what: string): Promise<void> => {
      await waitFor(() => shown.at(-1) === what, 20_000).catch(() => expect(shown).toContain(what));
    },
    code: async (): Promise<string> => {
      await waitFor(() => code !== undefined, 20_000);
      return code ?? "";
    },
    does: (line: string): void => void child.stdin.write(`${line}\n`),
  };
}

/** Has the device do what the last message says, once, and says what came of it. */
const does: ModelPort = {
  stream: async ({ attemptId, messages }): Promise<ModelOutcome> => {
    const base = { status: "completed", attemptId, usage: {} } as const;
    const asked = messages.findLastIndex(({ role, text }) => role === "user" && text.includes("{"));
    const done = messages.slice(asked + 1).find(({ role }) => role === "tool");
    const call = /\{.*\}/u.exec(messages[asked]?.text ?? "")?.[0];
    if (call === undefined || done !== undefined)
      return { ...base, text: `It said: ${JSON.stringify(done)}`, toolCalls: [], finishReason: "stop" };
    return {
      ...base,
      text: "",
      toolCalls: [{ id: "call-a", name: "devices.call", input: JSON.parse(call) as object }],
      finishReason: "tool-calls",
    };
  },
};

const AIR = canonicalJson({
  manifest: 1,
  device: { model: "air-one" },
  readings: [{ id: "air.temp", quantity: "temperatureC", unit: "Cel" }],
});

describe.skipIf(program === undefined)("a little billboard, with a real server and its door", () => {
  it("joins by the code on its lights, and shows what it is asked for in its chat", { timeout: 120_000 }, async () => {
    const home = await greenhouse(does);
    const { device, runtime, terminal } = home;
    const { repositories } = runtime.store.asPort();
    // A sensor in the kitchen.
    const sensor = await joined(home, "air", [
      { cap: "sensor", id: "air", family: "air", rateHz: 1 },
      { cap: "manifest", digest: sha256Hex(AIR), bytes: Buffer.byteLength(AIR) },
    ]);
    await declares(sensor, AIR);
    await waitFor(async () => (await device("show", "greenhouse")).out.includes("waits for you"));
    await device("approve", "greenhouse", "air");
    const place = ["sensor", "place", "greenhouse/air/air.temp", "--is", "temperature", "--room", "Kitchen", "--data-dir", home.directory];
    const placed = capture();
    expect([await main(place, { io: placed.io }), placed.err()]).toEqual([0, ""]);
    const warm = (value: number): void =>
      sensor.send({ type: "sensor", part: "air", ageMs: 0, reading: { type: "quantity", quantity: "temperatureC", value } });
    warm(21.4);

    // Joined by a person who reads its lights.
    const port = await freePort();
    const board = powered(port);
    const typed = vi.spyOn(process, "stdin", "get").mockReturnValue(Readable.from([`${await board.code()}\n`]) as never);
    const { code, out, err } = await device("join", `127.0.0.1:${String(port)}`);
    typed.mockRestore();
    expect([code, err]).toEqual([0, expect.any(String)]);
    const unit = /tavi device accept ([0-9a-f]{8})/u.exec(out)?.[1] ?? "";
    expect((await device("accept", unit, "--name", "Billboard")).code).toBe(0);
    // It has nothing to show yet, and its light says that it is connected.
    await board.shows("a picture, lit");

    const chats = async () => (await repositories.tasks.list(20)).filter((task) => deviceOfChat(task) === "billboard");
    await waitFor(async () => (await chats()).length === 1);
    const taskId = (await chats())[0]?.taskId ?? "";
    /** Asks for it in the device's own chat, says yes to it, and answers what the chat said. */
    let asked = 0;
    const asks = async (tool: string, input: object): Promise<string> => {
      asked += 1;
      await runtime.workflow?.admit({
        context: { workspaceId: "default", principalId: "operator", runId: taskId, caller: "test" },
        operationKey: `ask-${String(asked)}`,
        kind: "reply",
        prompt: `Do ${JSON.stringify({ device: "billboard", tool, input })}`,
        origin: "web",
        executionPolicy: ATTENDED_TASK_POLICY,
        taskId,
      });
      const before = (await repositories.tasks.get(taskId))?.finalText;
      await waitFor(async () => {
        const task = await repositories.tasks.get(taskId);
        if (task?.status === "waiting") {
          const { steps } = (await repositories.approvals.listForTask(taskId)).findLast(({ state }) => state === "pending") ?? {};
          if (steps !== undefined)
            await terminal.request(
              "approve",
              { workspaceId: "default", taskId, expectedSteps: steps, verdict: "approve" },
              crypto.randomUUID(),
            );
        }
        return task?.status === "completed" && task.finalText !== before;
      });
      return (await repositories.tasks.get(taskId))?.finalText ?? "";
    };

    // Nobody has let it see the home: it says so, and shows nothing that it was not to know.
    expect(await asks("show_reading", { room: "Kitchen", reading: "temperature" })).toContain("not ready");
    await device("shows", "billboard", "--kinds", "temperature");
    await waitFor(async () => (await asks("show_reading", { room: "Kitchen", reading: "temperature" })).includes("done"));
    await board.shows("21, lit");
    // And follows it.
    warm(24.6);
    await board.shows("25, lit");
    // A tap says it to the tenth for a moment.
    board.does("tap");
    await board.shows("24.6, lit");
    await board.shows("25, lit");

    expect(await asks("show_reading", { room: "Attic", reading: "temperature" })).toContain("it does not take that");
    await board.shows("25, lit");
    await asks("show_number", { number: 42 });
    await board.shows("42, lit");
    await asks("show_nothing", {});
    await board.shows("nothing, lit");

    // With its light off, as somebody sets it who sleeps beside it.
    expect((await device("setting", "billboard", "status_light", "false")).code).toBe(0);
    await board.shows("nothing, dark");
  });
});
