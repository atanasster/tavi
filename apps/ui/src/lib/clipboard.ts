import { translateNow } from "./i18n.js";

/**
 * Copying text to the clipboard.
 *
 * One helper for the whole canvas: the browser API is absent in some contexts
 * (a non-secure origin, as a home's plain http address is, or an old engine) and
 * rejects in others (a denied permission). There the browser's older copy of what
 * is selected is tried, which needs no secure page; it can be refused as well, so
 * callers must handle "could not copy" rather than assume it.
 * Returns whether the browser allowed the write; never throws.
 */
export async function copyText(text: string): Promise<boolean> {
  const clipboard = (globalThis as { navigator?: { clipboard?: { writeText: (value: string) => Promise<void> } } }).navigator?.clipboard;
  if (clipboard === undefined) return copySelected(text);
  try {
    await clipboard.writeText(text);
    return true;
  } catch {
    return copySelected(text);
  }
}

/** Copies as a person would, by selecting it: in a field nobody sees, and with the focus given back. */
function copySelected(text: string): boolean {
  // A test, or an engine that has dropped it.
  if (typeof document === "undefined" || typeof document.execCommand !== "function") return false;
  const before = document.activeElement;
  const field = document.createElement("textarea");
  field.className = "visually-hidden";
  field.readOnly = true;
  field.value = text;
  // What is outside an open dialog cannot be focused, so nor selected.
  (before?.closest("dialog") ?? document.body).append(field);
  try {
    field.focus({ preventScroll: true });
    field.select();
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    field.remove();
    if (before instanceof HTMLElement) before.focus({ preventScroll: true });
  }
}

/** A draft copied for safe keeping (its save was refused), and what the page says about it. */
export async function copyDraft(text: string): Promise<string> {
  return translateNow((await copyText(text)) ? "common.clipboard.draftCopied" : "common.clipboard.draftNotCopied");
}
