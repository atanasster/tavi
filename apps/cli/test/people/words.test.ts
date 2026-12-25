import type { PeopleLinkResult } from "@tavi/contracts";
import { describe, expect, it } from "vitest";

import { linkText, linkUrl } from "../../src/features/people/words.js";
import { loadedWordsIn, pageIn } from "../../src/shared/terminal-words.js";

describe("a link at the terminal", () => {
  const token = "k".repeat(43);
  const made: PeopleLinkResult = {
    id: "invite-1",
    kind: "invite",
    name: "Мария",
    expiresAt: "2026-03-08T08:00:00.000Z",
    token,
    urls: ["http://192.168.1.10:8790"],
  };

  it("opens at home, and in the tailnet when it can, with a word on which is which", async () => {
    const t = await loadedWordsIn("en");
    const [home, tailnet] = ["http://192.168.1.10:8790", "https://study.example-tailnet.ts.net"];
    const lines = (urls: readonly string[]) =>
      linkText({ ...made, urls }, t, (words) => words)
        .split("\n")
        .slice(1);
    expect(lines([tailnet, home])).toEqual([
      `  ${home}/#join=${token}`,
      "On a device in your tailnet, away from home too:",
      `  ${tailnet}/#join=${token}`,
    ]);
    expect(linkUrl({ urls: [tailnet, home] })).toBe(home);
    expect(lines([tailnet])).toEqual(["On a device in your tailnet, away from home too:", `  ${tailnet}/#join=${token}`]);
    expect(lines([])).toEqual([`  /#join=${token}`, expect.stringContaining("no home network")]);
  });

  it("is whole on its line however narrow the terminal, the words around it wrapped", async () => {
    const t = await loadedWordsIn("bg");
    const lines = linkText(made, t, (words) => pageIn(t, words, 40)).split("\n");
    expect(lines).toContain(`  http://192.168.1.10:8790/#join=${token}`);
    expect(lines.length).toBeGreaterThan(2);
    for (const line of lines.filter((one) => !one.includes("http"))) expect(line.length).toBeLessThanOrEqual(40);
  });
});
