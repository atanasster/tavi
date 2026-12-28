import { waitFor } from "@tavi/test-support";
import { describe, expect, it } from "vitest";

import { changeText, finnhubReader, priceText, shareTitle, type PriceReader } from "../../src/features/prices/finnhub.js";
import type { FetchLike } from "../../src/features/mcp/client.js";

/** Finnhub as its API answers, on a clock the test moves; every request is kept in `asked`. */

const OPEN = Date.parse("2026-12-23T15:30:00.000Z");
const signal = new AbortController().signal;

function finnhub(answers: Partial<Record<"search" | "quote" | "stock/market-status", unknown>>, status = 200) {
  const asked: { readonly path: string; readonly query: string; readonly key: string | null; readonly address: string }[] = [];
  const at = { now: OPEN, key: "key-of-mine" as string | null };
  const fetch: FetchLike = async (input, init) => {
    const url = new URL(input);
    const path = url.pathname.replace("/api/v1/", "");
    asked.push({ path, query: url.search, key: new Headers(init?.headers).get("x-finnhub-token"), address: url.href });
    const answer = answers[path as keyof typeof answers];
    return new Response(typeof answer === "string" ? answer : JSON.stringify(answer ?? {}), { status });
  };
  const reader: PriceReader = finnhubReader({ secret: async () => at.key, now: () => new Date(at.now).toISOString(), fetch });
  return { asked, at, reader };
}
const quote = (c: number, dp: number | null, secondsAgo: number) => ({ c, d: 1, dp, h: c, l: c, o: c, pc: c, t: OPEN / 1000 - secondsAgo });
const APPLE = { symbol: "AAPL", title: "Apple" };

