import type { UiSignedInAnswer } from "@tavi/contracts";

import { LOCALE_STORAGE_KEY, PSEUDO_STORAGE_KEY } from "../../lib/i18n.js";
import { readStored, readStoredJson, removeStored, writeStored, writeStoredJson } from "../../lib/storage.js";
import { TOKEN_KEY } from "../display/token.js";
import { SESSION_SECRET_KEY } from "./start.js";

/**
 * What this browser remembers of the people who sign in on it: their names, for the sign-in page's tiles, and whose
 * the rest of what it keeps is (the open chat, what was seen). The names are a convenience and hold no secret.
 */

const NAMES_KEY = "tavi.people.names";
const PERSON_KEY = "tavi.people.last";
const NOTICE_KEY = "tavi.people.notice";
/** The most names kept, the latest first. */
const NAMES_MAX = 8;

/** Kept whoever is signed in: the browser's own, or the screen's. */
const EVERYBODYS: ReadonlySet<string> = new Set([NAMES_KEY, PERSON_KEY, LOCALE_STORAGE_KEY, PSEUDO_STORAGE_KEY, TOKEN_KEY]);

/** The names that signed in here before, the latest first. */
export function namesSeen(): readonly string[] {
  const names = readStoredJson(NAMES_KEY);
  return Array.isArray(names) ? names.filter((name): name is string => typeof name === "string" && name !== "").slice(0, NAMES_MAX) : [];
}

/**
 * What this tab and this browser keep is this person's from now on: what somebody else left is forgotten. Each keeps
 * its own word for whose it is, since another tab may have changed hands first. Answers whether this tab did.
 */
function keepFor(id: string, { browserUnknown }: { readonly browserUnknown: "theirs" | "somebody else's" }): boolean {
  const tab = readStored(PERSON_KEY, "session");
  const last = readStored(PERSON_KEY) ?? (browserUnknown === "theirs" ? id : undefined);
  if (last !== id) forgetIn("local");
  const changedHands = (tab ?? last) !== id;
  if (changedHands) {
    // The session is the new person's already, or about to be.
    const secret = readStored(SESSION_SECRET_KEY, "session");
    forgetIn("session");
    if (secret !== undefined) writeStored(SESSION_SECRET_KEY, secret, "session");
  }
  writeStored(PERSON_KEY, id);
  writeStored(PERSON_KEY, id, "session");
  // A tab that was nobody's was opened at the address the new person chose.
  return changedHands && tab !== undefined;
}

/** Somebody signed in here: their name is kept for the tiles. Answers whether this tab was somebody else's. */
export function rememberPerson({ id, name }: UiSignedInAnswer["person"]): boolean {
  const another = keepFor(id, { browserUnknown: "somebody else's" });
  const same = (one: string): boolean => one.toLocaleLowerCase() === name.toLocaleLowerCase();
  writeStoredJson(NAMES_KEY, [name, ...namesSeen().filter((one) => !same(one))].slice(0, NAMES_MAX));
  return another;
}

/** Somebody is called something else now: their tile says so. */
export function personRenamed(from: string, to: string): void {
  const names = namesSeen();
  if (names.includes(from)) writeStoredJson(NAMES_KEY, [...new Set(names.map((name) => (name === from ? to : name)))]);
}

/**
 * A page opened from a terminal link is the main admin's. What a browser kept before anybody signed in is theirs too,
 * and their name is no tile: they typed none here. Answers whether this tab was somebody else's.
 */
export const openedFor = (id: string): boolean => keepFor(id, { browserUnknown: "theirs" });

/** Forget what the page kept for whoever used it: this tab's session and chat, what was seen, the page's layout. */
export function forgetPerson(): void {
  forgetIn("session");
  forgetIn("local");
}

function forgetIn(area: "session" | "local"): void {
  try {
    if (area === "session") window.sessionStorage.clear();
    else for (const key of Object.keys(window.localStorage)) if (!EVERYBODYS.has(key)) window.localStorage.removeItem(key);
  } catch {
    /* Optional storage */
  }
}

/** Something to say on the sign-in page this tab is about to load. */
export const leaveNotice = (text: string): void => writeStored(NOTICE_KEY, text, "session");

/** What the page before this one left to say, once. */
export function takeNotice(): string | undefined {
  const text = readStored(NOTICE_KEY, "session");
  removeStored(NOTICE_KEY, "session");
  return text;
}
