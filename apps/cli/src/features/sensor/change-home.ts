import { TaviError, type Home, type HomeHistoryMove, type WorkspaceSettingsRepositoryPort } from "@tavi/contracts";

import { roomIn } from "./home-rooms.js";

/** How often a change of the home is made anew where somebody else changed a setting meanwhile. */
const CHANGE_TRIES = 5;

export interface HomeChange {
  readonly settings: Pick<WorkspaceSettingsRepositoryPort, "get" | "set">;
  readonly workspaceId: string;
  readonly actor: string;
  readonly now: () => string;
}

/**
 * Keeps what `edit` makes of the home as it is now (`home`), whatever else is changed of the workspace's settings at that moment.
 * `moved`: what was remembered of one thing that goes on as another's by it.
 */
export async function changeHome(
  { settings: kept, workspaceId, actor, now }: HomeChange,
  edit: (home: Home | undefined) => Home | undefined,
  moved?: (before: Home | undefined, after: Home) => readonly HomeHistoryMove[],
): Promise<void> {
  for (let tries = 1; ; tries += 1) {
    const { settings, revision } = await kept.get(workspaceId);
    const home = edit(settings.home);
    if (home === undefined || home === settings.home) return;
    try {
      const historyMoved = [...(moved?.(settings.home, home) ?? [])];
      await kept.set({
        ...{ workspaceId, settings: { ...settings, home }, expectedRevision: revision, actor, now: now() },
        ...(historyMoved.length === 0 ? {} : { historyMoved }),
      });
      return;
    } catch (error) {
      if (!(error instanceof TaviError && error.code === "CONFLICT") || tries >= CHANGE_TRIES) throw error;
    }
  }
}

/** The rooms a device may stand in: those of the home's one list. */
export interface DeviceRooms {
  readonly names: () => Promise<readonly string[]>;
  /** The name of the room that a person means, by any of its names; it is added where there is none. */
  readonly meant: (said: string) => Promise<string>;
  /** Refuses, as `meant` would, a name that no room can have, or one room too many; it adds none. */
  readonly check: (said: string) => Promise<void>;
}
export function deviceRooms(change: HomeChange, saved: () => Promise<void> = async () => undefined): DeviceRooms {
  const roomsNow = async () => (await change.settings.get(change.workspaceId)).settings.home?.rooms ?? [];
  return {
    names: async () => (await roomsNow()).map(({ name }) => name),
    check: async (said) => void roomIn({ rooms: await roomsNow() }, said),
    meant: async (said) => {
      const before = await roomsNow();
      const { name, rooms } = roomIn({ rooms: before }, said);
      if (rooms === before) return name;
      let stood = name;
      await changeHome(change, (home = { rooms: [], things: [] }) => {
        const now = roomIn(home, said);
        stood = now.name;
        return now.rooms === home.rooms ? home : { ...home, rooms: now.rooms };
      });
      await saved();
      return stood;
    },
  };
}
