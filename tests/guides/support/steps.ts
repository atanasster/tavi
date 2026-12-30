import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { delay } from "@tavi/test-support";
import { expect, onTestFinished } from "vitest";

import type { Locator, Page } from "../../../scripts/docs/browser.mjs";
import { cli, MODEL, type TerminalSpec } from "../../../scripts/docs/session.mjs";
import { keyFile, ownerServing, ownerStopped, showFolderAs } from "./walk.js";

/**
 * What several guide walks do the same way: read the owner's chats and setup
 * checklist back, connect the model as a reader's `tavi setup` would, send a
 * message from the canvas's composer, and leave a run waiting on you.
 */

/** Runs a tavi command on the walk's data directory and returns what it printed (`walk.tavi`). */
type Tavi = (...args: string[]) => string;

export interface Chat {
  readonly taskId: string;
  readonly status: string;
  readonly chatKind?: string;
  readonly title?: string;
  readonly memoryMode?: string;
  readonly parentChatId?: string;
}

/** The chats and workers the owner keeps, newest first (`tavi tasks`). */
export const chats = (tavi: Tavi): Chat[] => (JSON.parse(tavi("tasks")) as { tasks: Chat[] }).tasks;

/** Home's task id. */
export function homeId(tavi: Tavi): string {
  const home = chats(tavi).find((chat) => chat.chatKind === "home");
  if (home === undefined) throw new Error("no Home chat yet");
  return home.taskId;
}

/** A setup step's state on the checklist (`tavi onboard status`): `done`, `todo`, `blocked` or `skipped`. */
export function checklistState(tavi: Tavi, kind: string): string | undefined {
  const status = JSON.parse(tavi("onboard", "status", "--format", "json")) as {
    readonly steps: readonly { readonly kind: string; readonly state: string }[];
  };
  return status.steps.find((step) => step.kind === kind)?.state;
}

/**
 * Connects the walks' OpenRouter model from the key file, as `tavi setup --non-interactive` does for a reader:
 * the key is never typed.
 */
export function connectModel(tavi: Tavi): void {
  tavi("setup", "--non-interactive", "--preset", "openrouter", "--key-file", keyFile, "--model", MODEL.main, "--fast-model", MODEL.fast);
}

/**
 * Runs `tavi run <prompt>` and leaves it waiting on you: it exits 3 while an approval waits and 7 while a
 * question does. Any other way of ending is a failure.
 */
export function leaveWaiting(tavi: Tavi, prompt: string): void {
  try {
    tavi("run", prompt);
  } catch (error) {
    const status = (error as { readonly status?: number }).status;
    if (status !== 3 && status !== 7) throw error;
    return;
  }
  throw new Error(`tavi run "${prompt}" finished instead of waiting on you`);
}

/** Dismisses Home's setup checklist when it shows: a reader who walked through Welcome has none over the chat. */
export async function dismissChecklist(page: Page): Promise<void> {
  const shown = await page
    .getByRole("heading", { name: /Setup checklist/ })
    .waitFor({ timeout: 8_000 })
    .then(
      () => true,
      () => false,
    );
  if (shown)
    await page
      .getByRole("button", { name: "Dismiss", exact: true })
      .first()
      .click({ timeout: 10_000 })
      .catch(() => undefined);
}

/** `question` asked in `tavi chat` on a terminal, until the turn says Done: the screen's lines. */
export function askInChat(
  walk: { terminal(spec: TerminalSpec & { readonly title: string }): Promise<string[]> },
  question: string,
): Promise<string[]> {
  return walk.terminal({
    title: "tavi chat",
    args: ["chat"],
    tty: true,
    input: [{ wait: 4 }, { text: question, wait: 1 }, { text: "\r" }, { until: "Done\\.", wait: 120 }],
  });
}

/** Tavi's latest answer, scrolled into view. */
export async function lastAnswer(page: Page): Promise<Locator> {
  const answer = page
    .locator("article")
    .filter({ has: page.getByRole("button", { name: /^Copy response/ }) })
    .last();
  await answer.scrollIntoViewIfNeeded();
  return answer;
}

const TURN_TIMEOUT_MS = MODEL.localOnly ? 360_000 : 180_000;
const SEND_TIMEOUT_MS = MODEL.localOnly ? 360_000 : 120_000;

