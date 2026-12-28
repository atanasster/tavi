import type { AdmissionRecord, DeviceFill, DevicePages, InvocationContext, TaskRecord } from "@tavi/contracts";
import { temporaryDirectories } from "@tavi/test-support";
import { afterEach, describe, expect, it } from "vitest";

import { createDevicePages } from "../../src/features/device/pages.js";
import { createReads } from "../../src/features/device/reads.js";
import { finnhubReader, type Priced } from "../../src/features/prices/finnhub.js";
import { pricePages } from "../../src/features/prices/shown.js";

/** How often a price service is asked in a day with pages on a desk, on a clock that runs fast: each request counts, those for whether the market is open too. */

const directories = temporaryDirectories({ prefix: "tavi-pages-day-" });
afterEach(() => directories.cleanup());

const DESK = "desk";
const HOUR = 3_600_000;
// A Monday, with the market open from 16:30 to 23:00 by this clock.
const MIDNIGHT = Date.parse("2026-12-28T00:00:00.000Z");
const PRICED: readonly Priced[] = [
  { symbol: "BINANCE:BTCUSDT", title: "Bitcoin" },
  { symbol: "AAPL", title: "Apple" },
  { symbol: "MSFT", title: "Microsoft" },
  { symbol: "NVDA", title: "Nvidia" },
];
const context = { workspaceId: "default", principalId: "operator", runId: DESK } as InvocationContext;

/** A desk with a page for each of the first `count`, asked for long before; and its day, from midnight. */
async function desk(count: number) {
  let now = MIDNIGHT - 24 * HOUR;
  let calls = 0;
  const jobs = new Set<{ readonly atMs: number; readonly act: () => void }>();
  const time = {
    now: () => new Date(now).toISOString(),
    after: (ms: number, act: () => void) => {
      const job = { atMs: now + ms, act };
      jobs.add(job);
      return () => jobs.delete(job);
    },
  };
  const settles = async (): Promise<void> => {
    for (let turn = 0; turn < 3; turn += 1) await new Promise((resolve) => setImmediate(resolve));
  };
  const prices = finnhubReader({
    secret: async () => "made-up",
    now: time.now,
    fetch: (async (url: string | URL) => {
      calls += 1;
      const day = now - MIDNIGHT;
      const body = String(url).includes("market-status")
        ? { isOpen: day >= 16.5 * HOUR && day < 23 * HOUR }
        : { c: 100 + ((now / 15_000) % 977) / 10, dp: 1.2, t: now / 1_000 };
      return new Response(JSON.stringify(body));
    }) as typeof fetch,
  });
  const reads = createReads(time);
  const pages = createDevicePages({
    dataDirectory: directories.create(),
    tasks: {
      get: async () => ({ creationOperationKey: `device:${DESK}:hello` }) as TaskRecord,
      listAdmissions: async () => [{ kind: "reply", operationKey: `device:${DESK}:said` }] as AdmissionRecord[],
    },
    kinds: { price: pricePages(prices) },
    reads,
    now: time.now,
    ownerAllowed: () => true,
    personOf: async () => ({ locale: "en", fahrenheit: false }),
    warn: (message) => {
      throw new Error(message);
    },
  });
  let list: DevicePages = { pages: [] };
  const fills: { readonly atMs: number; readonly fill: DeviceFill }[] = [];
  pages.watch(DESK, "default", {
    holds: () => 1,
    pages: (next) => void (list = next),
    fill: (fill) => void fills.push({ atMs: now, fill }),
  });
  const looks = (light: "lit" | "dimmed" | "dark", page?: number): number => {
    const thing = page === undefined ? undefined : (list.pages[page]?.on[0]?.id ?? 0);
    pages.seen(DESK, { light, things: thing === undefined ? [] : [thing] });
    return thing ?? 0;
  };
  looks("lit");
  for (const { symbol, title } of PRICED.slice(0, count))
    await pages.ask(context, { kind: "price", key: symbol, title }, await prices.quote({ symbol, title }, AbortSignal.timeout(1_000)));
  /** The time goes on to this hour of the day. */
  const until = async (hour: number): Promise<void> => {
    await settles();
    const end = MIDNIGHT + hour * HOUR;
    for (;;) {
      const [next] = [...jobs].sort((a, b) => a.atMs - b.atMs);
      if (next === undefined || next.atMs >= end) break;
      now = Math.max(now, next.atMs);
      jobs.delete(next);
      next.act();
      await settles();
    }
    now = end;
  };
  await until(0);
  calls = 0;
  return { looks, until, fills, calls: () => calls };
}

/** Forty looks of twenty seconds between seven and eleven, going through the pages; the screen is dark in between. */
async function glances(count: number): Promise<number> {
  const { looks, until, calls } = await desk(count);
  for (let n = 0; n < 40; n += 1) {
    const from = 7 + (n * 16) / 40;
    await until(from);
    looks("lit", n % count);
    await until(from + 20_000 / HOUR);
    looks("dark", n % count);
  }
  await until(24);
  return calls();
}
const nearly = (count: number) => ({ least: Math.floor(count * 0.9), most: Math.ceil(count * 1.1) });
const between = (value: number, { least, most }: { readonly least: number; readonly most: number }): void => {
  expect(value).toBeGreaterThanOrEqual(least);
  expect(value).toBeLessThanOrEqual(most);
};

describe("a day with pages on a desk", () => {
  it.each([
    [1, 80],
    [2, 88],
    [3, 90],
    [4, 92],
  ])("costs next to nothing with %i of them, looked at forty times", { timeout: 30_000 }, async (count, planned) => {
    between(await glances(count), nearly(planned));
  });

  it("costs what looking costs, with one page always up, and nothing with a dark screen", { timeout: 60_000 }, async () => {
    const always = await desk(4);
    always.looks("lit", 0);
    await always.until(2);
    between(always.calls(), nearly(2 * 240));
    // Dimmed it is read once a minute; dark, or with the clock up, not at all.
    let before = always.calls();
    always.looks("dimmed", 0);
    await always.until(3);
    between(always.calls() - before, nearly(60));
    before = always.calls();
    always.looks("dark", 0);
    await always.until(4);
    always.looks("lit");
    await always.until(5);
    expect(always.calls()).toBe(before);
    // A share at night: every ten minutes, and as often again whether the market is still closed.
    always.looks("lit", 1);
    await always.until(6);
    between(always.calls() - before, nearly(12));
    await always.until(17);
    always.looks("lit", 1);
    before = always.calls();
    await always.until(18);
    between(always.calls() - before, nearly(5 * 60));
  });

  it("shows what is new now as soon as somebody turns back to it", async () => {
    const { looks, until, fills } = await desk(2);
    await until(17);
    looks("lit", 1);
    await until(17.1);
    looks("lit", 0);
    await until(17.5);
    const last = fills.length;
    const apple = looks("lit", 1);
    await until(17.5 + 2_000 / HOUR);
    const now = fills.slice(last).filter(({ fill }) => fill.id === apple);
    // What it was meanwhile, as old, and then what is new.
    expect(now.map(({ fill }) => fill.state)).toEqual(["paused", "live"]);
    expect((now[1]?.atMs ?? 0) - (MIDNIGHT + 17.5 * HOUR)).toBeLessThan(2_000);
  });
});
