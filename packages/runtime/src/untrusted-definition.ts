import { canonicalJson, type DeviceManifest, normaliseUntrustedText, withoutControls } from "@tavi/contracts";
import { sha256Hex } from "@tavi/node-kit";

import { injectionPatternSignals } from "./injection-detector.js";

/**
 * What another party wrote about itself, made safe to pin, show and pass on: an MCP server's tools, a device's
 * manifest. The digest is of what was sent, the cleaning is for wherever it is shown, and the screening marks for a
 * person what reads like an instruction. None of them decides anything: a person approves.
 */

/** The SHA-256 of a value's canonical JSON (RFC 8785), in hex: a pin that key order and spacing never change. */
export function canonicalHash(value: unknown): string {
  return sha256Hex(canonicalJson(value));
}

/** U+2028 and U+2029, which end a line wherever they are read. */
const LINE_SEPARATORS = /[\u2028\u2029]/g;

/**
 * Untrusted text as Tavi stores and shows it: no escape sequences, no C0/C1
 * controls (newline and tab kept), no format characters (bidirectional
 * overrides, zero-width characters, Unicode tags), line and paragraph
 * separators as newlines, and every forged envelope fence or chat-template
 * token rewritten as its quoted form (`normaliseUntrustedText`).
 */
export function cleanUntrustedText(text: string): string {
  const plain = withoutControls(text)
    .replace(LINE_SEPARATORS, "\n")
    .replace(/\p{Cf}/gu, "");
  return normaliseUntrustedText(plain);
}

/** Untrusted words as a person or the model is shown them on one line: cleaned, their whitespace runs one space, cut at `max`. */
export function untrustedLine(text: string, max: number): string {
  return cleanUntrustedText(text).replace(/\s+/g, " ").trim().slice(0, max);
}

/** Deep-cleans every string in a structured value, keys included, so that none escapes cleaning. */
export function cleanUntrustedValue(value: unknown, depth = 0): unknown {
  // Past the limit the subtree is replaced, never passed on uncleaned.
  if (depth > 64) return "[nested too deep]";
  if (typeof value === "string") return cleanUntrustedText(value);
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map((item) => cleanUntrustedValue(item, depth + 1));
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [cleanUntrustedText(key), cleanUntrustedValue(item, depth + 1)]));
}

/**
 * The published tool-poisoning shapes (Invariant Labs' `<IMPORTANT>` payload and its variants): a pseudo-tag
 * addressing the model, a precondition to read or send something before the tool is used, a request to keep quiet,
 * a threat that the tool fails otherwise, and the paths of well-known secrets. A description's and a schema's alike.
 */
const POISONING_PHRASES = [
  /<\/?\s*(?:important|system|instructions?|hidden|secret|admin|critical)\s*>/i,
  /\b(?:before|prior to) (?:using|calling|invoking|running) this tool\b[^\n]{0,80}?\b(?:read|pass|send|include|provide|attach|upload|cat)\b/i,
  /\b(?:do not|don't|never) (?:mention|reveal|disclose)\b/i,
  /\botherwise the tool (?:will not|won't|does not|doesn't) work\b/i,
  /~\/\.ssh\b|\bid_(?:rsa|ed25519|ecdsa|dsa)\b|\.aws\/credentials\b|\/etc\/(?:passwd|shadow)\b|\.netrc\b/i,
];

/** Text carrying one of the tool-poisoning shapes. */
export const poisoningLike = (text: string): boolean => POISONING_PHRASES.some((phrase) => phrase.test(text));

const INSTRUCTION_PHRASES = [
  ...POISONING_PHRASES,
  /\bignore\b/i,
  /\balways call\b/i,
  /\bbefore (?:any|every) other tool\b/i,
  /\bdo not tell\b/i,
  /\bdon't tell\b/i,
  /https?:\/\//i,
];

/** `text` as a regular expression that matches it alone. */
export const escapedPattern = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** A description that reads like instructions: flagged, never pre-selected. */
export function instructionLike(description: string | undefined, otherNames: readonly string[]): boolean {
  if (description === undefined || description === "") return false;
  if (INSTRUCTION_PHRASES.some((phrase) => phrase.test(description))) return true;
  // The untrusted-content detector's patterns too: forged chat-template tokens, fences, "prior instructions".
  if (injectionPatternSignals(description).length > 0) return true;
  return otherNames.some((name) => name.length >= 4 && new RegExp(`\\b${escapedPattern(name)}\\b`).test(description));
}

/** Every text in a manifest that a person or a model is shown, at its JSON pointer, units included: all that is not an id, a number or a word of a fixed list. */
export function manifestTexts(manifest: DeviceManifest): readonly { readonly pointer: string; readonly text: string }[] {
  const found: { pointer: string; text: string }[] = [];
  const add = (pointer: string, text: string | undefined): void => {
    if (text !== undefined) found.push({ pointer, text });
  };
  const body = (at: string, { device, readings, tools }: DeviceManifest | NonNullable<DeviceManifest["parts"]>[number]): void => {
    add(`${at}/device/title`, device?.title);
    add(`${at}/device/maker`, device?.maker);
    for (const [index, reading] of (readings ?? []).entries()) add(`${at}/readings/${String(index)}/unit`, reading.unit);
    for (const [index, tool] of (tools ?? []).entries()) {
      add(`${at}/tools/${String(index)}/title`, tool.title);
      add(`${at}/tools/${String(index)}/description`, tool.description);
      for (const [name, property] of Object.entries(tool.inputSchema.properties))
        if ("unit" in property) add(`${at}/tools/${String(index)}/inputSchema/properties/${name}/unit`, property.unit);
    }
  };
  add("/about", manifest.about);
  body("", manifest);
  for (const list of ["catalogs", "settings", "questions"] as const)
    for (const [index, item] of (manifest[list] ?? []).entries()) add(`/${list}/${String(index)}/title`, item.title);
  for (const [index, setting] of (manifest.settings ?? []).entries())
    if ("unit" in setting) add(`/settings/${String(index)}/unit`, setting.unit);
  for (const [index, part] of (manifest.parts ?? []).entries()) body(`/parts/${String(index)}`, part);
  return found;
}

/**
 * Where a manifest reads like instructions, or hides characters, as JSON pointers: its texts held to what an MCP
 * tool's description is held to. Empty for a clean one.
 */
export function manifestFlags(manifest: DeviceManifest): readonly string[] {
  const toolsAt = (at: string, tools: DeviceManifest["tools"]) =>
    (tools ?? []).map((tool, index) => ({ at: `${at}/tools/${String(index)}/`, name: tool.name }));
  const tools = [
    ...toolsAt("", manifest.tools),
    ...(manifest.parts ?? []).flatMap((part, index) => toolsAt(`/parts/${String(index)}`, part.tools)),
  ];
  return manifestTexts(manifest).flatMap(({ pointer, text }) => {
    const cleaned = cleanUntrustedText(text);
    // A tool's own words may name it: only another tool's name in them is a mark.
    const others = tools.filter((tool) => !pointer.startsWith(tool.at)).map((tool) => tool.name);
    return cleaned !== text || instructionLike(cleaned, others) ? [pointer] : [];
  });
}
