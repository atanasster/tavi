import { waitFor } from "@tavi/test-support";
import { createFixtureModel } from "@tavi/test-support/fakes";
import { expect, it } from "vitest";

import type { PriceReader } from "../../src/features/prices/finnhub.js";
import { greenhouse, joined } from "../support/door-home.js";

/** What is said of the pages on a board's screen, from the door to the board, with a real owner: done with no model, unless it is of something else. */
it("removes the page that is up, puts it back and leaves the milk to the model", { timeout: 30_000 }, async () => {
  const prices: PriceReader = {
    configured: async () => true,
    find: async (name) => ({ symbol: name.toUpperCase(), title: name }),
    quote: async (what) => ({ ...what, price: 9, changePercent: 1, at: new Date().toISOString(), market: "open" }),
  };
  const turns = [
    { text: "", toolCalls: [{ id: "ask", name: "prices.quote", input: { name: "Apple" } }] },
    { text: "Apple is up." },
    { text: "Milk is off the list." },
    { text: "What should be back?" },
  ];
  const home = await greenhouse(createFixtureModel({ turns }), undefined, undefined, prices);
  const board = await joined(home, "glass", [{ cap: "text" }, { cap: "pages", holds: 1 }]);
  let id = 0;
  const says = async (text: string): Promise<string> => {
    id += 1;
    const mine = id;
    board.send({ type: "say", id: mine, text });
    const parts = () => board.messages.filter((one) => one.type === "reply" && one["id"] === mine);
    await waitFor(() => parts().some((one) => one["last"] === true));
    return parts()
      .map((one) => one["text"])
      .join("");
  };
  const list = () =>
    board.messages.findLast(({ type }) => type === "pages")?.["pages"] as { readonly on: readonly { readonly id: number }[] }[];
  board.send({ type: "seen", light: "lit", things: [] });
  // It is sent its pages once the door has the device's session with the owner: what is said before then only fails.
  await waitFor(() => list() !== undefined);
  await says("What does Apple cost?");
  await waitFor(() => list()?.length === 1);
  board.send({ type: "seen", light: "lit", things: [list()[0]?.on[0]?.id] });
  // At most five at once: the door takes no more.
  expect(await says("Remove this page")).toBe("Apple was removed.");
  await waitFor(() => list().length === 0);
  // "It" is something else once something else was spoken of; "the page" is not.
  expect(await says("Remove milk")).toBe("Milk is off the list.");
  expect(await says("Put it back")).toBe("What should be back?");
  expect(await says("Put the page back")).toBe("Apple is back.");
  await waitFor(() => list().length === 1);
});
