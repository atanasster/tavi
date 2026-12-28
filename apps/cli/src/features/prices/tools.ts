import { TaviError, zodIssues, type InvocationContext } from "@tavi/contracts";
import type { ToolRegistry } from "@tavi/runtime";
import { z } from "zod";

import type { LiveNumbers } from "../device/live.js";
import type { PagesOwner } from "../device/pages.js";
import type { PriceReader } from "./finnhub.js";

/** The price tool's id. */
export const PRICE_TOOL_ID = "prices.quote";

// No length to ask for: with one in the schema a small model gives a price an end nobody asked for. It is told to stop.
const InputSchema = z.strictObject({
  name: z.string().trim().min(1).max(60).optional().describe('The company, in English, or its symbol: "Apple", "AAPL", "Bitcoin"'),
  show: z
    .enum(["once", "live", "stop"])
    .optional()
    .describe(
      '"once": only answer; "live": keep it on this device\'s screen and up to date there: for keep, show, follow, stream, or anything about the screen or display; "stop": take it off (no name: all)',
    ),
});

export interface PriceToolDependencies {
  readonly prices: PriceReader;
  readonly live: Pick<LiveNumbers, "follow" | "stop">;
  readonly pages: Pick<PagesOwner, "ask" | "remove">;
}

/**
 * `prices.quote`: a price now, in one step where a web search takes several, and kept up to date on the screen of the
 * device it is asked from. The model is asked once; the readings after that are plain code's (`device/live.ts`).
 */
export function registerPriceTools(registry: ToolRegistry, deps: PriceToolDependencies): void {
  registry.register({
    id: PRICE_TOOL_ID,
    sink: "search",
    version: "1.0.0",
    description:
      // What it can do beyond answering is said here: a small model told of it only by `show` says it cannot.
      "The price now of a US share, a fund or a large cryptocurrency, and how much it moved today. It can also keep a price on this device's screen, read again every few seconds, and take it off. Use it for any question about a price of these, before a web search, and whenever asked to keep, show, follow, stream or stop showing one. Not for shares listed outside the US.",
    effect: "read-only",
    annotations: { openWorld: true },
    untrustedOutput: true,
    outputSource: "search",
    voiceFiller: "checking",
    requiredPermissions: ["tools.invoke"],
    inputSchema: InputSchema,
    offered: () => deps.prices.configured(),
    handler: async ({ input, context, signal }) => {
      if (signal.aborted) throw new TaviError("CANCELLED", `${PRICE_TOOL_ID} was cancelled`);
      const parsed = InputSchema.safeParse(input);
      if (!parsed.success) throw new TaviError("INVALID_INPUT", `${PRICE_TOOL_ID}: ${zodIssues(parsed.error, "input").join("; ")}`);
      return await quoted(deps, parsed.data, context, signal);
    },
  });
}

async function quoted(deps: PriceToolDependencies, input: z.infer<typeof InputSchema>, context: InvocationContext, signal: AbortSignal) {
  const found = input.name === undefined ? undefined : await deps.prices.find(input.name, signal);
  if (input.name !== undefined && found === undefined)
    throw new TaviError("NOT_FOUND", `no US share, fund or known cryptocurrency is called "${input.name}"`);
  if (input.show === "stop") {
    const pages = await deps.pages.remove(context, { kind: "price", ...(found === undefined ? {} : { key: found.symbol }) });
    // Also one that was followed there before the device had pages, or while only another board of it was on.
    return { stopped: (pages ?? 0) + (await deps.live.stop(context, found?.symbol)) };
  }
  if (found === undefined) throw new TaviError("INVALID_INPUT", `${PRICE_TOOL_ID}: name says what to price`);
  const quote = await deps.prices.quote(found, signal);
  // On a device with pages each question has one; on any other a price stays on the screen where that was asked for.
  const page = await deps.pages.ask(context, { kind: "price", key: found.symbol, title: quote.title }, quote);
  // It has a page now, which is read only while somebody looks.
  if (page !== undefined) await deps.live.stop(context, found.symbol);
  const onScreen = page ?? (input.show === "live" ? await deps.live.follow(context, found) : undefined);
  return {
    name: quote.title,
    symbol: quote.symbol,
    price: quote.price,
    currency: "USD",
    ...(quote.changePercent === undefined ? {} : { changePercentToday: Math.round(quote.changePercent * 100) / 100 }),
    market: quote.market,
    asOf: quote.at,
    ...(quote.late === true ? { note: "the latest price Finnhub has is some minutes old" } : {}),
    ...(onScreen === undefined ? {} : { onScreen }),
  };
}
