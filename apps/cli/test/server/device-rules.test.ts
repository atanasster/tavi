import { waitFor } from "@tavi/test-support";
import { describe, expect, it } from "vitest";

import { homeWith, programOf } from "../support/device-calls.js";
import { passesOn } from "../support/passing-chats.js";

/** What a device sets off by itself, over the owner's own door for each: no model has a part in it but where one is asked. */

const BOX = {
  manifest: 1,
  device: { model: "button-box" },
  style: { channel: "none" },
  capabilities: {
    inputs: [
      { id: "red", kind: "button" },
      { id: "blue", kind: "button" },
      { id: "mic", kind: "switch" },
    ],
  },
};
const NOTHING = { type: "object", properties: {} };
const ROVER = {
  manifest: 1,
  device: { model: "rover" },
  style: { channel: "speech" },
  capabilities: { moves: { kind: "base", goals: [], warnS: 1 }, speaks: { rateHz: 16_000, duplex: "half" } },
  events: [{ id: "lifted", kind: "motion.pickup" }],
  tools: [
    { name: "stop", description: "Stops the wheels.", inputSchema: NOTHING, exec: { class: "gesture", maxMs: 1_000 } },
    { name: "spin", description: "Turns on the spot.", inputSchema: NOTHING, exec: { class: "gesture", maxMs: 30_000 } },
  ],
};

async function home() {
  const made = await homeWith(
    "box",
    "Button box",
    BOX,
    () => ({}),
    (requests) => passesOn(requests),
  );
  await made.adds("rover", "Rover", ROVER);
  const { directory, terminal } = made;
  const [box, rover] = [await programOf(directory, "box"), await programOf(directory, "rover")];
  let events = 0;
  const does = async (when: object, act: object, test?: object) =>
    await terminal.ask("hardware", {
      action: "add-rule",
      id: "box",
      rule: { when, does: act, ...(test === undefined ? {} : { while: test }) },
    });
  const lasts = async (): Promise<readonly unknown[]> => {
    const { result } = await terminal.ask("hardware", { action: "rules", id: "box" });
    return (result as { readonly rules: readonly { readonly last?: { readonly end: string } }[] }).rules.map(({ last }) => last?.end);
  };
  return {
    ...made,
    box,
    rover,
    does,
    lasts,
    press: async (button: string, eventId = `e${String((events += 1))}`) =>
      await box.client.request(
        "device",
        { action: "sensor", kind: "button.pressed", eventId, data: { button } } as never,
        `press-${String((events += 1))}`,
      ),
    /** The rover ends what it was called to do. */
    ends: async (tool: string) => {
      await waitFor(() => rover.called().some((one) => one.tool === tool));
      const { id = "" } = rover.called().findLast((one) => one.tool === tool) ?? {};
      await rover.client.request("device", { action: "result", id, outcome: "done" } as never, `end-${id}`);
    },
  };
}

