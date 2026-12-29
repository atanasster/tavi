import { delay } from "@tavi/test-support";
import { describe, expect, it } from "vitest";

import { serverIdOf } from "../../src/shared/server-id.js";

describe("the id a server is looked up by", () => {
  it("is one, though the door and the hub first ask for it at once, and is made anew only where none can be read", async () => {
    const kept = new Map<string, string>();
    const settings = {
      get: async (key: string) => {
        await delay(1);
        return kept.get(key);
      },
      set: async (key: string, value: string) => {
        await delay(1);
        kept.set(key, value);
      },
    };
    const [door, hub] = await Promise.all([serverIdOf(settings), serverIdOf(settings)]);
    expect(door).toMatch(/^[0-9a-f]{16}$/);
    expect([hub, await serverIdOf(settings)]).toEqual([door, door]);
    kept.set("door.id", "not an id");
    expect(await serverIdOf(settings)).not.toBe(door);
  });
});
