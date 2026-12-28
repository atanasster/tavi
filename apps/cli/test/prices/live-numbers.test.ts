import type { DeviceLiveNumber, InvocationContext, TaskRecord } from "@tavi/contracts";
import { temporaryDirectories, waitFor } from "@tavi/test-support";
import { afterEach, describe, expect, it } from "vitest";

import { createLiveNumbers } from "../../src/features/device/live.js";
import { createReads } from "../../src/features/device/reads.js";
import type { Priced, PriceQuote, PriceReader } from "../../src/features/prices/finnhub.js";

/** The numbers a named device keeps on its screen, on a clock the test moves and prices it sets. */

const directories = temporaryDirectories({ prefix: "tavi-live-" });
afterEach(() => directories.cleanup());

const NOON = Date.parse("2026-12-23T10:00:00.000Z");
const priced = (title: string): Priced => ({ symbol: title.toUpperCase(), title });
const asking = (runId: string): InvocationContext => ({ workspaceId: "default", principalId: "operator", runId }) as InvocationContext;
const CHATS: Readonly<Record<string, Partial<TaskRecord>>> = {
  mini: { creationOperationKey: "device:mini-tavi:hello" },
  typed: { creationOperationKey: "ui:1" },
};

/** Whether something is so of this one: of all, or of those named. */
const of = (which: boolean | readonly string[], what: Priced): boolean =>
  typeof which === "boolean" ? which : which.includes(what.symbol);

function setUp(directory = directories.create()) {
  const at = {
    now: NOON,
    price: 273.4,
    fails: false as boolean | readonly string[],
    closed: false as boolean | readonly string[],
    allowed: true,
  };
  const reads: string[] = [];
  const timers = new Set<{ readonly ms: number; readonly act: () => void }>();
  const prices: PriceReader = {
    configured: async () => true,
    find: async (name) => priced(name),
    quote: async (what): Promise<PriceQuote> => {
      reads.push(what.symbol);
      if (of(at.fails, what)) throw new Error("no network");
      return {
        ...what,
        price: at.price,
        changePercent: 1.2,
        at: new Date(at.now).toISOString(),
        market: of(at.closed, what) ? "closed" : "open",
      };
    },
  };
  const live = createLiveNumbers({
    dataDirectory: directory,
    tasks: { get: async (id) => CHATS[id] as TaskRecord | undefined },
    prices,
    now: () => new Date(at.now).toISOString(),
    zoneOf: async () => "Europe/Sofia",
    ownerAllowed: () => at.allowed,
    warn: (message) => {
      throw new Error(message);
    },
    reads: createReads({
      now: () => new Date(at.now).toISOString(),
      after: (ms, act) => {
        const timer = { ms, act };
        timers.add(timer);
        return () => timers.delete(timer);
      },
    }),
  });
  const sent: (readonly DeviceLiveNumber[])[] = [];
  /** What a watch is told as it opens, when there is nothing to show. */
  const nothing: (readonly DeviceLiveNumber[])[] = [];
  const watch = () => live.watch("mini-tavi", "default", (numbers) => (sent.length + numbers.length === 0 ? nothing : sent).push(numbers));
  /** Lets the time to the next reading pass, and the reading be made; answers how long it was. */
  const next = async (): Promise<number> => {
    await waitFor(() => timers.size === 1);
    const [timer] = [...timers];
    if (timer === undefined) throw new Error("nothing is due");
    timers.delete(timer);
    at.now += timer.ms;
    timer.act();
    await new Promise((resolve) => setImmediate(resolve));
    return timer.ms;
  };
  return { at, directory, live, next, nothing, reads, sent, timers, watch };
}

