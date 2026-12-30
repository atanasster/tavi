import { describe, expect, it } from "vitest";

import { sessionFilters } from "../../../src/features/sessions/sessions.js";

describe("a search in the sidebar", () => {
  it("parses prefixes and keeps ordinary keywords", () => {
    expect(sessionFilters("origin:schedule broken report status:failed")).toEqual({
      origin: ["schedule"],
      status: ["failed"],
      query: "broken report",
    });
    expect(() => sessionFilters("status:bogus")).toThrow(/Unknown status/);
  });
});
