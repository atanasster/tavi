import { mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";

import {
  EMPTY_SESSION_PREFERENCES,
  SessionPreferencesSchema,
  TaviError,
  type SessionPreferences,
  type UiPreferencesPayload,
  type UiPreferencesResult,
} from "@tavi/contracts";
import { sha256Hex, writeJsonAtomic } from "@tavi/node-kit";

/**
 * The sessions panel's pins, archive and seen marks, kept per workspace under
 * the data directory (`ui/<workspace hash>.json`) the way the messaging
 * settings are: written whole through a rename, so a crash mid-write leaves
 * the previous file rather than half of a new one. Everyone but the main
 * admin has a file of their own, `ui/<workspace hash>/<person hash>.json`.
 */
const preferencesPath = (directory: string, workspaceId: string, principalId: string | undefined): string => {
  const name = (id: string): string => sha256Hex(id).slice(0, 32);
  const workspace = join(directory, "ui", name(workspaceId));
  return principalId === undefined ? `${workspace}.json` : join(workspace, `${name(principalId)}.json`);
};

/** The preferences of `principalId`; of the main admin, when it is left out. */
export function readSessionPreferences(directory: string, workspaceId: string, principalId?: string): SessionPreferences {
  try {
    return SessionPreferencesSchema.parse(JSON.parse(readFileSync(preferencesPath(directory, workspaceId, principalId), "utf8")));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { ...EMPTY_SESSION_PREFERENCES };
    throw new TaviError("INVALID_INPUT", "Saved session preferences could not be read.");
  }
}

/** Deletes the preferences of somebody other than the main admin. */
export const removeSessionPreferences = (directory: string, workspaceId: string, principalId: string): void =>
  rmSync(preferencesPath(directory, workspaceId, principalId), { force: true });

/** Takes chats that are gone out of everybody's pins, archive and seen marks. */
export function forgetSessionPreferences(directory: string, workspaceId: string, taskIds: readonly string[]): void {
  const gone = new Set(taskIds);
  const own = preferencesPath(directory, workspaceId, undefined);
  const others = own.slice(0, -".json".length);
  for (const path of [own, ...filesIn(others)]) {
    let saved: SessionPreferences;
    try {
      saved = SessionPreferencesSchema.parse(JSON.parse(readFileSync(path, "utf8")));
    } catch {
      // Nothing saved, or nothing that can be read: it names no chat to anybody.
      continue;
    }
    const left: SessionPreferences = {
      pins: saved.pins.filter((id) => !gone.has(id)),
      archived: saved.archived.filter((id) => !gone.has(id)),
      seen: Object.fromEntries(Object.entries(saved.seen).filter(([id]) => !gone.has(id))),
    };
    if (JSON.stringify(left) !== JSON.stringify(saved)) writeJsonAtomic(path, left);
  }
}

const filesIn = (directory: string): readonly string[] => {
  try {
    return readdirSync(directory)
      .filter((name) => name.endsWith(".json"))
      .map((name) => join(directory, name));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
};

export function uiPreferencesCommand(
  directory: string,
  input: UiPreferencesPayload,
  principalId?: string,
): { ok: true; result: UiPreferencesResult } {
  if (input.action === "get")
    return { ok: true, result: { preferences: readSessionPreferences(directory, input.workspaceId, principalId) } };
  const path = preferencesPath(directory, input.workspaceId, principalId);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeJsonAtomic(path, input.preferences);
  return { ok: true, result: { preferences: input.preferences } };
}