/** Sends `text` from the chat's composer and waits for the approval card it leads to, settled with its decision buttons. */
export async function askForApproval(page: Page, text: string): Promise<void> {
  const composer = page.getByRole("textbox").last();
  await composer.fill(text);
  await composer.press("Enter");
  await page.getByText("Needs your approval").last().waitFor({ timeout: TURN_TIMEOUT_MS });
  await page.getByRole("button", { name: "Allow once" }).last().waitFor();
}

/** Until the chat's turn has ended: its header says ready (Home) or completed (any other chat). */
export async function turnEnded(page: Page): Promise<void> {
  await page
    .locator("main .task-header")
    .getByText(/^(ready|completed)$/)
    .first()
    .waitFor({ timeout: TURN_TIMEOUT_MS });
}

/** Allows the waiting card once, and waits for the turn it held to end. */
export async function allowOnce(page: Page): Promise<void> {
  await page.locator("section.round").last().getByRole("button", { name: "Allow once" }).click();
  await turnEnded(page);
}

/**
 * Clicks `decision` on the current approval card and waits for the turn's final answer,
 * automatically approving any follow-up tool rounds the model requests in the same turn.
 */
export async function approveAndWaitForAnswer(page: Page, decision: "Allow once" | "Allow for this chat"): Promise<void> {
  const answers = page.getByRole("button", { name: "Copy response" });
  const before = await answers.count();
  const box = page.locator(".composer-box textarea");
  await page.locator("section.round").last().getByRole("button", { name: decision }).click();
  const deadline = Date.now() + TURN_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const followUp = page.locator("section.round").last().getByRole("button", { name: "Allow once" });
    if (await followUp.isVisible().catch(() => false)) {
      await followUp.click().catch(() => undefined);
    }
    const count = await answers.count();
    const placeholder = (await box.getAttribute("placeholder")) ?? "";
    const pendingCard = await page
      .getByText("Needs your approval")
      .last()
      .isVisible()
      .catch(() => false);
    if (count > before && !/^Queue/.test(placeholder) && !pendingCard) return;
    await delay(1_000);
  }
  throw new Error(`Timed out after ${TURN_TIMEOUT_MS}ms waiting for answer after ${decision}`);
}

/**
 * Sends `text` from the composer and waits in a single loop for either an `"Allow once"`
 * approval card (clicking it as it appears) or a finished answer. Avoids stalling when a
 * previous chat grant already covers the follow-up tool call.
 */
export async function sendAndApproveIfAsked(page: Page, text: string): Promise<void> {
  const answers = page.getByRole("button", { name: "Copy response" });
  const before = await answers.count();
  const box = page.locator(".composer-box textarea");
  await box.fill(text);
  await box.press("Enter");
  const deadline = Date.now() + TURN_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const allow = page.locator("section.round").last().getByRole("button", { name: "Allow once" });
    if (await allow.isVisible().catch(() => false)) {
      await allow.click().catch(() => undefined);
    }
    const count = await answers.count();
    const placeholder = (await box.getAttribute("placeholder")) ?? "";
    const pendingCard = await page
      .getByText("Needs your approval")
      .last()
      .isVisible()
      .catch(() => false);
    if (count > before && !/^Queue/.test(placeholder) && !pendingCard) return;
    await delay(1_000);
  }
  throw new Error(`Timed out after ${TURN_TIMEOUT_MS}ms waiting for answer to "${text}"`);
}

/** The chat panel's tabs, by the words on them. */
type ChatPanelTabName = "Activity" | "Files" | "Setup";

/** Setup's sections, by their headings, and what each is in the page (`data-section`). */
const SETUP_SECTIONS = { Purpose: "instructions", Memory: "memory", "Other chats": "reach", Details: "details" } as const;

/**
 * The chat panel open on `tab`. Shut, the panel is one button ("Show this chat's panel", its name going on with what
 * waits: ", 2 new" or ", changed"); a tab's name goes on the same way, so each is matched by how it begins.
 */
