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
import { serialLock, sha256Hex, writeJsonAtomic } from "@tavi/node-kit";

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

const without = ({ pins, archived, seen }: SessionPreferences, gone: ReadonlySet<string>): SessionPreferences => ({
  pins: pins.filter((id) => !gone.has(id)),
  archived: archived.filter((id) => !gone.has(id)),
  seen: Object.fromEntries(Object.entries(seen).filter(([id]) => !gone.has(id))),
});

const chatsOf = ({ pins, archived, seen }: SessionPreferences): readonly string[] => [...pins, ...archived, ...Object.keys(seen)];

/** Saves in the order they were asked for: one waits to learn which chats exist, and the next would overtake it. */
const inOrder = serialLock();

/** Takes chats that are gone out of everybody's pins, archive and seen marks, after the saves asked for before. */
export const forgetSessionPreferences = async (directory: string, workspaceId: string, taskIds: readonly string[]): Promise<void> =>
  await inOrder(async () => dropMarks(directory, workspaceId, taskIds));

function dropMarks(directory: string, workspaceId: string, taskIds: readonly string[]): void {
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
    const left = without(saved, gone);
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

/**
 * Reads or saves them. A page that was open while a chat was deleted still has its marks, and sends them: a chat that
 * was not saved before is only when it `exists`.
 */
export async function uiPreferencesCommand(
  directory: string,
  input: UiPreferencesPayload,
  exists: (taskId: string) => Promise<boolean>,
  principalId?: string,
): Promise<{ ok: true; result: UiPreferencesResult }> {
  if (input.action === "get")
    return { ok: true, result: { preferences: readSessionPreferences(directory, input.workspaceId, principalId) } };
  const { preferences: asked } = input;
  return await inOrder(async () => {
    const known = new Set(savedChats(directory, input.workspaceId, principalId));
    const added = [...new Set(chatsOf(asked))].filter((id) => !known.has(id));
    const there = await Promise.all(added.map(exists));
    const preferences = without(asked, new Set(added.filter((_, index) => there[index] !== true)));
    const path = preferencesPath(directory, input.workspaceId, principalId);
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    writeJsonAtomic(path, preferences);
    return { ok: true, result: { preferences } };
  });
}

/** The chats saved now; none where what is saved cannot be read, which a save replaces. */
function savedChats(directory: string, workspaceId: string, principalId: string | undefined): readonly string[] {
  try {
    return chatsOf(readSessionPreferences(directory, workspaceId, principalId));
  } catch {
    return [];
  }
}
