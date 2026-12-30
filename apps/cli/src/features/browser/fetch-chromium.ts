import { statfs } from "node:fs/promises";
import { homedir } from "node:os";

import { TaviError, keyedError, keyedRefusedEarly } from "@tavi/contracts";
import { errorMessage } from "@tavi/contracts/util";
import type { ChromiumProgress } from "./lazy.js";

/**
 * The browser, downloaded when a chat first opens one. An install comes without it, since many never use it and it is
 * as large as the rest of Tavi: the browser's tools are offered all the same, their question says what the first use
 * downloads, and the call that needs it waits while its chat's line says how far it is.
 */

/** What the download takes, about, as its question says it: Chromium and its headless shell. */
export const CHROMIUM_MEGABYTES = 300;
const NOT_BEGUN: ChromiumProgress = { percent: 0, megabytes: CHROMIUM_MEGABYTES };
/** Below this much free disk it is not begun: unpacked, the two take most of it. */
const NEEDED_BYTES = 1_500_000_000;
/** How long a call waits for it: less than a tool call may take, so that the call itself says it goes on. */
const WAIT_MS = 100_000;
/** After one that failed, the browser's tools are not offered for this long: a computer that is offline is not asked at every turn. */
const RETRY_MS = 10 * 60_000;
/** How often a chat's line changes, at most. */
const LINE_MS = 1_000;

/**
 * Whether a chat's first use of the browser may download it. Not on a small device, nor on a Raspberry Pi, which has
 * little room for one, until its operator says so; and nowhere the operator said not to (`TAVI_BROWSER_DOWNLOAD`).
 */
export const mayDownloadChromium = (on: {
  readonly device: boolean;
  readonly raspberryPi: boolean;
  readonly setting: string | undefined;
}): boolean => !on.device && on.setting !== "0" && (!on.raspberryPi || on.setting === "1");

/** Whose call waits. */
interface ChromiumWaiter {
  readonly taskId: string;
  readonly workspaceId: string;
  readonly principalId?: string | undefined;
}

type ChromiumLine = (progress: ChromiumProgress | undefined) => void;

export interface ChromiumFetcherOptions {
  /** Whether a browser is here, whole. */
  readonly installed: () => Promise<boolean>;
  /** Whether Playwright is there to download with, and this owner may. */
  readonly possible: () => boolean;
  readonly install: (onProgress: (progress: ChromiumProgress) => void) => Promise<void>;
  /** What sets the line of a chat that waits, in its reader's language; undefined clears it. */
  readonly lineOf: (waiter: ChromiumWaiter) => Promise<ChromiumLine>;
  readonly log: { readonly info: (message: string) => void; readonly warn: (message: string, fields: Record<string, unknown>) => void };
  readonly freeBytes?: () => Promise<number | undefined>;
  readonly now?: () => number;
  readonly waitMs?: number;
}

export interface ChromiumFetcher {
  /** Whether a chat may be offered the browser: it is here, or can be downloaded. */
  readonly offered: () => Promise<boolean>;
  /** Whether the next use of the browser downloads it, as last looked. */
  readonly downloads: () => boolean;
  /** Resolves once the browser is here; rejects where it could not be downloaded, or still is after the wait. */
  readonly ensure: (waiter?: ChromiumWaiter) => Promise<void>;
}

export function createChromiumFetcher(options: ChromiumFetcherOptions): ChromiumFetcher {
  const now = options.now ?? Date.now;
  const freeBytes = options.freeBytes ?? homeFreeBytes;
  let here = false;
  let looked = false;
  let failed: { readonly at: number; readonly error: TaviError } | undefined;
  let fetching: Promise<unknown> | undefined;
  let progress: ChromiumProgress = NOT_BEGUN;
  /** The lines of the chats that wait for it. */
  const waiting = new Set<ChromiumLine>();

  const isHere = async (): Promise<boolean> => {
    here = await options.installed();
    looked = true;
    return here;
  };
  const mayFetch = (): boolean => options.possible() && (failed === undefined || now() - failed.at >= RETRY_MS);
  const show = (): void => {
    for (const line of waiting) line(progress);
  };

  const download = async (): Promise<void> => {
    const free = await freeBytes();
    if (free !== undefined && free < NEEDED_BYTES)
      throw keyedRefusedEarly("CAPABILITY_MISSING", "error.browser.noRoom", { megabytes: String(Math.round(NEEDED_BYTES / 1_000_000)) });
    options.log.info("downloading the browser, which a chat needs for the first time");
    let shownAt = 0;
    await options.install((next) => {
      progress = next;
      if (now() - shownAt < LINE_MS) return;
      shownAt = now();
      show();
    });
    if (!(await isHere())) throw new Error("the download ended without a browser");
    options.log.info("the browser is downloaded");
  };

  return {
    offered: async () => (await isHere()) || fetching !== undefined || mayFetch(),
    downloads: () => looked && !here && mayFetch(),
    ensure: async (waiter) => {
      if (fetching === undefined) {
        if (here || (await isHere()) || !options.possible()) return;
        if (!mayFetch() && failed !== undefined) throw failed.error;
      }
      fetching ??= download()
        .then(
          () => (failed = undefined),
          (reason: unknown) => {
            options.log.warn("the browser could not be downloaded", { error: errorMessage(reason) });
            const error =
              reason instanceof TaviError
                ? reason
                : keyedError(
                    "CAPABILITY_MISSING",
                    "error.browser.notDownloaded",
                    { reason: errorMessage(reason) },
                    { details: { refused: true } },
                  );
            failed = { at: now(), error };
            throw error;
          },
        )
        .finally(() => {
          fetching = undefined;
          progress = NOT_BEGUN;
        });
      // Whoever waits gets the failure; one that nobody waits for any more is in the log.
      fetching.catch(() => undefined);
      const line = waiter === undefined ? undefined : await options.lineOf(waiter);
      if (line !== undefined) {
        waiting.add(line);
        line(progress);
      }
      let timer: NodeJS.Timeout | undefined;
      const late = new Promise<"late">((settle) => (timer = setTimeout(() => settle("late"), options.waitMs ?? WAIT_MS)));
      try {
        if ((await Promise.race([fetching, late])) === "late")
          throw keyedRefusedEarly("UNAVAILABLE", "error.browser.stillDownloading", {
            percent: String(progress.percent),
          });
      } finally {
        clearTimeout(timer);
        if (line !== undefined) {
          waiting.delete(line);
          line(undefined);
        }
      }
    },
  };
}

/** The free disk where Playwright keeps its browsers, or undefined where that cannot be read. */
async function homeFreeBytes(): Promise<number | undefined> {
  try {
    const { bavail, bsize } = await statfs(process.env["PLAYWRIGHT_BROWSERS_PATH"] ?? homedir());
    return bavail * bsize;
  } catch {
    return undefined;
  }
}
