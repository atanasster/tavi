import type { Person } from "@tavi/contracts";
import { describe, expect, it } from "vitest";

import { mayAdminister } from "../../src/features/hub/mode.js";

const roles: Readonly<Record<string, Person["role"]>> = { operator: "admin", "p-ana": "admin", "p-sam": "member" };
const people = {
  get: async (_workspaceId: string, principalId: string) => {
    const role = roles[principalId];
    return role === undefined ? undefined : ({ principalId, role } as Person);
  },
};
const may = async (mode: string | undefined, principalId: string): Promise<boolean> =>
  await mayAdminister({ getMeta: async () => mode }, people, "default", principalId);

describe("who may do what is an admin's in a household", () => {
  it("is an admin while the hub is on, and nobody it does not know", async () => {
    expect([await may("hub", "operator"), await may("hub", "p-ana")]).toEqual([true, true]);
    expect([await may("hub", "p-sam"), await may("hub", "p-stranger")]).toEqual([false, false]);
  });

  it("is anyone while it is off", async () => {
    for (const mode of ["solo", undefined]) expect(await may(mode, "p-sam")).toBe(true);
  });
});
