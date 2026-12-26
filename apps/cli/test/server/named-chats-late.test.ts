import { sleep } from "@tavi/node-kit";
import { waitFor } from "@tavi/test-support";
import { expect, it, vi } from "vitest";

import { deviceEnd, homeOfTwo } from "../support/passing-chats.js";

/** A device waits a moment only for the answer of another: whoever asked stands before it. */
vi.mock(import("@tavi/contracts"), async (original) => ({ ...(await original()), DEVICE_ASK_WAIT_MS: 100 as never }));

it("says an answer that comes after a device waited long enough, once, as it comes", async () => {
  let answer = (): void => undefined;
  const until = new Promise<void>((resolve) => (answer = resolve));
  const { requests, repositories, programs, tells, lets } = await homeOfTwo(until);
  await lets(deviceEnd("kitchen"), deviceEnd("hall"), ["ask"]);
  const kitchens = await tells("kitchen", "query:hall");
  expect((await repositories.tasks.get(kitchens))?.finalText).toContain("It has not answered yet");
  expect(programs.kitchen.said()).toEqual([]);
  answer();
  await waitFor(() => programs.kitchen.said().length === 1);
  await sleep(200);
  expect(programs.kitchen.said()).toHaveLength(1);
  expect(JSON.stringify(requests.findLast(({ runId }) => runId === kitchens)?.messages)).toContain("Forty beans.");
});
