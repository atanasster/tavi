import { FINNHUB_CREDENTIAL_REF, TaviError } from "@tavi/contracts";
import { withProviderSignal } from "@tavi/runtime";
import { z } from "zod";

import type { FetchLike } from "../mcp/client.js";
import { guardedFetch } from "../mcp/fetch.js";
import type { ReadSource } from "../device/reads.js";

/**
 * The price of a US share or a large cryptocurrency, from Finnhub (finnhub.io) with the person's own key. Its free plan
 * is for personal use and answers about 60 requests a minute, so a price is read at most once in `QUOTE_KEPT_MS`,
 * whoever asks: a device that shows it and a question about it share the reading. Prices outside the US are not in it.
 *
 * The key goes in a header, so no address carries it, and it is read at each request: one stored or removed takes
 * effect at the next.
 */

const ORIGIN = "https://finnhub.io";
const TIMEOUT_MS = 10_000;
const MAX_BYTES = 1024 * 1024;
/** Under the time between a screen's readings (`EVERY_MS`), so that each is given a new one. */
const QUOTE_KEPT_MS = 10_000;
/**
 * How often a price that a screen shows is read, one on a screen that is dimmed, and one whose market is closed. Four of
 * them four times a minute, and whether the market is open, are 17 of the 60 calls a minute the free plan allows.
 */
const EVERY_MS = { lit: 15_000, dimmed: 60_000 } as const;
const CLOSED_EVERY_MS = 10 * 60_000;
const MARKET_KEPT_MS = 60_000;
/** A last trade this old, with the market open, is a price that comes late. */
const LATE_AFTER_MS = 5 * 60_000;
const NAMES_KEPT = 200;

/** What is priced: its symbol as Finnhub takes it, and a name short enough for a small screen. */
export interface Priced {
  readonly symbol: string;
  readonly title: string;
}

export interface PriceQuote extends Priced {
  /** In US dollars. */
  readonly price: number;
  /** Since the last day's close, in percent, with its sign; absent where Finnhub gives none. */
  readonly changePercent?: number;
  /** When it was last traded at. */
  readonly at: string;
  readonly market: "open" | "closed";
  /** The market is open and this price is some minutes old. */
  readonly late?: true;
}

export interface PriceReader {
  /** Whether a key is stored: with none, prices are neither read nor offered. */
  configured(): Promise<boolean>;
  /** What a company's name or symbol stands for; `undefined` when Finnhub knows none. */
  find(name: string, signal: AbortSignal): Promise<Priced | undefined>;
  quote(priced: Priced, signal: AbortSignal): Promise<PriceQuote>;
}

const BITCOIN: Priced = { symbol: "BINANCE:BTCUSDT", title: "Bitcoin" };
const ETHEREUM: Priced = { symbol: "BINANCE:ETHUSDT", title: "Ethereum" };
/** The few coins a person asks for by name: Finnhub finds shares by name, and these by their pair alone. */
const COINS: ReadonlyMap<string, Priced> = new Map([
  ["bitcoin", BITCOIN],
  ["btc", BITCOIN],
  ["ethereum", ETHEREUM],
  ["ether", ETHEREUM],
  ["eth", ETHEREUM],
  ["биткойн", BITCOIN],
  ["биткойна", BITCOIN],
  ["биткоин", BITCOIN],
  ["биткоина", BITCOIN],
  ["етериум", ETHEREUM],
  ["етериума", ETHEREUM],
]);
/** What else a person calls what stands under this symbol. */
export const otherNames = (symbol: string): readonly string[] => [
  symbol,
  ...[...COINS].filter(([, coin]) => coin.symbol === symbol).map(([name]) => name),
];
/** Traded at all hours. */
export const isCoin = (symbol: string): boolean => symbol.includes(":");

/** What of Finnhub's search is a thing a person asks the price of: shares and funds listed in the US, no option or right. */
const SHARE_TYPES: ReadonlySet<string> = new Set(["Common Stock", "ETP", "ADR", "REIT", "Tracking Stk", "NY Reg Shrs"]);
const US_SYMBOL = /^[A-Z]{1,5}(\.[A-Z])?$/;

