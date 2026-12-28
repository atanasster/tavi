import { type ChildProcess, spawn } from "node:child_process";
import { createInterface } from "node:readline";

import { createFixtureModel } from "@tavi/test-support/fakes";
import { temporaryDirectories, waitFor } from "@tavi/test-support";
import { afterEach, describe, expect, it } from "vitest";

import { connectToDevice } from "../../src/features/device/endpoint-client.js";
import { deviceDirectoryOf } from "../../src/features/device/folder.js";
import type { PriceReader } from "../../src/features/prices/finnhub.js";
import type { WeatherReader } from "../../src/features/weather/open-meteo.js";
import { hubOwner } from "../support/hub-owner.js";

/**
 * tavi's own screen program (the repository tavi-display) with a real owner, both as they are: only where the readings are from is made up. It runs where
 * `TAVI_DISPLAY_PROGRAM` says where that program was built.
 */
const PROGRAM = process.env["TAVI_DISPLAY_PROGRAM"];

const directories = temporaryDirectories({ prefix: "tavi-screen-program-" });
const running: (() => unknown)[] = [];
afterEach(async () => {
  for (const undo of running.splice(0).reverse()) await undo();
  directories.cleanup();
});

const asks = (tool: string, input: object, name: string) => [
  { text: "", toolCalls: [{ id: `ask-${name}`, name: tool, input }] },
  { text: `${name} is up.` },
];
const priced = (name: string) => asks("prices.quote", { name }, name);
const weathered = (place: string) => asks("weather.forecast", { place }, place);

const QUARTER = 900;
/** Readings that nobody else made, and what was read. */
function sources() {
  const reads: string[] = [];
  const prices: PriceReader = {
    configured: async () => true,
    find: async (name) => ({ symbol: name.toUpperCase(), title: name }),
    quote: async (what) => {
      reads.push(what.title);
      return { ...what, price: 273.4, changePercent: -1.2, at: new Date().toISOString(), market: "open" };
    },
  };
  const weather: WeatherReader = {
    find: async (name) => ({ key: name, title: name, name }),
    names: () => [],
    forecast: async (place) => {
      reads.push(place);
      const now = Math.floor(Date.now() / 1000 / QUARTER) * QUARTER;
      const hour = Math.floor(now / 3600) * 3600;
      return {
        at: now,
        now: { t: 8, sky: "rain", day: true, wind: 11, wet: 0.4 },
        hours: Array.from({ length: 24 }, (_, i) => ({
          at: hour + i * 3600,
          t: 8 - (i % 6),
          sky: "rain" as const,
          day: i < 8,
          wet: 0.4,
          chance: 80,
        })),
        days: Array.from({ length: 7 }, (_, i) => ({
          at: hour + i * 86_400,
          sky: "rain" as const,
          low: 3,
          high: 9,
          chance: 80,
          rise: hour,
          set: hour + 30_000,
        })),
        zone: "Europe/Sofia",
      };
    },
  };
  return { reads, prices, weather };
}

interface Shown {
  readonly shown: boolean;
  readonly up: number;
  readonly pages: readonly {
    readonly name?: string;
    readonly on: readonly { readonly title: string; readonly says: string; readonly lit: boolean }[];
  }[];
}

