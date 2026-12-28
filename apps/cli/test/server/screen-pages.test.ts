import { canonicalJson, type ClientEvent, type DisplayCapabilities } from "@tavi/contracts";
import { createFixtureModel } from "@tavi/test-support/fakes";
import { sha256Hex } from "@tavi/node-kit";
import { capture, temporaryDirectories, waitFor } from "@tavi/test-support";
import { afterEach, describe, expect, it } from "vitest";

import { connectToDevice } from "../../src/features/device/endpoint-client.js";
import { deviceDirectoryOf } from "../../src/features/device/folder.js";
import { namedDeviceFolder } from "../../src/features/device/named.js";
import type { PriceReader } from "../../src/features/prices/finnhub.js";
import { EXIT, main } from "../../src/main.js";
import { hubOwner } from "../support/hub-owner.js";
import { addDevices } from "../support/named-devices.js";

/** A screen on its device's own socket (`device display`) has the pages that are asked for there, with a real owner: they are told to it, and it says what is looked at and what was done with them. */

const directories = temporaryDirectories({ prefix: "tavi-screen-pages-" });
const running: (() => unknown)[] = [];
afterEach(async () => {
  for (const undo of running.splice(0).reverse()) await undo();
  directories.cleanup();
});

const SCREEN = {
  catalog: ["face", "caption", "card.message", "status"],
  face: "procedural",
  width: 1280,
  height: 720,
  shape: "rect",
  color: "rgb888",
  update: "fast",
  pointer: "coarse",
  buttons: 0,
  text: { scripts: ["latin"], lines: 3, columns: 60 },
} satisfies DisplayCapabilities;

const quoted = (name: string) => [
  { text: "", toolCalls: [{ id: `ask-${name}`, name: "prices.quote", input: { name } }] },
  { text: `${name} is up.` },
];
function prices() {
  const reads: string[] = [];
  const reader: PriceReader = {
    configured: async () => true,
    find: async (name) => ({ symbol: name.toUpperCase(), title: name }),
    quote: async (what) => {
      reads.push(what.title);
      return { ...what, price: 273.4, changePercent: 1.2, at: new Date().toISOString(), market: "open" };
    },
  };
  return { reads, reader };
}

/** A renderer's connection to the device of `folder`, and what its glass has. */
async function screenOf(folder: string) {
  const client = await connectToDevice(folder, "display");
  running.push(() => client.close());
  const events: ClientEvent[] = [];
  client.onEvent(({ event }) => void events.push(event as ClientEvent));
  let asked = 0;
  const ask = async (payload: object) => await client.request("device", payload as never, `screen-${String((asked += 1))}`);
  const lists = () => events.filter((event) => event.kind === "device.pages");
  const listed = () => lists().at(-1)?.pages ?? [];
  return {
    ask,
    attach: async (more: object = {}) => await ask({ action: "display", capabilities: SCREEN, ...more }),
    lists,
    listed,
    titles: () =>
      listed()
        .map(({ on }) => on.map(({ title }) => title).join("+"))
        .join(" "),
    thing: (title: string) =>
      listed()
        .flatMap(({ on }) => on)
        .find((one) => one.title === title)?.id ?? 0,
    fills: () => events.filter((event) => event.kind === "device.fill"),
    close: () => client.close(),
  };
}
/** Whoever is at the device: its program, which hears them. */
async function heardAt(folder: string) {
  const client = await connectToDevice(folder);
  running.push(() => client.close());
  let said = 0;
  return async (text: string) => {
    const utteranceId = `u${String((said += 1))}`;
    return await client.request("device", { action: "utterance", text, utteranceId } as never, utteranceId);
  };
}

