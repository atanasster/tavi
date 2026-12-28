import type { InvocationContext } from "@tavi/contracts";
import { ToolRegistry } from "@tavi/runtime";
import { describe, expect, it } from "vitest";

import { registerPriceTools } from "../../src/features/prices/tools.js";

/** What `prices.quote` does with the screen it is asked from: one with pages, and one that follows numbers. */

const context = { workspaceId: "default", principalId: "operator", runId: "desk" } as InvocationContext;

/** `there`: how many pages of a price there are to take off; undefined for a device that has none. `followed`: the numbers that are followed there. */
function asked({ there, followed = [] }: { readonly there?: number; readonly followed?: string[] }) {
  const did: string[] = [];
  const registry = new ToolRegistry();
  registerPriceTools(registry, {
    prices: {
      configured: async () => true,
      find: async (name) => (name === "nothing" ? undefined : { symbol: name.toUpperCase(), title: name }),
      quote: async (what) => ({ ...what, price: 273.4, at: "2026-12-28T10:00:00.000Z", market: "open" }),
    },
    pages: {
      ask: async (_context, { title }) => {
        did.push(`page ${title}`);
        return there === undefined ? undefined : { page: "added" };
      },
      remove: async (_context, { key }) => {
        did.push(`remove ${key ?? "all"}`);
        return there;
      },
    },
    live: {
      follow: async (_context, { title }) => {
        did.push(`follow ${title}`);
        return { until: "2026-12-28T22:00:00.000Z" };
      },
      stop: async (_context, symbol) => {
        const gone = followed.filter((one) => symbol === undefined || one === symbol);
        did.push(...gone.map((one) => `stop ${one}`));
        return gone.length;
      },
    },
  });
  const quote = async (input: Record<string, string>) =>
    (await registry.get("prices.quote")?.handler({ input, context, signal: new AbortController().signal } as never)) as Record<
      string,
      unknown
    >;
  return { did, quote };
}

describe("a price that is asked for at a device", () => {
  it("has a page there, whether it was to be kept or not, and is followed no more", async () => {
    const { did, quote } = asked({ there: 0, followed: ["APPLE", "TESLA"] });
    expect(await quote({ name: "Apple" })).toMatchObject({ price: 273.4, onScreen: { page: "added" } });
    expect(await quote({ name: "Bitcoin", show: "live" })).toMatchObject({ onScreen: { page: "added" } });
    expect(did).toEqual(["page Apple", "stop APPLE", "page Bitcoin"]);
  });

  it("is followed where there are no pages, once somebody says so", async () => {
    const { did, quote } = asked({ followed: ["APPLE"] });
    expect(await quote({ name: "Apple" })).not.toHaveProperty("onScreen");
    expect(await quote({ name: "Apple", show: "live" })).toMatchObject({ onScreen: { until: "2026-12-28T22:00:00.000Z" } });
    expect(did).toEqual(["page Apple", "page Apple", "follow Apple"]);
  });

  it("is taken off wherever it is, one or all of them", async () => {
    const pages = asked({ there: 2, followed: ["TESLA"] });
    expect(await pages.quote({ show: "stop" })).toEqual({ stopped: 3 });
    const none = asked({ there: 0, followed: ["TESLA"] });
    expect(await none.quote({ name: "Tesla", show: "stop" })).toEqual({ stopped: 1 });
    const numbers = asked({ followed: ["TESLA"] });
    expect(await numbers.quote({ name: "Apple", show: "stop" })).toEqual({ stopped: 0 });
    await expect(numbers.quote({ name: "nothing", show: "stop" })).rejects.toThrow("no US share");
    await expect(numbers.quote({ show: "live" })).rejects.toThrow("name says what to price");
  });
});
