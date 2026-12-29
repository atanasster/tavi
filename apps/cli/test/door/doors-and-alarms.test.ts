import { canonicalJson, HardwareWatchesSchema, type HardwarePayload, type HardwareShown } from "@tavi/contracts";
import { sha256Hex } from "@tavi/node-kit";
import { capture, delay, freePort, waitFor } from "@tavi/test-support";
import { afterEach, describe, expect, it, vi } from "vitest";

import { OWNER_TIME } from "../../src/features/device/device-time.js";
import { loadedSensorHub } from "../../src/features/device/sensors.js";
import { EXIT, main } from "../../src/main.js";
import { deviceCommand, directories, door, running, serving } from "../support/door-home.js";
import { hubOwner, type HubOwner } from "../support/hub-owner.js";
import { dialDoor, listens, type LinkClient } from "../support/link-client.js";
import { addDevices } from "../support/named-devices.js";

/** Two boards as they are on the network, from the code that lets each in to what the home is told of its door and its leak. */

const MINUTE = 60_000;
/** Well before the door tries again by itself what the owner refused. */
const SOON_MS = 2_500;
/** A contact on a board that is always there, and a leak sensor on one that wakes once in an hour. */
const HATCH = canonicalJson({ manifest: 1, device: { model: "reed" }, events: [{ id: "reed", kind: "contact.door" }] });
const WET = canonicalJson({
  manifest: 1,
  device: { model: "wet-foot" },
  capabilities: { reach: { mode: "sleeps", wakes: { everyS: 3_600 } } },
  events: [{ id: "floor", kind: "safety.water" }],
});

afterEach(() => OWNER_TIME.reset());

/** A board that keeps the token it was given, and says how its one sensor is. */
function board(port: number, root: string, client: string, manifest: string, sensor: string) {
  let link: LinkClient | undefined;
  let token: string | undefined;
  return {
    connects: async (pair?: string): Promise<void> => {
      const claim = { type: "cap", cap: "manifest", digest: sha256Hex(manifest), bytes: Buffer.byteLength(manifest) };
      const dial = async (): Promise<LinkClient> => {
        const dialled = await dialDoor(port, root);
        let isGone = false;
        void dialled.closed.then(() => (isGone = true));
        dialled.send({
          type: "hello",
          link: 1,
          client,
          class: "W",
          board: "test",
          caps: 1,
          ...(token === undefined ? { pair } : { token }),
        });
        dialled.send(claim);
        const isIn = (): boolean => dialled.messages.some(({ type }) => type === "welcome");
        await waitFor(() => isIn() || isGone);
        // As a board does: the door lets nobody in while it looks for an owner that begins anew.
        return isIn() ? dialled : await dial();
      };
      const now = await dial();
      link = now;
      token ??= now.messages.find(({ type }) => type === "paired")?.["token"] as string;
      if (pair === undefined) return;
      await waitFor(() => now.messages.some(({ type }) => type === "want"));
      now.send({ type: "manifest", n: 0, text: manifest, last: true });
    },
    says: (on: boolean): void => link?.send({ type: "event", id: sensor, ageMs: 0, data: { on } }),
    /** Its plug is pulled, or it sleeps. */
    goes: async (): Promise<void> => {
      link?.socket.terminate();
      await link?.closed;
    },
  };
}

