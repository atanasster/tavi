import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";

import type { LinkClientWire } from "@tavi/contracts";
import { waitFor } from "@tavi/test-support";
import { createFixtureModel } from "@tavi/test-support/fakes";
import { describe, expect, it } from "vitest";

import type { WeatherReader } from "../../src/features/weather/open-meteo.js";
import { greenhouse, running } from "../support/door-home.js";
import { deviceOf } from "../support/link-board.js";
import { dialDoor, type LinkClient } from "../support/link-client.js";
import { quoted, quotedPrices } from "../support/quoted-prices.js";

/**
 * A board's own code for its pages, against a real server and its door: only in tavi-device's `scripts/pages-lane.sh`, which builds that
 * code as a program for this computer (`TAVI_PAGES_BOARD`, its `clients/tavi-ear/test/pages_board`) and runs this file.
 */
const program = process.env["TAVI_PAGES_BOARD"];

/** What it says it is: its own, beside the program. */
const manifest = (path: string): string => readFileSync(`${path}.json`, "utf8");

/** The program with a socket to the door: what comes is given to it, and what it has to say is sent. */
function emulated(path: string) {
  const child = spawn(path, ["amoled"], { stdio: ["pipe", "pipe", "inherit"] });
  running.push(() => child.kill());
  const itself = deviceOf(manifest(path));
  const shown: string[] = [];
  const said: object[] = [];
  let socket: LinkClient | undefined;
  createInterface({ input: child.stdout }).on("line", (line) => {
    if (line.startsWith("shows ")) shown.push(line.slice(6));
    else if (line.startsWith("send ")) {
      const message = JSON.parse(line.slice(5)) as LinkClientWire;
      const named = itself.client.read(message);
      if (named === "malformed") throw new Error(`the board said what is malformed: ${line}`);
      said.push(...named);
      // It writes the link's own numbers itself.
      socket?.sendRaw(message);
    } else throw new Error(`the board said: ${line}`);
  });
  let lines = 0;
  /** Does one thing at the board, and answers what it shows then. */
  const does = async (line: string): Promise<string> => {
    const at = lines;
    lines += 1;
    child.stdin.write(`${line}\n`);
    await waitFor(() => shown.length > at);
    return shown[at] ?? "";
  };
  return {
    shown,
    said,
    does,
    joins: async (port: number, root: string, hello: object): Promise<LinkClient> => {
      // Its own goes faster while the test waits for something, and a price of some minutes ago is old.
      await does(`time ${String(Math.floor(Date.now() / 1_000))}`);
      const link = await dialDoor(port, root);
      socket = link;
      link.socket.on("message", (data: Buffer, binary: boolean) => {
        const text = data.toString("utf8");
        if (!binary && /"type":"(?:welcome|pages|fill)"/u.test(text)) void does(`hub ${text}`);
      });
      link.introduce({ client: "glass", ...hello }, manifest(path));
      await waitFor(() => link.messages.some(({ type }) => type === "welcome"));
      return link;
    },
    loses: async (link: LinkClient): Promise<void> => {
      socket = undefined;
      link.socket.terminate();
      await link.closed;
      await does("gone");
    },
    /** Until it shows this, its own time going on. */
    until: async (what: string): Promise<void> => {
      await waitFor(async () => (await does("pass 500")) === what);
    },
  };
}

const foretold = (place: string) => [
  { text: "", toolCalls: [{ id: `ask-${place}`, name: "weather.forecast", input: { place } }] },
  { text: `${place} is up.` },
];
/** London, which is not in the home's zone: its hours are by its own clocks. */
const WEATHER: WeatherReader = {
  find: async (name) => ({ key: "51.51,-0.13", title: name, name }),
  names: () => [],
  forecast: async () => {
    const hour = Math.floor(Date.now() / 3_600_000) * 3_600;
    const each = (i: number) => ({ at: hour + i * 3_600, t: 11 - i, sky: "rain" as const, day: true, wet: 1, chance: 80 });
    return {
      at: Math.floor(Date.now() / 1_000),
      zone: "UTC",
      now: { t: 10.8, sky: "rain", day: true, wet: 1, wind: 12 },
      hours: Array.from({ length: 24 }, (_, i) => each(i)),
      days: Array.from({ length: 7 }, (_, i) => ({ at: hour + i * 86_400, sky: "rain" as const, low: 3, high: 12, chance: 80 })),
    };
  },
};

/** A board that was let in, with its clock up. */
async function boardOf(home: Awaited<ReturnType<typeof greenhouse>>) {
  const pair = /the code (\d{6})/.exec((await home.device("pair", "greenhouse")).out)?.[1];
  const board = emulated(program ?? "");
  const link = await board.joins(home.port, home.root, { pair });
  await board.until("clock in page:");
  return { board, link };
}

