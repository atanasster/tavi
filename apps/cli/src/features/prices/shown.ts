import type { DeviceLiveNumber } from "@tavi/contracts";

import type { PageKind } from "../device/pages.js";
import type { Reading } from "../device/reads.js";
import { isCoin, otherNames, priceSource, priceText, type PriceQuote, type PriceReader } from "./finnhub.js";

/** How a price stands on a screen, and as a page of its own there (`device/pages.ts`). */

/** After this many readings missed one after another, it is said to be paused. */
const PAUSED_AFTER = 4;

export function priceState({ missed }: Reading<PriceQuote>, quote: PriceQuote): DeviceLiveNumber["state"] {
  if (missed >= PAUSED_AFTER) return "paused";
  if (quote.market === "closed") return "closed";
  return quote.late === true ? "late" : "live";
}

export const pricePages = (prices: Pick<PriceReader, "quote">): PageKind<PriceQuote> => ({
  source: ({ key, title }) => priceSource(prices, { symbol: key, title }),
  names: otherNames,
  fill: (reading) => {
    const quote = reading.value;
    if (quote === undefined) return undefined;
    const { changePercent: moved } = quote;
    return {
      at: Math.floor(Date.parse(quote.at) / 1_000),
      state: priceState(reading, quote),
      price: {
        value: priceText(quote.price),
        ...(moved === undefined ? {} : { change: Math.min(32_767, Math.round(Math.abs(moved) * 10)), up: moved >= 0 }),
        ...(isCoin(quote.symbol) ? { coin: true } : {}),
      },
    };
  },
});
