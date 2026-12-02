import { FLIGHT_SEARCH_TOOL_ID as PLUGIN_SEARCH_ID, FLIGHTS_PLUGIN_ID as PLUGIN_ID } from "@tavi/plugin-flights";
import { describe, expect, it } from "vitest";

import { FLIGHT_SEARCH_TOOL_ID, FLIGHTS_PLUGIN_ID, flightToolsSilentIn } from "../../src/features/flights/ids.js";

describe("the owner's flight ids", () => {
  it("are the plugin's own, spelled where the plugin need not be loaded", () => {
    expect(FLIGHTS_PLUGIN_ID).toBe(PLUGIN_ID);
    expect(FLIGHT_SEARCH_TOOL_ID).toBe(PLUGIN_SEARCH_ID);
    expect(flightToolsSilentIn({ travelFlightSearch: false })).toEqual(new Set([PLUGIN_SEARCH_ID]));
    expect(flightToolsSilentIn({})).toEqual(new Set());
  });
});