async function home() {
  const directory = directories.create();
  await addDevices(directory, [
    ["cellar", "Cellar"],
    ["balcony", "Balcony"],
  ]);
  let owner: HubOwner = await hubOwner(directory, running);
  const port = await freePort();
  await door(directory, "on", "--listen", "127.0.0.1", "--port", String(port));
  serving(directory);
  await waitFor(async () => await listens(port));
  const root = (await door(directory, "root")).out;
  const device = deviceCommand(directory);
  const hardware = async (payload: HardwarePayload): Promise<unknown> => {
    const answer = await owner.terminal.request("hardware", payload as never, `ask-${crypto.randomUUID()}`);
    if (!answer.ok) throw new Error(answer.error?.message);
    return answer.result;
  };
  const shown = async (id: string) => (await hardware({ action: "show", id })) as HardwareShown;
  return {
    port,
    root,
    device,
    hardware,
    /** Lets `one` in by a code and approves what it says it is, as a person does; `first` is what the board says and does meanwhile. */
    letIn: async (id: string, one: ReturnType<typeof board>, first?: () => Promise<void> | void): Promise<void> => {
      await one.connects(/the code (\d{6})/.exec((await device("pair", id)).out)?.[1]);
      await waitFor(async () => (await shown(id)).reviews.length === 1);
      await first?.();
      const review = (await shown(id)).reviews[0];
      await hardware({ action: "approve", id, board: review?.board ?? undefined, digest: review?.digest ?? "" } as HardwarePayload);
    },
    watch: async (id: string) => HardwareWatchesSchema.parse(await hardware({ action: "watches", id })).watches[0],
    line: () => loadedSensorHub(owner.runtime)?.digest(),
    /** All that a chat is told as it asks how the home is. */
    snapshot: async () => JSON.stringify(await owner.runtime.tools.get("sensors.snapshot")?.handler({ input: {} } as never)),
    heartbeat: () => vi.spyOn(owner.runtime.heartbeat, "alarmSounded"),
    sensor: async (...args: string[]) => {
      const io = capture();
      expect(await main(["sensor", ...args, "--data-dir", directory], { io: io.io })).toBe(EXIT.ok);
      return io.out();
    },
    restarts: async (): Promise<void> => {
      await owner.stop();
      owner = await hubOwner(directory, running);
    },
  };
}

