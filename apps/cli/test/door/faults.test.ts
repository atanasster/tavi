import {
  ATTENDED_TASK_POLICY,
  canonicalJson,
  DEVICES_READ_TOOL_ID,
  type HardwareFaults,
  type HardwareShown,
  type InvocationContext,
  type ModelOutcome,
  type ModelPort,
  type Permit,
  type ToolOfferContext,
} from "@tavi/contracts";
import { collectHeartbeatSignals } from "@tavi/agent-host/heartbeat-host";
import { sha256Hex } from "@tavi/node-kit";
import { freePort, waitFor } from "@tavi/test-support";
import { describe, expect, it, vi } from "vitest";

import { OWNER_TIME } from "../../src/features/device/device-time.js";
import { declares, deviceCommand, directories, door, joined, rootOf, running, serving } from "../support/door-home.js";
import { SAM, withSam } from "../support/household.js";
import { hubOwner, PASSWORD } from "../support/hub-owner.js";
import { listens } from "../support/link-client.js";
import { addDevices, withDevices } from "../support/named-devices.js";

/** The faults of a board that comes and goes, from a made-up board through a real door to a real owner, and what is told of them. */

const READER = canonicalJson({
  manifest: 1,
  device: { model: "car-reader" },
  capabilities: { reach: { mode: "comes" } },
  faults: [
    { id: "pending", level: "info", title: "Not confirmed yet" },
    { id: "stored", level: "warn", title: "Stored faults" },
  ],
  readings: [{ id: "car.fuel", quantity: "fuelPct", unit: "%" }],
});
/** Asks for the faults of the greenhouse once a turn, and answers with all that it was told. `asked` is what it was asked with. */
const asksForFaults = (asked: string[]): ModelPort => ({
  stream: async ({ attemptId, messages }): Promise<ModelOutcome> => {
    asked.push(JSON.stringify(messages));
    const result = messages.findLast(({ role }) => role === "tool");
    const input = { device: "greenhouse", reading: "faults" };
    return await Promise.resolve({
      ...{ status: "completed", attemptId, usage: {} },
      ...(result === undefined
        ? { text: "", toolCalls: [{ id: "call-a", name: DEVICES_READ_TOOL_ID, input }], finishReason: "tool-calls" }
        : { text: JSON.stringify(result.toolResults), toolCalls: [], finishReason: "stop" }),
    });
  },
});
/** An hour or a minute, however it is written. */
const AN_HOUR = /\d{1,2}:\d{2}|T\d{2}|\bago\b|\bmin\b/;