describe("the pages of a screen on its device's own socket", () => {
  it("are those of the owner's own device: asked for, moved to a new page, named, and there after a restart", {
    timeout: 60_000,
  }, async () => {
    const directory = directories.create();
    const { reads, reader } = prices();
    const model = () => createFixtureModel({ turns: [...quoted("Apple"), ...quoted("Tesla"), ...quoted("Oracle")] });
    const owner = await hubOwner(directory, running, model(), { deviceProfile: true }, reader);
    const folder = deviceDirectoryOf({ dataDirectory: directory });
    const says = await heardAt(folder);
    const screen = await screenOf(folder);
    expect(await screen.attach({ pages: 4 })).toMatchObject({ ok: true });
    // Nothing before it said what is looked at.
    expect(screen.lists()).toEqual([]);
    expect(await screen.ask({ action: "seen", things: [], light: "lit" })).toMatchObject({ ok: true });
    await waitFor(() => screen.lists().length === 1);

    await says("What does Apple cost?");
    await waitFor(() => screen.titles() === "Apple" && screen.fills().length > 0);
    expect(screen.lists().at(-1)?.go).toBe(screen.listed()[0]?.id);
    expect(screen.fills().at(-1)).toMatchObject({ fill: { id: screen.thing("Apple"), price: { value: "$273.40" } } });
    await screen.ask({ action: "seen", things: [screen.thing("Apple")], light: "lit" });

    // An empty page is up there: the next one has it to itself.
    await screen.ask({ action: "seen", things: [], light: "lit" });
    expect(await screen.ask({ action: "arrange", do: "new" })).toMatchObject({ ok: true });
    await says("And Tesla?");
    await waitFor(() => screen.titles() === "Apple Tesla");
    await screen.ask({ action: "seen", things: [screen.thing("Tesla")], light: "lit" });
    await says("And Oracle?");
    await waitFor(() => screen.titles() === "Apple Tesla+Oracle");
    await screen.ask({ action: "seen", things: [screen.thing("Tesla"), screen.thing("Oracle")], light: "lit" });
    expect(await says("Call this page Money")).toMatchObject({ ok: true, result: { text: expect.stringContaining("Money") as string } });
    await waitFor(() => screen.listed()[1]?.name === "Money");
    await screen.ask({ action: "arrange", do: "swap", thing: screen.thing("Tesla"), with: screen.thing("Oracle") });
    await waitFor(() => screen.titles() === "Apple Oracle+Tesla");
    expect(reads.filter((title) => title === "Apple")).toHaveLength(1);

    screen.close();
    await owner.stop();
    await hubOwner(directory, running, model(), { deviceProfile: true }, reader);
    const again = await screenOf(folder);
    await again.attach({ pages: 4 });
    await again.ask({ action: "seen", things: [], light: "lit" });
    await waitFor(() => again.titles() === "Apple Oracle+Tesla");
    expect(again.lists().at(-1)).toMatchObject({ pages: [{}, { name: "Money" }] });
    expect(again.lists().every(({ go }) => go === undefined)).toBe(true);
  });

  it("are a named device's own, on its board and on its screen alike, and none for a screen that has no room for them", {
    timeout: 60_000,
  }, async () => {
    const directory = directories.create();
    await addDevices(directory, ["hall"]);
    const { reader } = prices();
    const { runtime } = await hubOwner(
      directory,
      running,
      createFixtureModel({ turns: [...quoted("Apple"), ...quoted("Tesla")] }),
      undefined,
      reader,
    );
    const text = canonicalJson({
      manifest: 1,
      device: { model: "hall-panel" },
      capabilities: { speaks: { rateHz: 16_000, duplex: "half" }, shows: SCREEN },
    });
    await runtime.devices.describe("hall", null, text);
    await runtime.devices.approve("hall", null, sha256Hex(text));
    const folder = namedDeviceFolder(directory, "hall");
    const says = await heardAt(folder);
    const [wall, desk] = [await screenOf(folder), await screenOf(folder)];
    expect(await wall.attach({ pages: 6 })).toMatchObject({ ok: true });
    // The other was built before there were such pages.
    expect(await desk.attach()).toMatchObject({ ok: true });
    await wall.ask({ action: "seen", things: [], light: "lit" });
    await waitFor(() => wall.lists().length === 1);
    await says("What does Apple cost?");
    await waitFor(() => wall.titles() === "Apple");
    await wall.ask({ action: "seen", things: [wall.thing("Apple")], light: "lit" });
    expect(await says("New page")).toMatchObject({ ok: true, result: { text: expect.stringContaining("page of its own") as string } });
    await says("And Tesla?");
    await waitFor(() => wall.titles() === "Apple Tesla");
    expect(desk.lists()).toEqual([]);

    // Whoever looks after the device does the same from a terminal, and it goes nowhere on the glass.
    const tavi = async (...argv: string[]) => {
      const io = capture();
      const code = await main(["device", "pages", ...argv, "--data-dir", directory], { io: io.io });
      return { code, out: io.out(), err: io.err() };
    };
    const [apple, tesla] = wall.listed().map(({ id }) => String(id));
    if (apple === undefined || tesla === undefined) throw new Error("there are two pages");
    expect(await tavi("hall")).toMatchObject({ code: EXIT.ok, out: `${apple}  Apple\n${tesla}  Tesla\n` });
    expect(await tavi("hall", "--page", tesla, "--name", "Cars")).toMatchObject({
      code: EXIT.ok,
      out: `${apple}  Apple\n${tesla}  Cars: Tesla\n`,
    });
    await waitFor(() => wall.listed()[1]?.name === "Cars");
    expect(JSON.parse((await tavi("hall", "--remove", apple, "--format", "json")).out)).toEqual({
      pages: [{ id: Number(tesla), name: "Cars", on: [{ kind: "price", title: "Tesla" }] }],
      connected: true,
    });
    await waitFor(() => wall.titles() === "Tesla");
    expect(wall.lists().at(-1)?.go).toBeUndefined();
    expect(await tavi("hall", "--remove", apple)).toMatchObject({
      code: EXIT.unavailable,
      err: expect.stringContaining(`hall has no page ${apple}`) as string,
    });
    expect(await tavi("hall", "--page", tesla)).toMatchObject({ code: EXIT.usage });
    expect(await tavi("hall", "--remove", "Tesla")).toMatchObject({ code: EXIT.usage });
    expect(await tavi("hall", "--page", tesla, "--name", "none")).toMatchObject({ out: `${tesla}  Tesla\n` });
    expect(await says("Put it back")).toMatchObject({ ok: true });
    await waitFor(() => wall.titles().includes("Apple"));
    wall.close();
    await waitFor(async () => (await tavi("hall")).out.includes("no screen with pages connected"));
  });
});