const SearchSchema = z.object({ result: z.array(z.object({ description: z.string(), symbol: z.string(), type: z.string() })) });
const QuoteSchema = z.object({ c: z.number(), dp: z.number().nullish(), t: z.number() });
const MarketSchema = z.object({ isOpen: z.boolean() });

const TITLE_MAX = 16;
/** Endings of a company's registered name that nobody says. */
const NAME_ENDINGS =
  /[\s,.-]+(?:inc|corp|corporation|co|company|companies|ltd|limited|plc|llc|lp|nv|sa|ag|se|the|holdings?|group|class|cl|com|adr|common|stock|a|b|c)\.?$/iu;

/** A company's registered name as a person says it ("NVIDIA CORP" as "Nvidia"); its symbol where that is too long or empty. */
export function shareTitle(description: string, symbol: string): string {
  let name = description.replace(/[^\p{L}\p{N}&.,' -]/gu, " ").trim();
  for (let shorter = name.replace(NAME_ENDINGS, ""); shorter !== name; shorter = name.replace(NAME_ENDINGS, "")) name = shorter;
  // Its capitals are the exchange's: kept in what is spelled out (AT&T, HP), and in what is not all capitals already.
  const cased = name
    .split(/\s+/)
    .filter((word) => word !== "")
    .map((word) =>
      word !== word.toUpperCase() || /[&\d]/.test(word) || !/[AEIOUY]/.test(word) ? word : `${word[0] ?? ""}${word.slice(1).toLowerCase()}`,
    );
  const title = cased.join(" ");
  return title === "" || title.length > TITLE_MAX ? symbol.slice(0, TITLE_MAX) : title;
}

export function finnhubReader(options: {
  readonly secret: (reference: string) => Promise<string | null>;
  readonly now: () => string;
  readonly fetch?: FetchLike;
}): PriceReader {
  const fetch = options.fetch ?? guardedFetch({ lan: false });
  const names = new Map<string, Priced>();
  const quotes = new Map<string, { readonly readAt: number; readonly quote: PriceQuote }>();
  let market: { readonly readAt: number; readonly open: boolean } | undefined;
  let marketAsked: Promise<boolean | undefined> | undefined;
  const nowMs = (): number => Date.parse(options.now());

  const key = async (): Promise<string | undefined> => {
    try {
      return (await options.secret(FINNHUB_CREDENTIAL_REF))?.trim() || undefined;
    } catch {
      // An unreadable store is no key.
      return undefined;
    }
  };

  const ask = async <T>(
    path: string,
    parameters: Readonly<Record<string, string>>,
    schema: z.ZodType<T>,
    signal: AbortSignal,
  ): Promise<T> => {
    const token = await key();
    if (token === undefined)
      throw new TaviError("UNAVAILABLE", "no Finnhub key is stored (Settings → General → Share prices, or tavi credentials set finnhub)");
    let response: Response;
    let raw: string;
    try {
      response = await fetch(`${ORIGIN}/api/v1/${path}?${new URLSearchParams(parameters).toString()}`, {
        headers: { "X-Finnhub-Token": token, accept: "application/json" },
        signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]),
      });
      raw = await response.text();
    } catch (error) {
      if (signal.aborted) throw error;
      throw new TaviError("UNAVAILABLE", `Finnhub could not be reached (${error instanceof Error ? error.name : "network error"})`);
    }
    if (response.status === 401) throw new TaviError("UNAVAILABLE", "Finnhub refused the stored key");
    if (response.status === 403) throw new TaviError("UNAVAILABLE", "the stored Finnhub key's plan does not include this price");
    if (response.status === 429) throw new TaviError("UNAVAILABLE", "Finnhub has been asked too often this minute");
    if (!response.ok) throw new TaviError("UNAVAILABLE", `Finnhub answered HTTP ${String(response.status)}`);
    if (raw.length > MAX_BYTES) throw new TaviError("UNAVAILABLE", "Finnhub's answer was too large");
    let body: unknown;
    try {
      body = JSON.parse(raw);
    } catch {
      throw new TaviError("UNAVAILABLE", "Finnhub answered without JSON");
    }
    const parsed = schema.safeParse(body);
    if (!parsed.success) throw new TaviError("UNAVAILABLE", "Finnhub's answer was not one Tavi reads");
    return parsed.data;
  };

  const askMarket = async (): Promise<boolean | undefined> => {
    try {
      // It is no one caller's: one that gives up must not end it for the others, and `ask` ends it in time.
      const { isOpen } = await ask("stock/market-status", { exchange: "US" }, MarketSchema, new AbortController().signal);
      market = { readAt: nowMs(), open: isOpen };
      return isOpen;
    } catch {
      // The price is still worth having: its own time tells whether it moves.
      return undefined;
    } finally {
      marketAsked = undefined;
    }
  };
  /** Whether the US market is open; `undefined` when Finnhub did not say. Shares read at one moment ask it once. */
  const marketOpen = async (): Promise<boolean | undefined> => {
    if (market !== undefined && nowMs() - market.readAt < MARKET_KEPT_MS) return market.open;
    marketAsked ??= askMarket();
    return marketAsked;
  };

  return {
    configured: async () => (await key()) !== undefined,
    async find(name, signal) {
      const asked = name.trim().toLowerCase();
      const known = COINS.get(asked) ?? names.get(asked);
      if (known !== undefined) return known;
      const { result } = await ask("search", { q: name.trim(), exchange: "US" }, SearchSchema, signal);
      const shares = result.filter((row) => SHARE_TYPES.has(row.type) && US_SYMBOL.test(row.symbol));
      const row = shares.find((share) => share.symbol.toLowerCase() === asked) ?? shares[0];
      if (row === undefined) return undefined;
      const found = { symbol: row.symbol, title: shareTitle(row.description, row.symbol) };
      if (names.size >= NAMES_KEPT) names.clear();
      names.set(asked, found);
      return found;
    },
    async quote(priced, signal) {
      const kept = quotes.get(priced.symbol);
      if (kept !== undefined && nowMs() - kept.readAt < QUOTE_KEPT_MS) return kept.quote;
      const [{ c: price, dp, t }, open] = await Promise.all([
        ask("quote", { symbol: priced.symbol }, QuoteSchema, signal),
        isCoin(priced.symbol) ? true : withProviderSignal(marketOpen(), signal),
      ]);
      // What it does not price it answers in noughts.
      if (price <= 0 || t <= 0) throw new TaviError("UNAVAILABLE", `Finnhub has no price for ${priced.symbol}`);
      const old = nowMs() - t * 1000 > LATE_AFTER_MS;
      const isOpen = open ?? !old;
      const quote: PriceQuote = {
        ...priced,
        price,
        ...(dp === undefined || dp === null ? {} : { changePercent: dp }),
        at: new Date(t * 1000).toISOString(),
        market: isOpen ? "open" : "closed",
        ...(isOpen && old ? { late: true as const } : {}),
      };
      if (quotes.size >= NAMES_KEPT) quotes.clear();
      quotes.set(priced.symbol, { readAt: nowMs(), quote });
      return quote;
    },
  };
}

/** A price as a screen shows it, read for as long as one does (`device/reads.ts`). */
export function priceSource(prices: Pick<PriceReader, "quote">, { symbol, title }: Priced): ReadSource<PriceQuote> {
  return {
    key: `price ${symbol}`,
    kind: "price",
    everyMs: EVERY_MS,
    read: async (signal) => await prices.quote({ symbol, title }, signal),
    restsMs: (quote) => (quote.market === "closed" ? CLOSED_EVERY_MS : undefined),
  };
}

/** A price in at most 12 characters: "$273.40", "$98,214", "$0.0731". */
export function priceText(price: number): string {
  const digits = price < 1 ? 4 : price >= 10_000 ? 0 : 2;
  return `$${price.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
}

/** By how much it moved, without its sign: "1.2%". */
export function changeText(percent: number): string {
  const size = Math.abs(percent);
  return `${size.toFixed(size >= 100 ? 0 : 1)}%`;
}
