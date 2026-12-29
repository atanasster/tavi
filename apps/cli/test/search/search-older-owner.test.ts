import { capture } from "@tavi/test-support";
import { expect, it, vi } from "vitest";

import { EXIT } from "../../src/cli/exit.js";
import { searchCommand } from "../../src/features/search/client.js";

const PROVIDERS = [{ providerId: "free", kind: "tavily", enabled: true }];

// An owner that still runs the build before orders: it lists its providers, and says no order.
vi.mock(import("../../src/cli/owner.js"), async (original) => ({
  ...(await original()),
  configOnOwner: async (
    _directory: string,
    _command: string,
    _io: unknown,
    handlers: { readonly render: (result: unknown, client: never) => number | Promise<number> },
  ) => handlers.render({ providers: PROVIDERS }, undefined as never),
}));

it("lists what an older owner has, and says that it knows no order", async () => {
  const run = async (action: "list" | "order") => {
    const captured = capture();
    const code = await searchCommand({ command: "search", action, format: "text", dataDirectory: "/unused" } as never, captured.io);
    return { code, out: captured.stdout(), err: captured.stderr() };
  };
  expect(await run("list")).toEqual({ code: EXIT.ok, out: "free\ttavily\t(keyless)\tenabled\n", err: "" });
  expect(await run("order")).toMatchObject({ code: EXIT.unavailable, out: "", err: expect.stringContaining("restart it") });
});