describe("a board with a contact and a board with a leak sensor", () => {
  it("are known as soon as each is approved, by what each said before, and by nothing until then", { timeout: 60_000 }, async () => {
    const at = await home();
    const hatch = board(at.port, at.root, "reed", HATCH, "reed");
    const wet = board(at.port, at.root, "wet-foot", WET, "floor");
    /** Says it as a board does that was just let in, and only then: the owner has refused it by the time a person looks. */
    const once = (one: ReturnType<typeof board>, id: string, on: boolean) => async (): Promise<void> => {
      one.says(on);
      await delay(1_000);
      expect(await at.watch(id)).toBeUndefined();
      expect(at.line()).toBeUndefined();
    };
    await at.letIn("balcony", hatch, once(hatch, "balcony", false));
    await waitFor(async () => (await at.watch("balcony"))?.said?.on === false, SOON_MS);
    expect(await at.watch("balcony")).toMatchObject({ is: "door", said: { on: false, lost: false } });
    await at.letIn("cellar", wet, once(wet, "cellar", true));
    await waitFor(async () => (await at.watch("cellar"))?.said?.on === true, SOON_MS);
    await waitFor(() => at.line() === "Sounding: a water leak alarm.");
  });

  it("are let in, placed and told of, through a leak, a pulled plug, a sleep and a restart", { timeout: 60_000 }, async () => {
    const at = await home();
    const { port, root, watch, line, snapshot } = at;
    const hatch = board(port, root, "reed", HATCH, "reed");
    const wet = board(port, root, "wet-foot", WET, "floor");
    await at.letIn("balcony", hatch);
    await at.letIn("cellar", wet);
    // Neither has said a word, so neither is closed nor dry.
    await waitFor(async () => (await watch("cellar")) !== undefined && (await watch("balcony")) !== undefined);
    expect(await watch("cellar")).toMatchObject({ is: "water" });
    expect((await watch("cellar"))?.said).toBeUndefined();

    // One is placed on its page, the other from a terminal.
    await at.hardware({ action: "place", id: "balcony", board: "reed", sensor: "reed", room: "Kitchen", name: "Balcony door" });
    await at.sensor("place", "cellar/wet-foot/floor", "--is", "water", "--room", "Kitchen", "--name", "Under the sink");

    hatch.says(false);
    wet.says(false);
    await waitFor(async () => (await watch("cellar"))?.said?.on === false && (await watch("balcony"))?.said?.on === false);
    expect(await watch("balcony")).toMatchObject({ is: "door", name: "Balcony door", room: "Kitchen", said: { lost: false } });
    expect(await watch("cellar")).toMatchObject({ is: "water", name: "Under the sink", room: "Kitchen", said: { lost: false } });
    expect(line()).toBeUndefined();

    hatch.says(true);
    await waitFor(() => line() === "A door or window is open.");
    hatch.says(false);
    await waitFor(() => line() === undefined);

    // A leak, whose board loses its power while it sounds: long after it would not be heard, it is an alarm still.
    const woken = at.heartbeat();
    wet.says(true);
    await waitFor(() => line() === "Sounding: a water leak alarm.");
    await waitFor(() => woken.mock.calls.length === 1);
    await wet.goes();
    OWNER_TIME.advance(3 * 60 * MINUTE);
    await waitFor(async () => (await watch("cellar"))?.said?.lost === true);
    expect((await watch("cellar"))?.said?.on).toBe(true);
    expect(line()).toContain("Sounding: a water leak alarm.");
    // The contact's board is connected all this time. That alone says nothing of its door.
    expect((await watch("balcony"))?.said).toMatchObject({ on: false, lost: true });
    expect(await snapshot()).toMatch(/"notHeard":\[.*door or window/u);
    // It is not taken out by a slip meanwhile.
    expect(await at.device("remove", "cellar")).toMatchObject({
      code: EXIT.usage,
      err: expect.stringContaining("Under the sink") as string,
    });
    await wet.connects();
    wet.says(false);
    await waitFor(async () => (await watch("cellar"))?.said?.on === false);
    expect(await watch("cellar")).toMatchObject({ said: { on: false, lost: false } });
    expect(line()).toBeUndefined();

    // It sleeps for as long as it said it does, and it is dry; it misses two of its times, and nobody knows.
    await wet.goes();
    OWNER_TIME.advance(61 * MINUTE);
    expect((await watch("cellar"))?.said).toMatchObject({ on: false, lost: false });
    OWNER_TIME.advance(65 * MINUTE);
    expect((await watch("cellar"))?.said).toMatchObject({ on: false, lost: true });

    // An alarm that sounds is told to an owner that begins anew: the door has its board still, which says nothing new.
    await wet.connects();
    wet.says(true);
    await waitFor(() => line() === "Sounding: a water leak alarm.");
    await at.restarts();
    await waitFor(() => line() === "Sounding: a water leak alarm.");

    // With the boards away as it restarts nobody was heard yet, wherever it was placed, until each speaks.
    await Promise.all([wet.goes(), hatch.goes()]);
    await at.restarts();
    for (const [id, name] of [
      ["cellar", "Under the sink"],
      ["balcony", "Balcony door"],
    ] as const) {
      expect(await watch(id)).toMatchObject({ name, room: "Kitchen" });
      expect((await watch(id))?.said).toBeUndefined();
    }
    expect(line()).toBeUndefined();
    await waitFor(async () =>
      /"notHeard":\[.*leak sensor.*door or window|"notHeard":\[.*door or window.*leak sensor/u.test(await snapshot()),
    );
    await wet.connects();
    await hatch.connects();
    // That a board is back says nothing of its sensor.
    expect((await watch("balcony"))?.said).toBeUndefined();
    wet.says(true);
    hatch.says(false);
    await waitFor(() => line() === "Sounding: a water leak alarm.");
    expect(await watch("cellar")).toMatchObject({ name: "Under the sink", room: "Kitchen", said: { on: true, lost: false } });
    wet.says(false);
    await waitFor(() => line() === undefined);
    await waitFor(async () => (await watch("balcony"))?.said?.on === false);
  });
});
