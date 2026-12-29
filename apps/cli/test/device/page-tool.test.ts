import type { InvocationContext } from "@tavi/contracts";
import { ToolRegistry } from "@tavi/runtime";
import { describe, expect, it } from "vitest";

import { registerPageTool } from "../../src/features/device/page-tool.js";
import { OWN_DEVICE } from "../../src/features/device/holder.js";

/** What a model does with a device's pages, when somebody asks in words of their own. */

const context = { workspaceId: "default", principalId: "operator", runId: "desk" } as InvocationContext;
const did: unknown[] = [];
const registry = new ToolRegistry();
registerPageTool(registry, {
  pages: {
    has: (deviceId) => deviceId === "desk",
    saidIn: async ({ runId }, command) => {
      if (runId !== "desk") return undefined;
      did.push(command);
      return { done: "removed", page: "Bitcoin" };
    },
  },
});
const tool = registry.get("screen.pages");
const calls = async (input: unknown, asks = context): Promise<unknown> =>
  await tool?.handler({ input, context: asks, signal: new AbortController().signal } as never);

describe("the tool for a device's pages", () => {
  it("is offered where a device has pages, and says what came of it", async () => {
    const offered = async (deviceId?: string): Promise<boolean> =>
      (await registry.listOffered({ workspaceId: "default", deviceId } as never)).some(({ id }) => id === "screen.pages");
    expect([await offered("desk"), await offered("shelf"), await offered()]).toEqual([true, false, false]);
    expect(await calls({ do: "remove", name: "the price of Bitcoin" })).toEqual({ done: "removed", page: "Bitcoin" });
    await calls({ do: "remove", name: "времето в София" });
    await calls({ do: "put back" });
    await calls({ do: "keep" });
    await calls({ do: "clock", name: "Bitcoin" });
    await calls({ do: "new page" });
    await calls({ do: "call it", name: "Trip to Rome" });
    expect(did).toEqual([
      { do: "remove", called: "bitcoin" },
      { do: "remove", called: "софия" },
      { do: "back" },
      { do: "keep" },
      { do: "clock" },
      { do: "new" },
      { do: "name", name: "Trip to Rome" },
    ]);
    await expect(calls({ do: "call it" })).rejects.toThrow("say which");
  });

  it("is offered in Home where the owner's own device has such a screen", async () => {
    const own = new ToolRegistry();
    registerPageTool(own, { pages: { has: (deviceId) => deviceId === OWN_DEVICE, saidIn: async () => undefined } });
    const offered = async (task: unknown): Promise<boolean> =>
      (await own.listOffered({ workspaceId: "default", task } as never)).some(({ id }) => id === "screen.pages");
    expect([await offered({ chatKind: "home" }), await offered({}), await offered(undefined)]).toEqual([true, false, false]);
  });

  it("is no read that may be done twice, or beside another", () => {
    expect(tool?.annotations).toMatchObject({ readOnly: false, idempotent: false });
  });

  it("says so in a chat that is of no such device", async () => {
    await expect(calls({ do: "remove" }, { ...context, runId: "typed" } as InvocationContext)).rejects.toThrow("whose screen has pages");
    await expect(calls({ do: "burn" })).rejects.toThrow("screen.pages");
  });
});
