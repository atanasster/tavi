import type * as AddressGuard from "../../src/features/browser/address-guard.js";

/**
 * The browser's address rule with every name answered as a public address, so that a test of the browser's tools over a
 * fake browser asks no DNS server: one that is slow to answer, or that nobody can reach, would refuse the page. What a
 * name resolves to is `address-guard.test.ts`'s to test; a test here that is about one hands in `resolveHost`.
 *
 *     vi.mock("…/src/features/browser/address-guard.js", async (original) =>
 *       (await import("…/support/public-addresses.js")).withPublicAddresses(await original()),
 *     );
 */
export const withPublicAddresses = (guard: typeof AddressGuard): typeof AddressGuard => ({
  ...guard,
  systemResolve: async () => ["93.184.215.14"],
});
