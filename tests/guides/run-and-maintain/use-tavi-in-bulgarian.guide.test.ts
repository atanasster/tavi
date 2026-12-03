import { expect } from "vitest";

import { bg } from "../../../apps/ui/src/locales/bg.js";
import { CORE_BG } from "../../../packages/contracts/src/locales/core-bg.js";
import type { Page } from "../../../scripts/docs/browser.mjs";
import { connectModel } from "../support/steps.js";
import { PLACEHOLDER_NAME, addBot, askToSend, lastSend, pairByCode, sentSince } from "../support/telegram.js";
import { walkGuide } from "../support/walk.js";

const SLUG = "run-and-maintain/use-tavi-in-bulgarian";

/**
 * The one walk that runs in Bulgarian: its first step chooses `bg` in `tavi onboard`, so `workspace.locale` is `bg` in
 * this walk's own data directory only, and every other walk stays in English. The canvas's labels are read from its
 * Bulgarian catalogue, so a reworded label moves the walk with it.
 */

/** The person's Telegram bot is needed for step 4 only: without it, that step stays unwalked and the rest still run. */
const withTelegram = (process.env["TAVI_GUIDE_PROVIDED"] ?? "").split(",").includes("telegram");

interface Settings {
  readonly settings: { readonly locale?: string };
  readonly effective: { readonly locale?: string };
}

/** Sends `text` from the chat's composer and waits for Tavi's answer (the Bulgarian twin of the shared `send`). */
async function send(page: Page, text: string): Promise<void> {
  const box = page.locator(".composer-box textarea");
  const answers = page.getByRole("button", { name: bg["chat.actions.copyResponse"] });
  const before = await answers.count();
  await box.fill(text);
  await box.press("Enter");
  await expect.poll(() => answers.count(), { timeout: 120_000, interval: 1_000 }).toBeGreaterThan(before);
}

/** Hides Home's setup checklist when it shows, as a reader who walked through Welcome has none over the chat. */
async function dismissChecklist(page: Page): Promise<void> {
  const shown = await page
    .getByRole("heading", { name: bg["center.onboarding.title"] })
    .waitFor({ timeout: 8_000 })
    .then(
      () => true,
      () => false,
    );
  if (shown)
    await page
      .getByRole("button", { name: bg["center.onboarding.dismiss"], exact: true })
      .first()
      .click({ timeout: 10_000 })
      .catch(() => undefined);
}

/** The newest chat Telegram started, by its task id (`tavi tasks`). */
function telegramChat(walk: { tavi(...args: string[]): string }): string {
  const tasks = (JSON.parse(walk.tavi("tasks")) as { tasks: readonly { taskId: string; chatKind?: string }[] }).tasks;
  const chat = tasks.find((task) => task.chatKind !== "home" && JSON.stringify(task).includes("telegram"));
  if (chat === undefined) throw new Error("no chat from Telegram yet");
  return chat.taskId;
}

walkGuide(SLUG, {
  configured: false,
  model: true,
  timeoutMs: 30 * 60_000,
  steps: {
    "choose-bulgarian-when-you-set-up": async (walk) => {
      const screen = await walk.terminal({
        title: "tavi onboard",
        args: ["onboard"],
        tty: true,
        input: [{ until: "Език", wait: 30 }, { text: "2", wait: 1 }, { text: "\r" }, { until: "Език: Български", wait: 30 }, { wait: 3 }],
        cols: 110,
      });
      const text = screen.join("\n");
      expect(text).toContain("Language / Език");
      expect(text).toContain("Език: Български");
      expect(walk.taviJson<Settings>("config", "get").settings.locale).toBe("bg");
      // The model the rest of the walk talks to: connected from the key file, as the reader's own setup would go on to do.
      connectModel(walk.tavi);
    },
    "change-it-in-settings": async (walk) => {
      const page = await walk.open("/settings/general");
      const picker = page.getByRole("combobox", { name: bg["settings.language.label"] });
      await picker.waitFor({ timeout: 30_000 });
      // The picker is a listbox button: it shows the language it is set to.
      await expect.poll(async () => (await picker.textContent()) ?? "", { timeout: 15_000 }).toContain("Български");
      await page.getByRole("heading", { name: bg["settings.general.title"] }).first().waitFor();
      await walk.shot();
    },
    "chat-in-bulgarian": async (walk) => {
      const page = await walk.open("/");
      await dismissChecklist(page);
      await send(page, "Предложи ми разходка от 30 минути в събота сутрин, в два реда.");
      // The answer is the model's: its words are masked from the change check, and it must be in Cyrillic.
      const answer = page.locator("main .markdown").last();
      await expect.poll(async () => /[а-яА-Я]{3}/.test((await answer.textContent()) ?? "")).toBe(true);
      await walk.shot(undefined, { mask: [page.locator("main .markdown")] });
    },
    "write-to-tavi-from-telegram": async (walk) => {
      if (!withTelegram) {
        walk.unwalked("needs the person's Telegram bot (--provided telegram): its picture waits for their retake");
        return;
      }
      await addBot(walk);
      await pairByCode(walk, SLUG, { name: PLACEHOLDER_NAME });
      const since = lastSend(walk);
      await askToSend(walk, SLUG, "Какво да сготвя довечера? Отговори в два реда.");
      await sentSince(walk, since);
      const page = await walk.open(`/tasks/${telegramChat(walk)}`);
      await page.getByRole("button", { name: bg["chat.actions.copyResponse"] }).first().waitFor({ timeout: 60_000 });
      await walk.shot(undefined, { mask: [page.locator("main .markdown")] });
    },
    "use-the-terminal-in-bulgarian": async (walk) => {
      const screen = await walk.terminal({ title: "tavi onboard status", args: ["onboard", "status"], cols: 110 });
      const text = screen.join("\n");
      expect(text).toContain(CORE_BG["cli.onboard.setup"].split("{")[0]);
      // --format json stays English: the steps' kinds and states are the same words in every language.
      const status = walk.taviJson<{ steps: readonly { kind: string; state: string }[] }>("onboard", "status");
      expect(status.steps.find((step) => step.kind === "model")?.state).toBe("done");
    },
  },
});
