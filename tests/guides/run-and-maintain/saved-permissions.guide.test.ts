import { expect } from "vitest";

import { spanning } from "../support/automation.js";
import { pressRow, settingGroup, settingRow } from "../support/settings.js";
import { askForApproval, dismissChecklist, turnEnded } from "../support/steps.js";
import { walkGuide } from "../support/walk.js";

interface Rules {
  readonly rules: readonly { readonly ruleId: string; readonly toolPattern: string; readonly decision: string; readonly source: string }[];
}
interface Grants {
  readonly grants: readonly { readonly grantId: string; readonly toolId: string; readonly taskId: string }[];
}

const rules = (walk: { taviJson<T>(...args: string[]): T }) => walk.taviJson<Rules>("permissions", "list").rules;
const grants = (walk: { taviJson<T>(...args: string[]): T }) => walk.taviJson<Grants>("permissions", "grants").grants;

/** The group of what an approval allowed for a chat. */
const FOR_NOW = "For one chat, or until tomorrow";

walkGuide("run-and-maintain/saved-permissions", {
  configured: true,
  model: true,
  steps: {
    "open-the-rules": async (walk) => {
      const page = await walk.open("/settings/permissions");
      const own = settingGroup(page, "You always allow");
      await settingRow(page, "Search the web", own).waitFor();
      // What Tavi comes with is folded under its count until opened.
      const shipped = page.locator("details.setting-fold");
      await shipped.locator("> summary").click();
      await shipped.locator(".setting-row").first().waitFor();
      const count = (source: string) => rules(walk).filter((rule) => rule.source === source).length;
      expect(await own.locator(".setting-row").count()).toBe(count("operator"));
      expect(await shipped.locator(".setting-row").count()).toBe(count("shipped"));
      // Every rule on one screen: the page is taller than the window.
      await page.setViewportSize({ width: 1280, height: 2400 });
      const span = await spanning(page, own, shipped);
      await walk.shot(span.box);
      await span.remove();
      await page.setViewportSize({ width: 1280, height: 800 });
      expect(rules(walk).some((rule) => rule.ruleId === "seeded-reminders" && rule.source === "operator")).toBe(true);
    },
    "check-the-untrusted-content-guard": async (walk) => {
      const page = await walk.page();
      const protection = settingGroup(page, "Protection");
      await protection.scrollIntoViewIfNeeded();
      await expect(settingRow(page, "Orders hidden in pages, mail and files", protection).textContent()).resolves.toContain("Asks you");
      await walk.shot(protection);
      expect(walk.tavi("permissions", "taint")).toMatch(/security\.taint = enforce/);
    },
    "see-what-a-chat-was-allowed": async (walk) => {
      // A grant to show: a chat whose file write was allowed for the rest of it.
      const page = await walk.open("/");
      await dismissChecklist(page);
      await page
        .getByRole("button", { name: /^New (side )?chat$/ })
        .first()
        .click();
      await askForApproval(page, "Write a file called notes.txt in this chat's folder containing the line: Buy milk.");
      await page.locator("section.round").last().getByRole("button", { name: "Allow for this chat" }).click();
      await turnEnded(page);
      expect(grants(walk).map((grant) => grant.toolId)).toEqual(["fs.write"]);
      await walk.open("/settings/permissions");
      const allowed = settingGroup(page, FOR_NOW);
      await settingRow(page, "Write files in its folders", allowed).waitFor();
      await allowed.scrollIntoViewIfNeeded();
      await walk.shot(allowed);
    },
    "revoke-a-grant": async (walk) => {
      const page = await walk.page();
      await pressRow(page, "Write files in its folders", "Ask again");
      await expect.poll(() => grants(walk).length, { timeout: 15_000 }).toBe(0);
      await settingRow(page, "Nothing now", settingGroup(page, FOR_NOW)).waitFor();
      const screen = await walk.terminal({ title: "tavi permissions grants", args: ["permissions", "grants"], lines: 4 });
      expect(screen.join("\n")).toContain("no chat grants");
    },
    "add-a-rule-of-your-own": async (walk) => {
      const screen = await walk.terminal({
        title: "tavi permissions add",
        args: ["permissions", "add", "--tool", "browser.*", "--decision", "ask", "--note", "Ask before every browser step"],
        lines: 4,
      });
      expect(screen.join("\n")).toMatch(/added rule-.*ask browser\.\*/);
      expect(rules(walk).some((rule) => rule.toolPattern === "browser.*" && rule.decision === "ask" && rule.source === "operator")).toBe(
        true,
      );
    },
    "override-a-shipped-rule": async (walk) => {
      const screen = await walk.terminal({
        title: "tavi permissions rm",
        args: ["permissions", "rm", "shipped-browser-submit"],
        tty: true,
        // Typed into, the refusal's exit status (2) is not a failed run: it is what the step shows.
        input: [{ until: "is shipped with tavi", wait: 30 }],
        lines: 4,
      });
      expect(screen.join("\n")).toMatch(/is shipped with tavi; override it with a deny or ask rule/);
      expect(rules(walk).some((rule) => rule.ruleId === "shipped-browser-submit")).toBe(true);
    },
  },
});