describe("a rule of a device", () => {
  it("stops a mover from the button box, with no model asked and whatever it is doing", async () => {
    const { requests, rover, does, press, ends, lasts, repositories } = await home();
    expect(await does({ kind: "button.pressed", button: "red" }, { do: "stop", device: "rover" })).toMatchObject({
      ok: true,
      result: { rules: [{ inForce: true, names: { rover: "Rover" } }] },
    });
    await does({ kind: "button.pressed", button: "blue" }, { do: "call", device: "rover", tool: "spin" });
    const ended: string[] = [];
    rover.client.onEvent(({ event }) => {
      const { kind } = event as { readonly kind: string };
      if (kind === "device.cancel" || kind === "device.effect") ended.push(kind);
    });

    await press("blue");
    await waitFor(() => rover.called().length === 1);
    expect(rover.called()[0]).toMatchObject({ tool: "spin", input: {} });
    await press("red");
    await ends("stop");
    // What it was doing is taken back, what it says is cut, and its own stop is called.
    await waitFor(async () => (await lasts()).every((one) => one !== undefined));
    expect(rover.called().map(({ tool }) => tool)).toEqual(["spin", "stop"]);
    expect(ended.toSorted()).toEqual(["device.cancel", "device.effect"]);
    expect(await lasts()).toEqual(["done", "could-not"]);
    expect(requests).toEqual([]);
    expect(await repositories.permits.list({ kind: "device", id: "box" }), "it lets no chat do anything").toEqual([]);
  });

  it("is set off once by a press that is told twice, and by none that no rule waits for", async () => {
    const { rover, does, press, ends } = await home();
    await does({ kind: "button.pressed", button: "blue" }, { do: "call", device: "rover", tool: "spin" });
    await press("red");
    await press("blue", "same");
    await press("blue", "same");
    await ends("spin");
    await press("blue", "another");
    await waitFor(() => rover.called().length === 2);
  });

  it("tells another device's chat, which answers aloud there, and a chat of its person's, which reads it at its next turn", async () => {
    const { requests, runtime, repositories, rover, does, press, asks, lasts } = await home();
    const garden = await asks("one", undefined, "hello");
    await repositories.chatReach.name({ taskId: garden, handle: "garden" }, runtime.clock.now());
    // Its own chat says nothing and shows nothing: it is not asked, and what it tells is told from it all the same.
    expect(await does({ kind: "button.pressed", button: "blue" }, { do: "tell", to: "garden", words: "The bell rang" })).toMatchObject({
      ok: true,
    });
    await does({ kind: "button.pressed", button: "red" }, { do: "tell", to: "rover", words: "how many beans?" });
    const before = requests.length;
    await press("blue");
    await waitFor(async () => (await repositories.agentMailbox.listPending(garden, 10)).length === 1);
    expect(await repositories.agentMailbox.listPending(garden, 10)).toMatchObject([
      {
        content: "The bell rang",
        label: { integrity: "untrusted" },
        chat: { handle: "box", origin: { kind: "device", id: "box" } },
      },
    ]);
    expect(requests).toHaveLength(before);
    await press("red");
    await waitFor(() => rover.said().length === 1);
    expect(rover.said()[0]?.text).toBe("Forty beans.");
    expect(await lasts()).toEqual(["done", "done"]);
  });

  it("is stopped by a press however much its board says, and does nothing else while that is muted", async () => {
    const { box, rover, does, press, ends, lasts } = await home();
    await does({ kind: "button.pressed", button: "red" }, { do: "stop", device: "rover" });
    await does({ kind: "button.pressed", button: "blue" }, { do: "call", device: "rover", tool: "spin" });
    await box.client.request("device", { action: "sensor", kind: "mute.on", eventId: "muted" } as never, "muted");
    for (let at = 0; at < 60; at += 1) await press("blue");
    expect(await press("red")).toMatchObject({ result: { kind: "ignored", reason: "flooded" } });
    await ends("stop");
    await waitFor(async () => (await lasts())[0] === "done");
    expect(rover.called().map(({ tool }) => tool)).toEqual(["stop"]);
  });

  it("asks its own chat what a person wrote, whose answer is said there, once", async () => {
    const { rover, terminal, repositories, asks } = await home();
    const rule = { when: { kind: "motion.pickup" }, does: { do: "ask", words: "how many beans?" } };
    expect(await terminal.ask("hardware", { action: "add-rule", id: "rover", rule })).toMatchObject({ ok: true });
    const lifted = { action: "sensor", kind: "motion.pickup", eventId: "lifted" };
    await rover.client.request("device", lifted as never, "lifted");
    await waitFor(() => rover.said().length === 1);
    expect(rover.said()[0]?.text).toBe("Forty beans.");
    const [chat] = await repositories.tasks.list(10);
    expect(chat).toMatchObject({ title: "Rover" });
    // What somebody asks there next is answered to them.
    await asks("next", chat?.taskId, "how many beans?", chat?.principalId);
    expect(rover.said()).toHaveLength(1);
  });
});
