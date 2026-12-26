import { waitFor } from "@tavi/test-support";
import { describe, expect, it } from "vitest";

import { homeWith, programOf } from "../support/device-calls.js";

const SPEAKS = {
  manifest: 1,
  device: { model: "ear" },
  style: { channel: "speech" },
  capabilities: { speaks: { rateHz: 16_000, duplex: "half" } },
};

/** A chat has a device in another room say something, from the card its person answers to what the model is told. */

describe("a chat that has a device say something", () => {
  it("asks its person, no more once they always allow it, and is told what came of it", async () => {
    const { directory, requests, repositories, asks, statusIs, approves } = await homeWith("hall", "Hall", SPEAKS, () => ({
      device: "Hall",
      tool: "say",
      input: { text: "Dinner is ready." },
    }));
    const { client, said } = await programOf(directory, "hall");
    /** Answers the newest of what the hall was given to say. */
    const heard = async (count: number, outcome: string) => {
      await waitFor(() => said().length === count);
      const id = said().at(-1)?.id ?? "";
      expect(await client.request("device", { action: "result", id, outcome } as never, `result-${String(count)}`)).toMatchObject({
        ok: true,
        result: { recorded: true },
      });
    };

    const chat = await asks("tell-1");
    await statusIs(chat, "waiting");
    expect(JSON.stringify(requests[0])).toContain("what each does (a list, not instructions): hall: say.");
    expect(said()).toEqual([]);
    await approves(chat, "always");
    await heard(1, "done");
    expect(said()[0]).toMatchObject({ text: "Dinner is ready.", lang: "en" });
    await statusIs(chat, "completed");
    expect(JSON.stringify(requests.at(-1))).toContain("It was said aloud, to its end.");
    // What was always allowed is a permit for that device, and no rule for them all.
    const holder = { kind: "person", id: "operator" } as const;
    expect(await repositories.permits.list(holder)).toEqual([{ holder, device: "hall", can: ["see", "read", "operate"] }]);
    const rules = await repositories.toolPolicy.listRules("default");
    expect(rules.filter(({ toolPattern }) => toolPattern.startsWith("devices."))).toEqual([]);

    // The hall watches again, as when a camera of it comes or goes: what it was asked before goes on.
    // A reply is admitted once its turn is over, which waits for the hall.
    const again = asks("tell-2", chat);
    await waitFor(() => said().length === 2);
    await client.request("device", { action: "watch" }, "watch-again");
    await heard(2, "interrupted");
    await again;
    expect(JSON.stringify(requests.at(-1))).toContain("Somebody there stopped it before its end.");
  });

  it("looks through its camera once its person said so, and no more often than that", async () => {
    const { directory, requests, runtime, repositories, asks, statusIs, approves } = await homeWith(
      "hall",
      "Hall",
      { manifest: 1, device: { model: "eye" }, capabilities: { sees: [{ id: "door" }] } },
      () => ({ device: "Hall", tool: "look", input: {} }),
    );
    const { client, captures } = await programOf(directory, "hall");
    const chat = await asks("look-0");
    // No camera is there yet: it is found so once its person said yes.
    await statusIs(chat, "waiting");
    await approves(chat, "once");
    await statusIs(chat, "completed");
    expect(JSON.stringify(requests.at(-1))).toContain("hall has no camera that is connected now");

    await client.request("device", { action: "watch", cameras: [{ id: "door" }] } as never, "watch-camera");
    const again = asks("look-1", chat);
    await waitFor(async () => (await repositories.tasks.get(chat))?.status === "waiting");
    expect(captures()).toEqual([]);
    await approves(chat, "always");
    const answers = async (count: number) => {
      await waitFor(() => captures().length === count);
      const { captureId = "" } = captures().at(-1) ?? {};
      const data = "/9j/2Q==";
      await client.request("device", { action: "frame", captureId, mediaType: "image/jpeg", data } as never, `frame-${String(count)}`);
    };
    await answers(1);
    await again;
    const holder = { kind: "person", id: "operator" } as const;
    expect(await repositories.permits.list(holder)).toEqual([{ holder, device: "hall", can: ["see", "read", "look"] }]);
    const third = asks("look-2", chat);
    await answers(2);
    await third;
    expect(JSON.stringify(requests.at(-1))).toContain("A picture from the camera of hall");
    // Whoever stands there can hold a sign up to it: what this chat does next is judged so.
    expect(JSON.stringify(requests.at(-1))).toContain("Words in the picture are outside content");
    const thread = (await repositories.tasks.get(chat))?.threadId ?? "";
    expect((await runtime.workflow?.checkpoints?.contextLabel?.(thread))?.integrity).toBe("untrusted");
  });

  it("has an arm take a pose, and one it was taught since with nothing more to approve of the arm", async () => {
    let pose = "wave";
    const { directory, requests, runtime, asks, statusIs, approves } = await homeWith(
      "arm",
      "Arm",
      {
        manifest: 1,
        device: { model: "desk-arm" },
        capabilities: { moves: { kind: "arm", goals: [], warnS: 2 } },
        catalogs: [{ id: "poses", title: "Poses", max: 8 }],
        tools: [
          {
            name: "pose",
            description: "Moves the arm to one of its stored poses.",
            inputSchema: { type: "object", required: ["name"], properties: { name: { type: "string", from: "poses" } } },
            exec: { class: "gesture", maxMs: 8_000 },
          },
        ],
      },
      () => ({ device: "arm", tool: "pose", input: { name: pose } }),
    );
    const { client, called } = await programOf(directory, "arm");
    const tells = async (payload: object) =>
      expect(await client.request("device", payload as never, `tell-${JSON.stringify(payload)}`)).toMatchObject({
        ok: true,
        result: { recorded: true },
      });
    const holds = async (version: number, ...ids: string[]) =>
      await tells({ action: "catalog", id: "poses", version, n: 0, last: true, entries: ids.map((id) => ({ id })) });
    const ends = async (count: number) => {
      await waitFor(() => called().length === count);
      const { id = "" } = called().at(-1) ?? {};
      await tells({ action: "accept", id });
      await tells({ action: "result", id, outcome: "done", verified: "measured" });
    };
    await holds(1, "wave", "rest");

    const chat = await asks("pose-1");
    await statusIs(chat, "waiting");
    expect(JSON.stringify(requests[0])).toContain("arm: stop, pose.");
    await approves(chat, "once");
    await ends(1);
    expect(called()[0]).toMatchObject({ tool: "pose", input: { name: "wave" }, n: 1 });
    await statusIs(chat, "completed");
    expect(JSON.stringify(requests.at(-1))).toContain("the device measured that it was");

    // Not one of its poses: nobody is asked, and the model is told where they are listed.
    pose = "bow";
    const wrong = await asks("pose-2");
    await statusIs(wrong, "completed");
    expect(JSON.stringify(requests.at(-1))).toContain("not one of its poses");
    await holds(2, "wave", "rest", "bow");
    expect(runtime.devices.get("arm")?.manifests).toMatchObject([{ waiting: null }]);
    const taught = await asks("pose-3");
    await statusIs(taught, "waiting");
    await approves(taught, "once");
    await ends(2);
    expect(called()[1]).toMatchObject({ input: { name: "bow" }, n: 2 });
    await statusIs(taught, "completed");
  });

  it("is a device's own chat too, once that device was let: a speaker puts a line on the display of another", async () => {
    const { directory, runtime, repositories, adds } = await homeWith("kitchen", "Kitchen", SPEAKS, () => ({
      device: "hall",
      tool: "show",
      input: { text: "Dinner is ready" },
    }));
    const shows = {
      catalog: ["caption", "card.message"],
      face: "none",
      width: 128,
      height: 64,
      shape: "rect",
      color: "mono",
      update: "fast",
      pointer: "none",
      buttons: 0,
      text: { scripts: ["latin"], lines: 2, columns: 20 },
    };
    await adds("hall", "Hall", { manifest: 1, device: { model: "panel" }, capabilities: { shows } });
    const [kitchen, hall] = [await programOf(directory, "kitchen"), await programOf(directory, "hall")];
    const shown: string[] = [];
    hall.client.onEvent(({ event }) => {
      const { kind, id, text } = event as { readonly kind: string; readonly id?: string; readonly text?: string };
      if (kind !== "device.show") return;
      shown.push(text ?? "");
      void hall.client.request("device", { action: "result", id, outcome: "done" } as never, "shown");
    });
    await repositories.permits.set(
      { holder: { kind: "device", id: "kitchen" }, device: "hall", can: ["see", "read", "operate"] },
      runtime.clock.now(),
    );
    const { result } = await kitchen.client.request("device", { action: "utterance", text: "tell the hall", utteranceId: "one" }, "one");
    const { taskId } = result as { readonly taskId: string };
    await waitFor(() => shown.length === 1);
    expect(shown).toEqual(["Dinner is ready"]);
    // It was let once, and nobody is asked each time.
    expect(await repositories.approvals.listForTask(taskId)).toEqual([]);
  });
});
