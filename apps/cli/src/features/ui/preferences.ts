import { existsSync, readFileSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";

import {
  FormerSidebarMarksSchema,
  isHousehold,
  type AsyncPersistenceRepositories,
  type FormerSidebarMarks,
  type SidebarLayoutAnswer,
  type SidebarMarkAnswer,
  type SidebarOwner,
  type SidebarPlace,
  type UiPreferencesPayload,
} from "@tavi/contracts";
import { sha256Hex } from "@tavi/node-kit";

import { refuseKeyed, type IpcRefusal } from "../../shared/ipc-decisions.js";
import { chatAccess, type ChatViewer } from "../tasks/access.js";

/** What a person keeps of their sidebar: their marks on its rows, and how they have it laid out. */

export interface UiPreferencesDependencies {
  readonly viewer: ChatViewer;
  readonly repositories: Pick<AsyncPersistenceRepositories, "sidebar" | "tasks">;
  /** Whose a device is; undefined for one that is not here. */
  readonly holderOf: (deviceId: string) => string | undefined;
  readonly now: () => string;
}

export async function uiPreferencesCommand(
  { viewer, repositories: { sidebar, tasks }, holderOf, now }: UiPreferencesDependencies,
  input: UiPreferencesPayload,
): Promise<{ ok: true; result: SidebarLayoutAnswer | SidebarMarkAnswer } | IpcRefusal> {
  const { workspaceId } = input;
  const principalId = viewer.principalOf(workspaceId);
  if (principalId === undefined) return refuseKeyed("NOT_FOUND", "error.workspace.notConfigured", { workspaceId });
  const whose: SidebarOwner = { workspaceId, principalId };
  if (input.action === "get") return { ok: true, result: { layout: await sidebar.layout(whose) } };
  if (input.action === "layout") {
    await sidebar.setLayout(whose, input.layout, now());
    return { ok: true, result: { layout: input.layout } };
  }
  /** Whether it has a row in this person's list: a household's device has one for everybody at home, its chat or not. */
  const isListed = async (place: SidebarPlace): Promise<boolean> => {
    if (place.kind === "device") {
      const holder = holderOf(place.id);
      if (holder !== undefined && (!viewer.ownOnly || holder === principalId || isHousehold(holder))) return true;
    }
    const taskId = await sidebar.chatIn(workspaceId, place);
    return taskId !== undefined && chatAccess(viewer, await tasks.get(taskId)) !== undefined;
  };
  // A page that was open while a chat was deleted still names it: the others are marked all the same.
  const places: SidebarPlace[] = [];
  // One after another: a page of ticked rows, all looked up at once, is more than the store takes.
  for (const place of input.places) if (await isListed(place)) places.push(place);
  // One answer for what is not there and for what is somebody else's.
  if (places.length === 0) return refuseKeyed("NOT_FOUND", "error.task.notFound", { taskId: input.places[0]?.id ?? "" });
  await sidebar.mark(whose, places, input.change, now());
  return { ok: true, result: { marked: places.length } };
}

export interface FormerMarksDependencies {
  readonly dataDirectory: string;
  readonly sidebar: AsyncPersistenceRepositories["sidebar"];
  /** Everybody whose file may be there, asked for only where there are any. */
  readonly people: () => Promise<readonly (SidebarOwner & { readonly primary: boolean })[]>;
  readonly now: () => string;
  readonly warn: (message: string, fields: Readonly<Record<string, unknown>>) => void;
}

/**
 * Takes over the marks that a release before this one kept under `ui/`: the main admin's in `<workspace hash>.json`,
 * anybody else's in `<workspace hash>/<person hash>.json`. Each file goes once its marks are in the database; one that
 * cannot be read is set aside, so it is tried once.
 */
export async function takeOverFormerMarks({ dataDirectory, sidebar, people, now, warn }: FormerMarksDependencies): Promise<void> {
  const directory = join(dataDirectory, "ui");
  const name = (id: string): string => sha256Hex(id).slice(0, 32);
  if (!existsSync(directory)) return;
  for (const { workspaceId, principalId, primary } of await people()) {
    const workspace = join(directory, name(workspaceId));
    const path = primary ? `${workspace}.json` : join(workspace, `${name(principalId)}.json`);
    if (!existsSync(path)) continue;
    const marks = readFormerMarks(path);
    if (marks === undefined) {
      warn("the pins and archive of an earlier release could not be read, and are not taken over", { path });
      renameSync(path, `${path}.unreadable`);
      continue;
    }
    await sidebar.takeOver({ workspaceId, principalId }, marks, now());
    rmSync(path);
  }
}

function readFormerMarks(path: string): FormerSidebarMarks | undefined {
  try {
    return FormerSidebarMarksSchema.parse(JSON.parse(readFileSync(path, "utf8")));
  } catch {
    return undefined;
  }
}
