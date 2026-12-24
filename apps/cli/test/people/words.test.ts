import type { PeopleLinkResult } from "@tavi/contracts";
import { describe, expect, it } from "vitest";

import { linkText } from "../../src/features/people/words.js";
import { loadedWordsIn, pageIn } from "../../src/shared/terminal-words.js";

describe("a link at the terminal", () => {
  it("is whole on its line however narrow the terminal, the words around it wrapped", async () => {
    const token = "k".repeat(43);
    const made: PeopleLinkResult = {
      id: "invite-1",
      kind: "invite",
      name: "Мария",
      expiresAt: "2026-03-08T08:00:00.000Z",
      token,
      urls: ["http://192.168.1.10:8790"],
    };
    const t = await loadedWordsIn("bg");
    const lines = linkText(made, t, (words) => pageIn(t, words, 40)).split("\n");
    expect(lines).toContain(`  http://192.168.1.10:8790/#join=${token}`);
    expect(lines.length).toBeGreaterThan(2);
    for (const line of lines.filter((one) => !one.includes("http"))) expect(line.length).toBeLessThanOrEqual(40);
  });
});