describe.skipIf(program === undefined)("a board's own pages, with a real server and its door", () => {
  it("are added, turned, removed and put back, also over a lost connection", { timeout: 60_000 }, async () => {
    const { reads, reader: prices } = quotedPrices();
    const model = createFixtureModel({ turns: [...quoted("Apple"), ...quoted("Tesla")] });
    const home = await greenhouse(model, undefined, undefined, prices);
    const { board, link } = await boardOf(home);

    // Added, each as somebody asks for it, and up with its price.
    link.send({ type: "say", id: 1, text: "What does Apple cost?" });
    await board.until("Apple in page: Apple $273.40");
    await waitFor(() => link.messages.some((one) => one.type === "said" && one["id"] === 1));
    link.send({ type: "say", id: 2, text: "And Tesla?" });
    const both = "Apple $273.40, Tesla $412.10";
    await board.until(`Tesla in page: ${both}`);

    // By voice, with no model asked: the page that is up goes, is back, and one is there when nobody is.
    const said = async (id: number, text: string): Promise<string> => {
      link.send({ type: "say", id, text });
      const parts = () => link.messages.filter((one) => one.type === "reply" && one["id"] === id);
      await waitFor(() => parts().some((one) => one["last"] === true));
      const answer = parts()
        .map((one) => one["text"])
        .join("");
      return answer;
    };
    await board.does("pass 500");
    // Its face is over the pages while somebody talks, and it is still the page of before that they mean.
    await board.does("talk 1");
    await board.does("pass 500");
    expect(await said(3, "Remove this page")).toBe("Tesla was removed.");
    await board.does("talk 0");
    await board.until("Apple in page: Apple $273.40");
    expect(await said(4, "Put it back")).toBe("Tesla is back.");
    await board.until(`Tesla in page: ${both}`);
    expect(await said(5, "Keep Apple on the screen")).toBe("Apple stays on the screen.");
    await board.until(`Apple in page: ${both}`);
    await board.does("turn 1");
    await board.until(`Tesla in page: ${both}`);

    // Turned to: the server is told, and what was just read is not read again.
    const before = reads.length;
    expect(await board.does("turn -1")).toBe(`Apple in page: ${both}`);
    await board.does("pass 500");
    expect(board.said.at(-1)).toMatchObject({ type: "seen", light: "lit", things: [expect.any(Number)] });

    // Removed and put back: the server's list says so too, and what was on it is there.
    const lists = (): number[] => link.messages.flatMap((one) => (one.type === "pages" ? [(one["pages"] as unknown[]).length] : []));
    await board.does("hold");
    expect(await board.does("press remove")).toBe("Tesla in cards: Tesla $412.10");
    await waitFor(() => lists().at(-1) === 1);
    expect(await board.does("press undo")).toBe(`Apple in cards: ${both}`);
    await waitFor(() => lists().at(-1) === 2);
    await board.until(`Apple in cards: ${both}`);
    expect(reads).toHaveLength(before);

    // The connection is lost. What is done meanwhile is so at once, and is told as it is back; and what was removed is seen no more.
    const token = link.messages.find(({ type }) => type === "paired")?.["token"];
    await board.loses(link);
    expect(await board.does("press remove")).toBe("Tesla in cards: Tesla $412.10");
    expect(await board.does("press card")).toBe("Tesla in page: Tesla $412.10");
    const from = board.shown.length;
    const again = await board.joins(home.port, home.root, { token });
    await waitFor(() => again.messages.some(({ type }) => type === "pages"));
    await board.until("Tesla in page: Tesla $412.10");
    expect(again.messages.findLast(({ type }) => type === "pages")?.["pages"]).toHaveLength(1);
    expect(board.shown.slice(from).filter((one) => one.includes("Apple"))).toEqual([]);

    // And put back over another.
    await board.loses(again);
    await board.does("hold");
    expect(await board.does("press remove")).toBe("clock in cards:");
    const third = await board.joins(home.port, home.root, { token });
    await waitFor(() => third.messages.findLast(({ type }) => type === "pages")?.["pages"]?.toString() === "");
    expect(await board.does("press undo")).toBe("Tesla in cards: Tesla $412.10");
    await waitFor(() => (third.messages.findLast(({ type }) => type === "pages")?.["pages"] as unknown[]).length === 1);
    await board.until("Tesla in cards: Tesla $412.10");
    expect(third.messages.some(({ type }) => type === "error")).toBe(false);
  });

  it("have the weather of a place somebody asks about, while no price is read", { timeout: 60_000 }, async () => {
    const { reads, reader: prices } = quotedPrices();
    const model = createFixtureModel({ turns: [...quoted("Apple"), ...foretold("London")] });
    const home = await greenhouse(model, undefined, undefined, prices, WEATHER);
    const { board, link } = await boardOf(home);
    link.send({ type: "say", id: 1, text: "What does Apple cost?" });
    await board.until("Apple in page: Apple $273.40");
    await waitFor(() => link.messages.some((one) => one.type === "said" && one["id"] === 1));
    link.send({ type: "say", id: 2, text: "And the weather in London?" });
    await board.until("London in page: Apple $273.40, London 11°");
    expect(link.messages.findLast(({ type }) => type === "fill")).toMatchObject({
      state: "live",
      weather: { line: "Rain for the next 24 hours", brief: "Rain", now: 11, low: 3, high: 12 },
    });
    expect(reads).toEqual(["Apple"]);
    expect(link.messages.some(({ type }) => type === "error")).toBe(false);
  });
});
