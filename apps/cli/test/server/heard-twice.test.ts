import { describe, expect, it, onTestFinished, vi } from "vitest";
import { canonicalJson, HEARD_ELSEWHERE_SINCE } from "@tavi/contracts";
import { sha256Hex } from "@tavi/node-kit";
import { waitFor } from "@tavi/test-support";

import { heardOnce } from "../../src/features/device/heard-once.js";
import { programOf } from "../support/device-calls.js";
import { homeOfTwo } from "../support/passing-chats.js";

const IGNORED = { kind: "ignored", reason: "elsewhere" };

describe("words that two devices hear", () => {
  it("are answered by the first to bring them", () => {
    vi.useFakeTimers();
    onTestFinished(() => void vi.useRealTimers());
    const { elsewhere, letGo } = heardOnce();
    let count = 0;
    const heard = (device: string, text: string, key = `k${String((count += 1))}`) => elsewhere(device, key, text);
    expect(heard("kitchen", "Turn on the lights, please.", "first")).toBe(false);
    vi.advanceTimersByTime(2_000);
    // The same words, another way of writing them, and one letter heard otherwise.
    expect(heard("hall", "turn on the light please")).toBe(true);
    // The one that brought them may bring them again: its person said it twice.
    expect(heard("kitchen", "Turn on the lights, please.")).toBe(false);
    expect(heard("hall", "What is next today?")).toBe(false);
    // Few letters must all be the same.
    expect(heard("kitchen", "yes")).toBe(false);
    expect(heard("hall", "yet")).toBe(false);
    expect(heard("hall", "Yes!")).toBe(true);
    vi.advanceTimersByTime(3_100);
    expect(heard("hall", "turn on the lights please", "hall")).toBe(false);
    // Asked again after its connection was gone a while: it is that device's still.
    expect(heard("kitchen", "Turn on the lights, please.", "first")).toBe(false);
    // The one that brought them does not answer them after all.
    expect(heard("kitchen", "turn on the lights please")).toBe(true);
    letGo("hall");
    expect(heard("kitchen", "turn on the lights please")).toBe(false);
  });

  it("are known to be one device's alone once the others have had a moment", async () => {
    vi.useFakeTimers();
    onTestFinished(() => void vi.useRealTimers());
    const { alone, elsewhere } = heardOnce();
    elsewhere("kitchen", "k1", "lights on");
    // Nobody else is there to hear them.
    expect(await alone("k1", false)).toBe(true);
    const waited = alone("k1", true);
    expect(elsewhere("hall", "h1", "lights on")).toBe(true);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await waited).toBe(false);
    elsewhere("kitchen", "k2", "what is on?");
    const quiet = alone("k2", true);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await quiet).toBe(true);
  });

  it("begin one turn, while typed words and a stop are each device's own", async () => {
    const home = await homeOfTwo();
    const { programs, repositories } = home;
    let count = 0;
    const hears = async (
      to: "kitchen" | "hall",
      text: string,
      lang?: "en",
      utteranceId = `h${String((count += 1))}`,
      more: { readonly typed?: true } = {},
    ) =>
      (
        await programs[to].client.request(
          "device",
          { action: "utterance", text, utteranceId, ...(lang === undefined ? {} : { lang }), ...more } as never,
          `ask-${String((count += 1))}`,
        )
      ).result as { readonly kind: string; readonly taskId?: string; readonly intent?: string };

    const first = await hears("kitchen", "What is next today?", "en");
    expect(first.kind).toBe("turn");
    expect(await hears("hall", "what is next today", "en", "twice")).toEqual(IGNORED);
    // Asked again after a lost connection: told the same.
    expect(await hears("hall", "what is next today", "en", "twice")).toEqual(IGNORED);
    const halls = (await repositories.tasks.list(20)).filter(({ creationOperationKey }) =>
      creationOperationKey?.startsWith("device:hall:"),
    );
    const turns = await Promise.all(halls.map(async ({ taskId }) => (await repositories.transcripts.page(taskId, { limit: 5 })).entries));
    expect(turns.flat(), "nothing was said in its chat").toEqual([]);
    // A program that does not know the reason is given nothing to say.
    const old = await programOf(home.directory, "hall", HEARD_ELSEWHERE_SINCE - 1);
    const heardByOld = { action: "utterance", text: "what is next today", utteranceId: "old", lang: "en" } as never;
    expect((await old.client.request("device", heardByOld, "ask-old")).result).toMatchObject({ kind: "intent", text: "" });
    // Typed there: that device was asked.
    const typed = await hears("hall", "What is next today?");
    expect(typed.kind).toBe("turn");
    for (const { taskId } of [first, typed])
      await waitFor(async () => ((await repositories.tasks.latestAdmission(taskId ?? ""))?.result ?? null) !== null);
    expect((await hears("kitchen", "stop", "en")).intent).toBe("stop");
    expect((await hears("hall", "stop", "en")).intent).toBe("stop");
    // Typed in a language, or a button's question: that device's own too, whoever heard it.
    expect((await hears("kitchen", "set a timer for ten minutes", "en")).intent).toBe("timer.set");
    expect((await hears("hall", "set a timer for ten minutes", "en")).kind).toBe("ignored");
    expect((await hears("hall", "set a timer for ten minutes", "en", "typed", { typed: true })).intent).toBe("timer.set");
    // Each turn says which device it was said to, by its name.
    const { entries } = await repositories.transcripts.page(typed.taskId ?? "", { limit: 5 });
    // The turn, and the timer that was answered at once.
    expect(entries.map(({ device }) => device)).toEqual(["Hall", "Hall"]);
    expect((await repositories.tasks.listAdmissions(first.taskId ?? "")).map(({ device }) => device)).toEqual(["Kitchen"]);
    // Each that hears it is to hear no more.
    for (const to of ["kitchen", "hall"] as const) expect((await hears(to, "mute yourself", "en")).intent, to).toBe("mute");
  });

  it("are nobody's to say but a device's: no program begins a turn under a device's key", async () => {
    const { terminal } = await homeOfTwo();
    const run = { prompt: "Hello", workspaceId: "local-default", principal: "operator", approval: "client", operationKey: "device:Mom:1" };
    expect(await terminal.ask("run", run)).toMatchObject({
      ok: false,
      error: { code: "INVALID_INPUT", message: expect.stringContaining("reserved prefix") as string },
    });
  });

  it("are left to the next by a device that answers in no way", async () => {
    const { programs, runtime } = await homeOfTwo();
    const mute = canonicalJson({ manifest: 1, device: { model: "speaker" }, style: { channel: "none" } });
    await runtime.devices.describe("kitchen", null, mute);
    await runtime.devices.approve("kitchen", null, sha256Hex(mute));
    const words = { action: "utterance", text: "What is next today?", lang: "en" };
    await programs.kitchen.client.request("device", { ...words, utteranceId: "k" } as never, "k");
    const { result } = await programs.hall.client.request("device", { ...words, utteranceId: "h" } as never, "h");
    expect(result).toMatchObject({ kind: "turn" });
  });
});