describe("prices from Finnhub", () => {
  it("finds a share by its name or symbol, never an option or a listing elsewhere, and asks once", async () => {
    const { asked, reader } = finnhub({
      search: {
        count: 4,
        result: [
          { description: "APPLE INC CALL", displaySymbol: "AAPL C", symbol: "AAPLC", type: "Equity Option" },
          { description: "APPLE INC", displaySymbol: "APC.DE", symbol: "APC.DE", type: "Common Stock" },
          { description: "APPLE INC", displaySymbol: "AAPL", symbol: "AAPL", type: "Common Stock" },
          { description: "APPLE HOSPITALITY REIT INC", displaySymbol: "APLE", symbol: "APLE", type: "REIT" },
        ],
      },
    });
    expect(await reader.find("Apple", signal)).toEqual(APPLE);
    expect(await reader.find(" apple ", signal)).toEqual(APPLE);
    expect(asked).toHaveLength(1);
    expect(await reader.find("aple", signal)).toEqual({ symbol: "APLE", title: "APLE" });
    // A coin is known here: nothing is sent.
    expect(await reader.find("Bitcoin", signal)).toEqual({ symbol: "BINANCE:BTCUSDT", title: "Bitcoin" });
    expect(asked).toHaveLength(2);
  });

  it("sends the key in a header, never in an address", async () => {
    const { asked, reader } = finnhub({ quote: quote(273.4, 1.2, 5), "stock/market-status": { isOpen: true } });
    await reader.quote(APPLE, signal);
    expect(asked.map((request) => request.key)).toEqual(["key-of-mine", "key-of-mine"]);
    expect(asked.map((request) => request.address).join()).not.toContain("key-of-mine");
  });

  it("reads a price at most once in ten seconds whoever asks, and again after them", async () => {
    const { asked, at, reader } = finnhub({ quote: quote(273.4, 1.2, 5), "stock/market-status": { isOpen: true } });
    expect(await reader.quote(APPLE, signal)).toEqual({
      ...APPLE,
      price: 273.4,
      changePercent: 1.2,
      at: "2026-12-23T15:29:55.000Z",
      market: "open",
    });
    at.now += 6_000;
    await reader.quote(APPLE, signal);
    expect(asked.filter((request) => request.path === "quote")).toHaveLength(1);
    at.now += 6_000;
    await reader.quote(APPLE, signal);
    expect(asked.filter((request) => request.path === "quote")).toHaveLength(2);
  });

  it("asks once whether the market is open for all shares read at one moment, and again after a minute", async () => {
    const asked: string[] = [];
    const at = { now: OPEN };
    let say: () => void = () => {};
    const said = new Promise<void>((resolve) => {
      say = resolve;
    });
    // The market's answer is held back, and one who gives up ends what is asked with that signal.
    const fetch: FetchLike = async (input, init) => {
      const path = new URL(input).pathname.replace("/api/v1/", "");
      asked.push(path);
      if (path !== "quote")
        await Promise.race([
          said,
          new Promise<never>((_, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal?.reason))),
        ]);
      return new Response(JSON.stringify(path === "quote" ? quote(273.4, 1.2, 5) : { isOpen: true }));
    };
    const reader = finnhubReader({ secret: async () => "key-of-mine", now: () => new Date(at.now).toISOString(), fetch });
    const markets = () => asked.filter((path) => path === "stock/market-status").length;
    const all = ["AAPL", "MSFT", "NVDA"].map((symbol) => ({ symbol, title: symbol }));
    const leaves = new AbortController();
    const first = reader.quote({ symbol: "F", title: "Ford" }, leaves.signal);
    await waitFor(() => markets() === 1);
    const others = Promise.all(all.map((one) => reader.quote(one, signal)));
    // It has its price already, and is not kept waiting for the market.
    leaves.abort();
    await expect(first).rejects.toThrow();
    say();
    expect((await others).map((one) => one.market)).toEqual(["open", "open", "open"]);
    expect(markets()).toBe(1);
    at.now += 61_000;
    await Promise.all(all.map((one) => reader.quote(one, signal)));
    expect(markets()).toBe(2);
  });

  it("says when the market is closed, and when a price comes late", async () => {
    const closed = finnhub({ quote: quote(273.4, -0.4, 40_000), "stock/market-status": { isOpen: false } });
    expect(await closed.reader.quote(APPLE, signal)).toMatchObject({ market: "closed" });
    const late = finnhub({ quote: quote(273.4, -0.4, 900), "stock/market-status": { isOpen: true } });
    expect(await late.reader.quote(APPLE, signal)).toMatchObject({ market: "open", late: true });
    // A coin trades at all hours: no market is asked about.
    const coin = finnhub({ quote: quote(98_214.3, null, 2) });
    const bitcoin = await coin.reader.quote({ symbol: "BINANCE:BTCUSDT", title: "Bitcoin" }, signal);
    expect(bitcoin).toMatchObject({ market: "open" });
    expect(bitcoin).not.toHaveProperty("changePercent");
    expect(coin.asked).toHaveLength(1);
  });

  it("says why there is no price, in words that hold no key", async () => {
    // What it does not price it answers in noughts.
    const none = finnhub({ quote: { c: 0, d: null, dp: null, t: 0 }, "stock/market-status": { isOpen: true } });
    await expect(none.reader.quote(APPLE, signal)).rejects.toThrow("no price for AAPL");
    for (const [status, words] of [
      [401, "refused the stored key"],
      [403, "plan does not include"],
      [429, "too often"],
      [500, "HTTP 500"],
    ] as const) {
      const { reader } = finnhub({ quote: "key-of-mine" }, status);
      const failed = await reader.quote(APPLE, signal).catch((error: unknown) => String(error));
      expect(failed).toContain(words);
      expect(failed).not.toContain("key-of-mine");
    }
    await expect(finnhub({ quote: "<html>" }).reader.quote(APPLE, signal)).rejects.toThrow("without JSON");
  });

  it("is there only while a key is stored", async () => {
    const { asked, at, reader } = finnhub({});
    expect(await reader.configured()).toBe(true);
    at.key = " ";
    expect(await reader.configured()).toBe(false);
    await expect(reader.quote(APPLE, signal)).rejects.toThrow("tavi credentials set finnhub");
    expect(asked).toHaveLength(0);
  });
});

describe("what a small screen shows of a price", () => {
  it("names a company as a person does", () => {
    for (const [registered, symbol, title] of [
      ["APPLE INC", "AAPL", "Apple"],
      ["NVIDIA CORP", "NVDA", "Nvidia"],
      ["ALPHABET INC-CL A", "GOOGL", "Alphabet"],
      ["AT&T INC", "T", "AT&T"],
      ["COCA-COLA CO/THE", "KO", "Coca-cola"],
      ["Tesla Inc", "TSLA", "Tesla"],
      ["SPDR S&P 500 ETF TRUST", "SPY", "SPY"],
      ["", "XYZ", "XYZ"],
    ] as const)
      expect(shareTitle(registered, symbol)).toBe(title);
  });

  it("fits the largest price and the smallest in twelve characters", () => {
    expect([273.4, 98_214.3, 745_000, 0.07312, 1.5].map(priceText)).toEqual(["$273.40", "$98,214", "$745,000", "$0.0731", "$1.50"]);
    expect([1.234, -0.04, -12.5, 250.4].map(changeText)).toEqual(["1.2%", "0.0%", "12.5%", "250%"]);
  });
});
