import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { sha256Hex } from "@tavi/node-kit";

/**
 * Sign-in links for a web UI that a service manager runs, which has no terminal to print one at. Whoever may write the
 * data directory leaves a link's digest there, and the web UI takes the link once: the token itself is on no disk.
 *
 * Before one is left, the page proves that it is this data directory's: another program of this computer, or another
 * account's, may have the port, and would read the token from the address it was opened with.
 */

const uiDirectory = (dataDirectory: string): string => join(dataDirectory, "ui");
const linksDirectory = (dataDirectory: string): string => join(uiDirectory(dataDirectory), "links");
const keyPath = (dataDirectory: string): string => join(uiDirectory(dataDirectory), "page.key");

const DIGEST = /^[0-9a-f]{64}$/u;
/** Where the web UI proves whose it is, and what a question to it looks like: 32 random bytes, in base64url. */
export const UI_PROOF_PATH = "/proof";
const NONCE = /^[\w-]{43}$/u;

const readOr = (path: string): string | undefined => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
};

/** The page's origin is part of the proof: a program on another port cannot pass on the question and give the answer as its own. */
const proofOf = (key: string, nonce: string, origin: string): string =>
  createHmac("sha256", key).update(`${nonce}\n${origin}`).digest("base64url");

/** What the web UI at `origin` answers to `nonce`; undefined for no question, or where nobody made this data directory's key. */
export function uiProof(dataDirectory: string, nonce: string, origin: string): string | undefined {
  const key = NONCE.test(nonce) ? readOr(keyPath(dataDirectory)) : undefined;
  return key === undefined || key === "" ? undefined : proofOf(key, nonce, origin);
}

/** Whether the web UI of this data directory answers at `origin`. */
export async function isUiAt(dataDirectory: string, origin: string): Promise<boolean> {
  mkdirSync(uiDirectory(dataDirectory), { recursive: true, mode: 0o700 });
  try {
    writeFileSync(keyPath(dataDirectory), randomBytes(32).toString("base64url"), { mode: 0o600, flag: "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  const nonce = randomBytes(32).toString("base64url");
  const expected = uiProof(dataDirectory, nonce, origin);
  if (expected === undefined) return false;
  try {
    const response = await fetch(`${origin}${UI_PROOF_PATH}?nonce=${nonce}`, { signal: AbortSignal.timeout(2_000), redirect: "error" });
    if (!response.ok || Number(response.headers.get("content-length") ?? Infinity) > 100) {
      await response.body?.cancel();
      return false;
    }
    const given = Buffer.from(await response.text());
    const wanted = Buffer.from(expected);
    return given.length === wanted.length && timingSafeEqual(given, wanted);
  } catch {
    return false;
  }
}

interface LeftLink {
  /** The one address it opens. */
  readonly origin: string;
  readonly expiresAt: number;
}

function linkIn(directory: string, digest: string): LeftLink | undefined {
  if (!DIGEST.test(digest)) return undefined;
  const [origin, expiresAt] = (readOr(join(directory, digest)) ?? "").split("\n");
  return origin === undefined || !Number.isSafeInteger(Number(expiresAt)) || Number(expiresAt) <= 0
    ? undefined
    : { origin, expiresAt: Number(expiresAt) };
}

/** Leaves a link that opens the web UI at `origin` until `ttlMs` from now, and clears the ones whose time has passed. */
export function leaveUiLink(dataDirectory: string, origin: string, ttlMs: number, now: number = Date.now()): string {
  const directory = linksDirectory(dataDirectory);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  for (const name of readdirSync(directory))
    if (!((linkIn(directory, name)?.expiresAt ?? 0) > now)) rmSync(join(directory, name), { force: true });
  const token = randomBytes(32).toString("base64url");
  writeFileSync(join(directory, sha256Hex(token)), `${origin}\n${String(now + ttlMs)}`, { mode: 0o600, flag: "wx" });
  return `${origin}/#${token}`;
}

/**
 * Takes the link with this digest that was left for `origin`: when it expires, or undefined where there is none to take.
 * Whoever removes its file has it, so one link opens one session whichever web UIs of this data directory are asked.
 */
export function takeUiLink(dataDirectory: string, digest: string, origin: string): number | undefined {
  const directory = linksDirectory(dataDirectory);
  const link = linkIn(directory, digest);
  if (link?.origin !== origin) return undefined;
  try {
    unlinkSync(join(directory, digest));
  } catch {
    // Another took it first, or this web UI may not write here: a link that cannot be taken once is not taken.
    return undefined;
  }
  return link.expiresAt;
}