describe("the faults of a board, at the door of a real owner", () => {
  it("are told once each, with their time to who may read it, and by the day to a member who may hear of nothing else", {
    timeout: 90_000,
  }, async () => {
    const directory = directories.create();
    await addDevices(directory, ["greenhouse"], [], "operator");
    await withDevices(directory, async (_registry, { people }) => void (await withSam(people)));
    running.push(() => OWNER_TIME.reset());
    const asked: string[] = [];
    const { runtime, terminal, setPassword } = await hubOwner(directory, running, asksForFaults(asked));
    const port = await freePort();
    await door(directory, "on", "--listen", "127.0.0.1", "--port", String(port));
    serving(directory);
    await waitFor(async () => await listens(port));
    const device = deviceCommand(directory);
    const board = await joined({ directory, runtime, terminal, port, root: await rootOf(directory), device }, "reader", [
      { cap: "manifest", digest: sha256Hex(READER), bytes: Buffer.byteLength(READER) },
    ]);
    await declares(board, READER);
    await waitFor(async () => (await device("show", "greenhouse")).out.includes("waits for you"));

    const hardware = async (payload: object) => {
      const answer = await terminal.request("hardware", { id: "greenhouse", ...payload } as never, `ask-${String(Math.random())}`);
      if (!answer.ok) throw new Error(answer.error?.message);
      return answer.result;
    };
    const lists = async () => ((await hardware({ action: "faults" })) as HardwareFaults).lists;
    const listsRead = async () => (await lists()).flatMap(({ id, read }) => read.map(({ faults }) => [id, faults.map(({ code }) => code)]));
    const has = (list: string, codes: readonly string[], more: object = {}): void =>
      void board.send({ type: "faults", list, ageS: 0, n: 0, last: true, codes, ...more });
    /** What the heartbeat of `principalId` hears of faults now. */
    const told = async (principalId: string) => {
      const whose = { workspaceId: "default", principalId, now: runtime.clock.now(), timezone: "Europe/Sofia" };
      const { signals, errors } = await collectHeartbeatSignals(runtime.heartbeat.signals, whose);
      expect(errors).toEqual([]);
      return signals
        .filter(({ key }) => key.startsWith("devices:device:fault:"))
        .map(({ key, hash, title, data }) => ({ key, hash, title, data }));
    };
    const ask = { workspaceId: "default", runId: "chat", signal: new AbortController().signal };
    const tool = runtime.tools.get(DEVICES_READ_TOOL_ID);
    const reads = async (principalId: string, reading = "faults"): Promise<Record<string, unknown>> => {
      const context = { ...ask, principalId } as unknown as InvocationContext;
      return (await tool?.handler({ input: { device: "greenhouse", reading }, context, signal: ask.signal } as never)) as never;
    };
    const offered = async (principalId: string): Promise<boolean> =>
      (await runtime.tools.listOffered({ workspaceId: "default", principalId } as ToolOfferContext)).some(
        ({ id }) => id === DEVICES_READ_TOOL_ID,
      );
    const letSam = async (...can: Permit[]): Promise<void> => void (await hardware({ action: "permit", who: `person:${SAM}`, can }));

    // Nobody approved it yet: the door keeps the list, and gives it again as soon as somebody has.
    has("stored", []);
    expect((await device("approve", "greenhouse", "reader")).code).toBe(0);
    expect(await reads("operator")).toMatchObject({
      faults: [
        { list: "pending", status: "notReadYet" },
        { list: "stored", title: "Stored faults" },
      ],
    });
    await waitFor(async () => (await listsRead()).length === 1);
    expect(await reads("operator")).toMatchObject({ faults: [{ status: "notReadYet" }, { list: "stored", status: "none" }] });
    expect(await told("operator")).toEqual([]);

    // A person with no permit hears nothing, and no other can be given to a member.
    expect(await offered(SAM)).toBe(false);
    await expect(reads(SAM)).rejects.toThrow(/no device "greenhouse" can be reached/);
    for (const can of ["see", "read", "operate", "look", "presence", "configure"] as const)
      await expect(letSam("faults", can), can).rejects.toThrow(/no admin/);
    expect(await told(SAM)).toEqual([]);

    OWNER_TIME.advance(5 * 60_000);
    has("stored", ["P0420"]);
    has("pending", ["P0301"]);
    await waitFor(async () => (await listsRead()).flat(2).length === 4);
    const [signal, ...others] = await told("operator");
    expect(others).toEqual([]);
    expect(signal).toMatchObject({
      title: "A device has a new fault",
      data: {
        device: "greenhouse",
        list: "Stored faults",
        code: "P0420",
        readAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT\d\d:\d\d:00\.000Z$/),
      },
    });
    expect(await reads("operator")).toMatchObject({
      faults: [
        { list: "pending", status: "present", codes: ["P0301"] },
        { list: "stored", status: "present", codes: ["P0420"], asOf: expect.stringMatching(/^\d{4}-\d\d-\d\d \d\d:\d\d$/) },
      ],
    });
    expect((await device("faults", "greenhouse")).out).toMatch(/P0420, as read at /);

    // A member who may hear of the faults: the code, its list and the day, and nothing more of the device.
    expect(await told(SAM)).toEqual([]);
    await letSam("faults");
    expect(await offered(SAM)).toBe(true);
    board.send({ type: "reading", id: "car.fuel", value: 41, ageMs: 0 });
    const day = expect.stringMatching(/^\d{4}-\d\d-\d\d$/);
    const samRead = await reads(SAM, "all");
    expect(samRead).toEqual({
      device: "greenhouse",
      name: "greenhouse",
      faults: [
        { list: "pending", title: "Not confirmed yet", status: "present", codes: ["P0301"], asOf: day },
        { list: "stored", title: "Stored faults", status: "present", codes: ["P0420"], asOf: day },
      ],
      note: expect.any(String),
    });
    const samTold = await told(SAM);
    const [ofSam] = samTold;
    expect(samTold).toEqual([
      { key: ofSam?.key, hash: "0", title: signal?.title, data: { device: "greenhouse", list: "Stored faults", code: "P0420", day } },
    ]);
    expect(JSON.stringify([samRead, samTold])).not.toMatch(AN_HOUR);
    for (const reading of ["car.fuel", "battery", "presence"]) await expect(reads(SAM, reading)).rejects.toThrow(/nothing but faults/);
    const offeredToSam = (await runtime.tools.listOffered({ workspaceId: "default", principalId: SAM } as ToolOfferContext)).map(
      ({ id }) => id,
    );
    expect(offeredToSam.filter((id) => id.startsWith("devices.") || id === "reach.list")).toEqual([DEVICES_READ_TOOL_ID, "reach.list"]);

    // So it is in a turn of theirs, with the rules that hold in it, and of what is asked for them the model is told no more.
    await setPassword(PASSWORD);
    const says = async (principalId: string) =>
      (
        await runtime.workflow?.admit({
          context: { ...ask, principalId, runId: "pending-admission", caller: "test" } as never,
          operationKey: `asks-${principalId}`,
          kind: "start",
          prompt: "What is wrong with it?",
          origin: "web",
          executionPolicy: ATTENDED_TASK_POLICY,
        })
      )?.outcome;
    const answered = await says(SAM);
    expect(answered).toMatchObject({ status: "completed", finalText: expect.stringContaining("P0420") });
    expect(answered?.finalText).not.toMatch(AN_HOUR);
    expect(asked[0]).toMatch(/Devices you can read with `devices.read` .{0,90}: greenhouse reads faults\. /u);
    expect(asked.join("\n")).not.toMatch(/fuel|firstSeen|goneBy|7E8/u);

    // The same list again tells nothing new, and one from before it, or one that is cut, changes nothing.
    has("stored", ["P0420"]);
    has("stored", [], { ageS: 240 });
    has("stored", ["P0171"], { more: true });
    await waitFor(async () => (await listsRead()).flat(2).includes("P0171"));
    expect((await told("operator")).map(({ data }) => (data as { code: string }).code).sort()).toEqual(["P0171", "P0420"]);
    expect((await told("operator")).find(({ key }) => key === signal?.key)).toMatchObject({ hash: signal?.hash });

    // Only a newer whole one without it says that it is gone.
    OWNER_TIME.advance(5 * 60_000);
    has("stored", []);
    await waitFor(async () => (await told("operator")).length === 0);
    expect(await reads("operator", "stored")).toMatchObject({
      faults: [{ list: "stored", status: "none", gone: [{ code: "P0171" }, { code: "P0420" }] }],
    });
    const samAfter = await reads(SAM, "stored");
    expect(samAfter).toMatchObject({ faults: [{ list: "stored", status: "none" }] });
    expect(JSON.stringify(samAfter)).not.toMatch(/P0420|gone/);

    // Back again it is told again: its hash is another.
    OWNER_TIME.advance(5 * 60_000);
    has("stored", ["P0420"]);
    await waitFor(async () => (await told("operator")).length === 1);
    const [again] = await told("operator");
    expect(again).toMatchObject({ key: signal?.key, title: "A device has a fault again that was gone" });
    expect(again?.hash).not.toBe(signal?.hash);
    // Which a member is not told: that it was there before is what the device's page has.
    expect(await told(SAM)).toMatchObject([{ key: ofSam?.key, title: "A device has a new fault", hash: again?.hash }]);

    // What a person says of a list goes before its maker.
    expect((await device("faults", "greenhouse", "stored", "info")).out).toMatch(/nobody is told of a new one; its maker says warn/);
    expect(await told("operator")).toEqual([]);

    // A critical one has who may read the device look at once, and not a member: that would say the hour.
    const wake = vi.fn();
    vi.spyOn(runtime.heartbeat, "host").mockReturnValue({ wake } as never);
    expect((await device("faults", "greenhouse", "stored", "critical")).code).toBe(0);
    has("stored", ["P0420", "P0217"]);
    await waitFor(async () => wake.mock.calls.length > 0);
    expect(wake.mock.calls).toEqual([["default", "operator", { reason: "fault", mode: "now" }]]);
    expect((await told(SAM)).length).toBe(2);

    await letSam();
    expect(await offered(SAM)).toBe(false);
    const { permits } = (await hardware({ action: "show" })) as HardwareShown;
    expect(permits).toContainEqual({ holder: { kind: "person", id: SAM }, name: "Sam", can: [], member: true });
  });
});