async function openChatPanel(page: Page, tab: ChatPanelTabName): Promise<void> {
  const item = page.getByRole("tab", { name: new RegExp(`^${tab}(,|$)`) });
  const show = page.getByRole("button", { name: /^Show this chat's panel/ }).first();
  await item.or(show).first().waitFor();
  if (!(await item.isVisible())) await show.click();
  await item.click();
}

/** The chat panel's **Setup** tab with `section` open (one is open at a time, Purpose to begin with): answers the section. */
export async function openSetup(page: Page, section: keyof typeof SETUP_SECTIONS): Promise<Locator> {
  await openChatPanel(page, "Setup");
  const part = page.locator(`section.chat-setup-section[data-section="${SETUP_SECTIONS[section]}"]`);
  const heading = part.locator("button.chat-setup-toggle");
  if ((await heading.getAttribute("aria-expanded")) !== "true") await heading.click();
  await part.locator(".chat-setup-body").waitFor();
  return part;
}

/**
 * The chat's folder, in the chat panel's **Files** tab: opens the panel on that tab (opening the panel first where it
 * is shut) and answers the folder's section.
 */
export async function openChatFolder(page: Page): Promise<Locator> {
  await openChatPanel(page, "Files");
  const folder = page.locator(".chat-folder");
  await folder.waitFor();
  return folder;
}

/** Attaches `folder` inside `~/code` as read-write to a new chat, before its first message: from the **Chat files** chip in its header. */
export async function attachReadWrite(page: Page, folder: string): Promise<void> {
  await page.locator("button.folder-chip").click();
  const panel = page.locator(".folder-panel");
  await panel.getByRole("button", { name: /^Attach a folder/ }).click();
  await panel.getByRole("button", { name: "Open code" }).click();
  await panel.getByRole("button", { name: `Attach read-write: ${folder}` }).click();
  await panel.getByRole("button", { name: `Detach ${folder}` }).waitFor({ timeout: 15_000 });
  await panel.getByRole("button", { name: "Close", exact: true }).click();
}

/**
 * Matches a model's raw id or its catalog display name (e.g. `qwen4-35b` matches `Qwen4 35B-A3B`,
 * `google/gemini-3.8-flash` matches `Gemini 3.8 Flash`).
 */
export function modelTextMatcher(modelId: string): RegExp {
  const leaf = modelId.includes("/") ? modelId.slice(modelId.indexOf("/") + 1) : modelId;
  const tokens = leaf
    .split(/[-_]+/)
    .filter(Boolean)
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const escapedId = modelId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (tokens.length === 0) return new RegExp(escapedId, "i");
  return new RegExp(`${escapedId}|${tokens.join("[\\s\\-./]+")}`, "i");
}

/**
 * Scrolls a tool result's box (it scrolls inside itself) so the line holding `text` is at its top: where the step
 * points, whatever lines wrap above it.
 */
export async function scrollResultTo(result: Locator, text: string): Promise<void> {
  await result.evaluate((element, wanted) => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      const at = (node.textContent ?? "").indexOf(wanted);
      if (at < 0) continue;
      const range = document.createRange();
      range.setStart(node, at);
      range.setEnd(node, at + wanted.length);
      element.scrollTop += range.getBoundingClientRect().top - element.getBoundingClientRect().top - 8;
      return;
    }
  }, text);
}

/** Opens the chats list when the canvas has it folded away. */
export async function showChats(page: Page): Promise<void> {
  const show = page.getByRole("button", { name: "Show chats" });
  if (await show.isVisible()) await show.click();
}

/** What **New**, above the chats, begins. */
export async function beginChat(
  page: Page,
  entry: "New chat" | "New chat with a purpose…" | "Side chat of this one" | "Private chat" = "New chat",
): Promise<void> {
  await page.getByRole("button", { name: "New", exact: true }).first().click();
  await page.getByRole("menuitem", { name: entry, exact: true }).click();
}

/** Sends `text` from the composer and waits for its answer to finish: a new answer, and nothing left queued. */
export async function send(page: Page, text: string): Promise<void> {
  const box = page.locator(".composer-box textarea");
  const answers = page.getByRole("button", { name: "Copy response" });
  const before = await answers.count();
  await box.fill(text);
  await box.press("Enter");
  // An answer that never came, or never ended, because the turn stopped on an approval: say which, rather than only
  // that time ran out.
  const orApproval = async (error: unknown): Promise<never> => {
    const card = page.locator("section.round").filter({ hasText: "Needs your approval" }).last();
    if ((await card.count()) > 0) throw new Error(`"${text}" stopped on an approval: ${((await card.textContent()) ?? "").slice(0, 300)}`);
    throw error;
  };
  await expect
    .poll(() => answers.count(), { timeout: SEND_TIMEOUT_MS, interval: 1_000 })
    .toBeGreaterThan(before)
    .catch(orApproval);
  await expect
    .poll(async () => (await box.getAttribute("placeholder")) ?? "", { timeout: SEND_TIMEOUT_MS })
    .not.toMatch(/^Queue/)
    .catch(orApproval);
}

