import type { PriceReader } from "../../src/features/prices/finnhub.js";

/** Prices of made-up shares, that say which were read, and a model's turns that ask for one. */

const COSTS: Readonly<Record<string, number>> = { Apple: 273.4, Tesla: 412.1 };

export function quotedPrices() {
  const reads: string[] = [];
  const reader: PriceReader = {
    configured: async () => true,
    find: async (name) => ({ symbol: name.toUpperCase(), title: name }),
    quote: async (what) => {
      reads.push(what.title);
      return { ...what, price: COSTS[what.title] ?? 1, changePercent: 1.2, at: new Date().toISOString(), market: "open" };
    },
  };
  return { reads, reader };
}

export const quoted = (name: string) => [
  { text: "", toolCalls: [{ id: `ask-${name}`, name: "prices.quote", input: { name } }] },
  { text: `${name} is up.` },
];
