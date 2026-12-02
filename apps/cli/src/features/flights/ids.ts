import { flightSearchOn, type WorkspaceSettings } from "@tavi/contracts";

/**
 * `@tavi/plugin-flights`'s ids, spelled here so the owner can name the plugin and its search tool without loading
 * the plugin: a workspace with flight search turned off never imports it (`features/flights/host.ts` alone does).
 * `test/flights/flight-ids.test.ts` holds them to the plugin's own.
 */
export const FLIGHTS_PLUGIN_ID = "tavi.flights";
export const FLIGHT_SEARCH_TOOL_ID = "travel.flights_search";

/** The flight tools that answer nothing in a workspace with flight search off: they prove nothing to Ideas there. */
export function flightToolsSilentIn(settings: WorkspaceSettings): ReadonlySet<string> {
  return flightSearchOn(settings) ? new Set() : new Set([FLIGHT_SEARCH_TOOL_ID]);
}
