import { expect } from "vitest";

import { plugin, ready, toolsCalled } from "../support/extend.js";
import { chats, dismissChecklist, restartOwner, send } from "../support/steps.js";
import { pressRow } from "../support/settings.js";
import { walkGuide } from "../support/walk.js";

const ID = "acme.units";

walkGuide("extend/install-a-plugin", {
  configured: true,
  model: true,
  steps: {
    "install-the-folder": async (walk) => {
      // The terminal runs at the repository's root, as the reader's copy of it.
      const screen = await walk.terminal({ title: "tavi plugins install", args: ["plugins", "install", "examples/plugins/acme-units"] });
      expect(screen.join("\n")).toContain("installed acme.units@0.1.0 (proposed)");
      expect(plugin(walk, ID)?.versions).toEqual([expect.objectContaining({ version: "0.1.0", reviewState: "proposed" })]);
    },
    "read-what-it-declares": async (walk) => {
      const screen = await walk.terminal({ title: "tavi plugins show", args: ["plugins", "show", ID] });
      expect(screen.join("\n")).toMatch(/acme\.units\.convert\s+read-only/);
    },
    "approve-and-enable-it": async (walk) => {
      const page = await walk.open("/settings/advanced/plugins");
      await pressRow(page, "Units 0.1.0", "Review…");
      const review = page.getByRole("dialog");
      await review.getByText("acme.units.convert").waitFor();
      await walk.shot(review);
      await review.getByRole("button", { name: "Approve 0.1.0", exact: true }).click();
      await expect.poll(() => plugin(walk, ID)?.versions[0]?.reviewState, { timeout: 15_000 }).toBe("approved");
      await page.locator(`[id="plugin-row-${ID}"]`).getByRole("switch").click();
      await expect.poll(() => plugin(walk, ID)?.enabled, { timeout: 15_000 }).toBe(true);
    },
    "restart-tavi": async (walk) => {
      await restartOwner(walk.dataDir, []);
      await ready(walk, ID);
      const screen = await walk.terminal({ title: "tavi plugins show", args: ["plugins", "show", ID] });
      expect(screen.join("\n")).toContain("ready in the running owner");
    },
    "use-it-in-a-chat": async (walk) => {
      const page = await walk.open("/");
      await dismissChecklist(page);
      await page
        .getByRole("button", { name: /^New (side )?chat$/ })
        .first()
        .click();
      await send(page, "How many miles is 42 km? Use the unit converter.");
      const taskId = chats(walk.tavi).find((chat) => chat.chatKind !== "home")?.taskId ?? "";
      expect(toolsCalled(walk, taskId)).toContain("acme.units.convert");
      // Read-only: nothing waited on you.
      expect(walk.taviJson<{ rows: readonly unknown[] }>("approvals", "list").rows).toEqual([]);
      await walk.shot(undefined, { mask: [page.locator("main .markdown")] });
    },
    "turn-it-off-or-remove-it": async (walk) => {
      const page = await walk.open("/settings/advanced/plugins");
      const row = page.locator(`[id="plugin-row-${ID}"]`);
      const dialog = page.getByRole("dialog");
      await row.getByRole("switch").click();
      await dialog.getByText("These stop:").waitFor();
      await walk.shot(dialog);
      await dialog.getByRole("button", { name: "Turn off", exact: true }).click();
      await expect.poll(() => plugin(walk, ID)?.enabled, { timeout: 15_000 }).toBe(false);
      await dialog.waitFor({ state: "detached" });
      await row.locator('button[aria-haspopup="menu"]').click();
      await page.getByRole("menuitem", { name: "Remove…" }).click();
      await dialog.getByRole("button", { name: "Remove", exact: true }).click();
      await expect.poll(() => plugin(walk, ID), { timeout: 15_000 }).toBeUndefined();
    },
  },
});
