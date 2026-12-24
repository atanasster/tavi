import type { InvocationContext, ToolRegistrar } from "@tavi/contracts";
import { partialFake } from "@tavi/test-support";
import { describe, expect, it } from "vitest";

import { registerFlightsTools } from "../src/index.js";

/** Flight search's approval card in its reader's language; what the model reads stays English. */

function assessed(locale?: "en" | "bg") {
  let tool: Parameters<ToolRegistrar["register"]>[0] | undefined;
  registerFlightsTools(partialFake<ToolRegistrar>({ register: (definition) => void (tool = definition) }), {
    search: async () => ({ content: {} }) as never,
    now: () => "t",
  });
  const context = partialFake<InvocationContext>({ workspaceId: "default", ...(locale === undefined ? {} : { locale }) });
  return { assessment: tool?.assess?.({ from: "SOF", to: "LHR" }, context), description: tool?.description };
}

describe("travel.flights_search's approval card", () => {
  it("is said in Bulgarian to someone who reads Bulgarian", () => {
    expect(assessed("bg").assessment).toMatchObject({
      display: {
        title: "Търси полети SOF → LHR",
        detail: "Изпраща пътуването (места, дати, пътници) на търсачката за полети на Kiwi.com и на Google Flights, ако е включен",
      },
      reasons: ["изпраща пътуването на търсачката за полети на Kiwi.com и на Google Flights"],
    });
    // The model's description is the reviewed English.
    expect(assessed("bg").description).toBe(assessed().description);
  });

  it("is English byte for byte with no language, or English", () => {
    for (const locale of [undefined, "en"] as const)
      expect(assessed(locale).assessment).toMatchObject({
        display: {
          title: "Search flights SOF → LHR",
          detail: "Sends the trip (places, dates, passengers) to Kiwi.com's flight search, and to Google Flights where that is on",
        },
        reasons: ["sends the trip to Kiwi.com's flight search and to Google Flights"],
      });
  });
});