describe("the numbers a named device keeps on its screen", () => {
  it("reads every fifteen seconds while the device watches, sends what changed, and reads nothing once it is gone", async () => {
    const { at, live, next, reads, sent, timers, watch } = setUp();
    const leave = watch();
    await live.follow(asking("mini"), priced("Apple"));
    await waitFor(() => sent.length === 1);
    expect(sent[0]).toEqual([
      { title: "Apple", value: "$273.40", change: "1.2%", up: true, state: "live", at: "2026-12-23T10:00:00.000Z" },
    ]);
    at.price = 274;
    expect(await next()).toBe(15_000);
    await waitFor(() => sent.length === 2);
    expect(sent[1]?.[0]?.value).toBe("$274.00");
    await waitFor(() => timers.size === 1);
    leave();
    expect(timers.size).toBe(0);
    expect(reads).toHaveLength(2);
  });

  it("says there is nothing as a watch opens, for a device that shows what it was told before", async () => {
    const { nothing, sent, timers, watch } = setUp();
    watch();
    await waitFor(() => nothing.length === 1);
    expect(sent).toHaveLength(0);
    expect(timers.size).toBe(0);
  });

  it("keeps four, the oldest giving way, and takes off the one named or all", async () => {
    const { live, sent, watch } = setUp();
    watch();
    for (const title of ["Apple", "Nvidia", "Tesla", "Bitcoin"])
      expect(await live.follow(asking("mini"), priced(title))).not.toHaveProperty("instead");
    expect(await live.follow(asking("mini"), priced("Ford"))).toMatchObject({ instead: "Apple" });
    const shown = () => sent.at(-1)?.map((number) => number.title);
    await waitFor(() => shown()?.includes("Ford") === true);
    expect(shown()).toEqual(["Nvidia", "Tesla", "Bitcoin", "Ford"]);
    expect(await live.stop(asking("mini"), "TESLA")).toBe(1);
    await waitFor(() => shown()?.length === 3);
    expect(await live.stop(asking("mini"))).toBe(3);
    await waitFor(() => shown()?.length === 0);
    expect(await live.stop(asking("mini"))).toBe(0);
  });

  it("ends with the day where the person is, and is kept once however often it is asked for", async () => {
    const { at, live, next, sent, timers, watch } = setUp();
    watch();
    // Noon in Sofia: twelve hours are left.
    expect(await live.follow(asking("mini"), priced("Apple"))).toEqual({ until: "2026-12-23T22:00:00.000Z" });
    await live.follow(asking("mini"), priced("Apple"));
    await waitFor(() => sent.at(-1)?.length === 1);
    at.now = Date.parse("2026-12-23T21:59:59.000Z");
    await next();
    await waitFor(() => sent.at(-1)?.length === 0);
    expect(timers.size).toBe(0);
    // Asked for just before midnight, it is still seen for an hour.
    at.now = Date.parse("2026-12-23T21:50:00.000Z");
    expect(await live.follow(asking("mini"), priced("Apple"))).toEqual({ until: "2026-12-23T22:50:00.000Z" });
  });

  it("is said to be paused after a minute of readings missed, with the last price it had", async () => {
    const { at, live, next, sent, watch } = setUp();
    watch();
    await live.follow(asking("mini"), priced("Apple"));
    await waitFor(() => sent.length === 1);
    at.fails = true;
    for (let missed = 0; missed < 4; missed += 1) await next();
    await waitFor(() => sent.length === 2);
    expect(sent[1]).toMatchObject([{ value: "$273.40", state: "paused", at: "2026-12-23T10:00:00.000Z" }]);
    at.fails = false;
    await next();
    await waitFor(() => sent.length === 3);
    expect(sent[2]).toMatchObject([{ state: "live" }]);
  });

  it("looks seldom at a closed market", async () => {
    const { at, live, next, sent, watch } = setUp();
    at.closed = true;
    watch();
    await live.follow(asking("mini"), priced("Apple"));
    await waitFor(() => sent.length === 1);
    expect(sent[0]).toMatchObject([{ state: "closed" }]);
    expect(await next()).toBe(600_000);
  });

  it("reads a share at the slow pace once its market is closed, also beside a coin that trades all night", async () => {
    const { at, live, next, reads, sent, watch } = setUp();
    at.closed = ["APPLE", "NVIDIA"];
    watch();
    for (const title of ["Bitcoin", "Apple", "Nvidia"]) await live.follow(asking("mini"), priced(title));
    await waitFor(() => sent.at(-1)?.length === 3);
    reads.length = 0;
    // Nine minutes and three quarters: the coin each time, and the shares not once.
    for (let i = 0; i < 39; i += 1) expect(await next()).toBe(15_000);
    expect(new Set(reads)).toEqual(new Set(["BITCOIN"]));
    await next();
    expect(reads.slice(-3).sort()).toEqual(["APPLE", "BITCOIN", "NVIDIA"]);
  });

  it("tries a share whose market is closed again soon when a reading was missed, and says so after a minute", async () => {
    const { at, live, next, sent, watch } = setUp();
    at.closed = ["APPLE"];
    watch();
    for (const title of ["Bitcoin", "Apple"]) await live.follow(asking("mini"), priced(title));
    await waitFor(() => sent.at(-1)?.length === 2);
    at.fails = ["APPLE"];
    for (let i = 0; i < 40; i += 1) await next();
    expect(sent.at(-1)?.[1]?.state).toBe("closed");
    for (let i = 0; i < 3; i += 1) await next();
    expect(sent.at(-1)?.map((number) => number.state)).toEqual(["live", "paused"]);
  });

  it("reads a closed share at once when it is asked for again", async () => {
    const { at, live, sent, watch } = setUp();
    at.closed = true;
    watch();
    await live.follow(asking("mini"), priced("Apple"));
    await waitFor(() => sent.length === 1);
    at.now += 60_000;
    at.price = 280;
    await live.follow(asking("mini"), priced("Apple"));
    await waitFor(() => sent.length === 2);
    expect(sent[1]?.[0]?.value).toBe("$280.00");
  });

  it("reads one when its timer fires a moment early", async () => {
    const { at, live, next, reads, sent, watch } = setUp();
    watch();
    await live.follow(asking("mini"), priced("Apple"));
    await waitFor(() => sent.length === 1);
    at.now -= 1;
    await next();
    expect(reads).toHaveLength(2);
  });

  it("reads one that is asked for between two readings by itself, and from the next on all together", async () => {
    const { at, live, next, reads, sent, watch } = setUp();
    watch();
    await live.follow(asking("mini"), priced("Apple"));
    await waitFor(() => sent.length === 1);
    at.now += 5_000;
    await live.follow(asking("mini"), priced("Tesla"));
    await waitFor(() => sent.at(-1)?.length === 2);
    expect(reads).toEqual(["APPLE", "TESLA"]);
    expect(await next()).toBe(10_000);
    expect(await next()).toBe(15_000);
    expect(reads.slice(2)).toEqual(["APPLE", "TESLA", "APPLE", "TESLA"]);
    // To take one off reads nothing.
    await live.stop(asking("mini"), "TESLA");
    await waitFor(() => sent.at(-1)?.length === 1);
    expect(reads).toHaveLength(6);
  });

  it("is still there after a restart, and shows nothing for one who no longer acts here", async () => {
    const first = setUp();
    await first.live.follow(asking("mini"), priced("Apple"));
    const second = setUp(first.directory);
    second.watch();
    await waitFor(() => second.sent.length === 1);
    expect(second.sent[0]).toMatchObject([{ title: "Apple" }]);
    const third = setUp(first.directory);
    third.at.allowed = false;
    third.watch();
    await new Promise((resolve) => setImmediate(resolve));
    expect(third.reads).toHaveLength(0);
    expect(third.sent).toHaveLength(0);
  });

  it("shows the others when one of them cannot be read as the watch opens", async () => {
    const { at, live, sent, watch } = setUp();
    at.fails = ["APPLE"];
    for (const title of ["Apple", "Bitcoin"]) await live.follow(asking("mini"), priced(title));
    watch();
    await waitFor(() => sent.length === 1);
    expect(sent[0]).toMatchObject([{ title: "Bitcoin" }]);
  });

  it("is a device's chat's alone", async () => {
    const { live } = setUp();
    await expect(live.follow(asking("typed"), priced("Apple"))).rejects.toThrow("only a device's own chat");
    await expect(live.stop(asking("typed"))).rejects.toThrow("only a device's own chat");
  });
});