/** The program on the device of `folder`, with a person at it. */
function program(folder: string) {
  const child: ChildProcess = spawn(
    PROGRAM ?? "",
    ["--headless", "--person", "--keeps-pages", "--width", "1280", "--height", "720", "--width-mm", "110", "--device-dir", folder],
    { stdio: ["pipe", "pipe", "pipe"] },
  );
  running.push(() => child.kill());
  const noise: string[] = [];
  child.stderr?.on("data", (text: Buffer) => void noise.push(text.toString()));
  const waiting: ((shown: Shown) => void)[] = [];
  createInterface({ input: child.stdout ?? process.stdin }).on("line", (line) => {
    if (line.startsWith("pages: ")) waiting.shift()?.(JSON.parse(line.slice("pages: ".length)) as Shown);
  });
  const says = (line: string) => void child.stdin?.write(`${line}\n`);
  const pages = async (): Promise<Shown> =>
    await new Promise((resolve) => {
      waiting.push(resolve);
      says("pages");
    });
  const titles = async () => (await pages()).pages.map(({ on }) => on.map(({ title }) => title).join("+")).join(" ");
  const has = async (wanted: string) => {
    let is = "";
    await waitFor(async () => {
      is = await titles();
      return is === wanted;
    }, 10_000).catch(() => expect(is).toBe(wanted));
  };
  return {
    says,
    pages,
    has,
    noise,
    attached: async () => await waitFor(() => noise.join("").includes("attached on")),
    stop: () => child.kill(),
  };
}

describe.skipIf(PROGRAM === undefined)("tavi-display with its owner", () => {
  it("has Sofia, London, a new page and three prices, reads only the page that is up, and has them all after a restart", {
    timeout: 90_000,
  }, async () => {
    const directory = directories.create();
    const { reads, prices, weather } = sources();
    const model = () =>
      createFixtureModel({
        turns: [...weathered("Sofia"), ...weathered("London"), ...priced("Bitcoin"), ...priced("Apple"), ...priced("Tesla")],
      });
    const owner = await hubOwner(directory, running, model(), { deviceProfile: true }, prices, weather);
    const folder = deviceDirectoryOf({ dataDirectory: directory });
    const person = await connectToDevice(folder);
    running.push(() => person.close());
    let said = 0;
    const hears = async (text: string) => {
      const utteranceId = `u${String((said += 1))}`;
      return await person.request("device", { action: "utterance", text, utteranceId } as never, utteranceId);
    };

    const screen = program(folder);
    await screen.attached();
    await hears("What is the weather in Sofia?");
    await screen.has("Sofia");
    await hears("And in London?");
    await screen.has("Sofia+London");
    expect((await screen.pages()).up).toBe(1);
    await hears("New page");
    await hears("What does Bitcoin cost?");
    await screen.has("Sofia+London Bitcoin");
    await hears("And Apple?");
    await hears("And Tesla?");
    await screen.has("Sofia+London Bitcoin+Apple+Tesla");
    const shown = await screen.pages();
    expect(shown.up).toBe(2);
    expect(shown.pages[1]?.on[0]?.says).toContain("$273.40");
    expect(await hears("Call this page Money")).toMatchObject({ ok: true });
    await waitFor(async () => (await screen.pages()).pages[1]?.name === "Money");

    // The owner starts again under a screen that stays, and one that starts again has the same.
    await owner.stop();
    await hubOwner(directory, running, model(), { deviceProfile: true }, prices, weather);
    await screen.has("Sofia+London Bitcoin+Apple+Tesla");
    screen.stop();
    const again = program(folder);
    await again.attached();
    await again.has("Sofia+London Bitcoin+Apple+Tesla");
    expect((await again.pages()).pages[1]?.name).toBe("Money");
    // Nobody asked just now: the clock is up, and nothing is read. Turned to, the weather is read, and no price.
    expect((await again.pages()).up).toBe(0);
    reads.length = 0;
    for (const line of ["down 1100 300", "move 900 300", "move 600 300", "move 200 300", "up"]) {
      again.says(line);
      await new Promise((resolve) => setTimeout(resolve, 40));
    }
    await waitFor(async () => (await again.pages()).up === 1);
    await waitFor(() => reads.length >= 2);
    await new Promise((resolve) => setTimeout(resolve, 17_000));
    expect([...new Set(reads)].sort()).toEqual(["London", "Sofia"]);
    // Nothing of what is on the pages is in what the program says of itself.
    expect([...screen.noise, ...again.noise].join("")).not.toMatch(/Sofia|Bitcoin|Money/u);
  });
});
