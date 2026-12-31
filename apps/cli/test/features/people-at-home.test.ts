import type { Person } from "@tavi/contracts";
import { describe, expect, it } from "vitest";

import { peopleAtHome } from "../../src/features/hub/mode.js";

const person = (principalId: string, over: Partial<Person> = {}) =>
  ({ principalId, primary: false, state: "active", role: "member", ...over }) as Person;
const PEOPLE = [
  person("operator", { primary: true, role: "admin" }),
  person("p-ana", { role: "admin" }),
  person("p-sam"),
  person("p-new", { state: "no-sign-in" }),
];
const read = async (accountsOn: boolean) =>
  await peopleAtHome({ getMeta: async () => (accountsOn ? "hub" : undefined) }, { list: async () => PEOPLE });

describe("the household as it was last read", () => {
  it("is whoever has an account, and the admins among them", async () => {
    const { isAdmin, isHere } = await read(true);
    expect(["operator", "p-ana", "p-sam", "p-new", "p-gone", "household"].map((id) => [isHere(id), isAdmin(id)])).toEqual([
      ...[
        [true, true],
        [true, true],
        [true, false],
      ],
      ...[
        [false, false],
        [false, false],
        [false, false],
      ],
    ]);
  });

  it("is with the hub off one person, whoever else writes in from a channel", async () => {
    const { isAdmin, isHere } = await read(false);
    expect(["operator", "p-sam"].map(isHere)).toEqual([true, false]);
    expect([isAdmin("operator"), isAdmin("household")]).toEqual([true, false]);
  });
});