/** The chat panel's Setup tab on Details, its Technical details opened, until it shows the chat's id `id`. */
export async function showChatId(page: Page, id: string): Promise<void> {
  const details = await openSetup(page, "Details");
  const technical = details.locator("details.chat-panel-technical");
  if ((await technical.getAttribute("open")) === null) await technical.locator("summary").click();
  await page.getByText(id, { exact: true }).first().waitFor();
}

/** What the chat box asks for: its placeholder's first line, without the keys a keyboard adds under it. */
export const composerHint = async (page: Page): Promise<string> =>
  ((await page.locator(".composer-box textarea").getAttribute("placeholder")) ?? "").split("\n")[0] ?? "";

/**
 * Makes the system's temporary folder its real path (on macOS `/var/folders/…` is `/private/var/folders/…`), so the
 * throwaway data directory and the folders a walk makes there are spelled as the owner prints them and the pictures'
 * redaction finds them. Call it at the top of a walk that shows a folder's path.
 */
export function useRealTmpdir(): void {
  process.env["TMPDIR"] = realpathSync(tmpdir());
}

/** The owner's environment, as the session gives its children: none of the caller's TAVI_* settings, a fixed zone. */
function ownerEnv(): NodeJS.ProcessEnv {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("TAVI_")));
  return { ...env, TAVI_CREDENTIAL_KEYCHAIN: "off", TZ: "Europe/London", LANG: "en_US.UTF-8" };
}

const ownerRunning = (dataDir: string): boolean =>
  spawnSync("pgrep", ["-f", `serve .*--data-dir ${dataDir}$`], { encoding: "utf8" }).stdout.trim() !== "";

/**
 * Stops the walk's `tavi serve` and starts it again with `flags` (such as `--fs-root <dir>`), as a reader restarts
 * theirs with a new flag. Call it before the canvas is first opened. The new owner is stopped when the walk ends.
 */
export async function restartOwner(dataDir: string, flags: readonly string[]): Promise<void> {
  ownerStopped();
  spawnSync("pkill", ["-TERM", "-f", `serve .*--data-dir ${dataDir}$`]);
  for (let waited = 0; ownerRunning(dataDir); waited += 250) {
    if (waited > 30_000) throw new Error("the walk's owner did not stop");
    await delay(250);
  }
  const args = [cli, "serve", "--connection", MODEL.connection, "--model", MODEL.main, ...flags, "--data-dir", dataDir];
  const owner: ChildProcess = spawn(process.execPath, args, { env: ownerEnv(), stdio: ["ignore", "pipe", "pipe"] });
  onTestFinished(async () => {
    if (owner.exitCode !== null || owner.signalCode !== null) return;
    const ended = new Promise((resolve) => owner.once("exit", resolve));
    owner.kill("SIGTERM");
    const force = setTimeout(() => owner.kill("SIGKILL"), 15_000);
    await ended;
    clearTimeout(force);
    // A turn still running holds the owner's drain up to its deadline: longer than a hook's default ten seconds.
  }, 30_000);
  let seen = "";
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`tavi serve did not start: ${seen.slice(-400)}`)), 60_000);
    const read = (chunk: Buffer) => {
      seen += chunk.toString();
      if (/"serving": true/.test(seen)) {
        clearTimeout(timer);
        ownerServing();
        resolve();
      }
    };
    owner.stdout?.on("data", read);
    owner.stderr?.on("data", read);
    owner.once("exit", (code) => reject(new Error(`tavi serve exited ${code}: ${seen.slice(-400)}`)));
  });
}

/**
 * A folder of projects the walk makes, as a reader's `~/code`: `files` (paths relative to it, and their text) are
 * written into `<tmp>/tavi-guide-<slug>/code`, which is returned, and the folder is deleted when the walk ends. Its
 * path is the same on every run, so the pictures that show it do not change; `slug` keeps walks run together apart.
 */
export function projectsFolder(slug: string, files: Readonly<Record<string, string>>): string {
  const top = join(realpathSync(tmpdir()), `tavi-guide-${slug}`);
  rmSync(top, { recursive: true, force: true });
  const code = join(top, "code");
  mkdirSync(code, { recursive: true });
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(code, path)), { recursive: true });
    writeFileSync(join(code, path), text);
  }
  onTestFinished(() => rmSync(top, { recursive: true, force: true }));
  // The pages call the reader's project folder ~/code: so do the pictures, not the walk's temporary one.
  showFolderAs(code, "~/code");
  return code;
}
