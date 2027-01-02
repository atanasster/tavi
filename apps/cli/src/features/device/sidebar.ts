import { isHousehold, readDeviceManifest, type DeviceRecord, type SidebarDevice, type SidebarDeviceMarks } from "@tavi/contracts";

import type { ChatViewer } from "../tasks/access.js";
import { hasChat } from "./declared.js";
import { standingNow, type Listened, type WatchedDevice } from "./last-heard.js";
import type { DeviceRegistry } from "./registry.js";

/** The devices of the sidebar: from what is served here, not from the chats, so that one nobody spoke to is there too. */

export interface SidebarDevicesDependencies {
  readonly registry: Pick<DeviceRegistry, "list" | "manifests">;
  /** Whom each answers as (`DeviceHolders`). */
  readonly holderOf: (deviceId: string) => string | undefined;
  readonly accountsOn: boolean;
  readonly watched: (device: DeviceRecord) => Promise<WatchedDevice>;
  readonly listened: Listened;
  /** The household's rooms, in its order. */
  readonly rooms: readonly string[];
}

/**
 * Whether what `device` says of itself waits for a person: that of a board nobody has approved anything of comes first.
 * What this Tavi cannot read, as of a program of another release, waits for nobody: no yes can be given to it.
 */
async function waitsOf(registry: Pick<DeviceRegistry, "manifests">, { id, manifests }: DeviceRecord): Promise<SidebarDevice["waits"]> {
  if (!manifests.some((one) => one.waiting != null)) return undefined;
  const texts = await registry.manifests(id);
  const isRead = (part: string | null): boolean => {
    const text = texts.find((one) => one.part === part)?.waiting;
    return text != null && readDeviceManifest(new TextEncoder().encode(text)).ok;
  };
  const waiting = manifests.filter((one) => one.waiting != null && isRead(one.part));
  if (waiting.length === 0) return undefined;
  return waiting.some(({ approved }) => approved == null) ? "pending" : "changed";
}

/**
 * The devices `viewer` has a row for: their own, and the household's. What is said to one of the household's is an
 * admin's to read, and so is all that would say who is at home and when: anybody else is told what it is, where it stands
 * and whether it is there (`closed`).
 */
export async function sidebarDevices(
  { registry, holderOf, accountsOn, watched, listened, rooms }: SidebarDevicesDependencies,
  { ownOnly, admin }: Pick<ChatViewer, "ownOnly" | "admin">,
  principalId: string | undefined,
  marks: SidebarDeviceMarks,
): Promise<readonly SidebarDevice[]> {
  const isMember = ownOnly && admin !== true;
  const listed = registry.list().flatMap((device) => {
    const holder = holderOf(device.id);
    if (ownOnly && holder !== principalId && !isHousehold(holder)) return [];
    return [{ device, isMine: holder === principalId, isClosed: isMember && isHousehold(holder) }];
  });
  const rows = await Promise.all(
    listed.map(async ({ device, isMine, isClosed }): Promise<SidebarDevice> => {
      const [now, talks, waits] = await Promise.all([watched(device), hasChat(registry, device), waitsOf(registry, device)]);
      const { connected, away, batteryLow, reading } = standingNow(now, listened);
      return {
        id: device.id,
        name: device.name,
        ...(device.area === null ? {} : { room: device.area }),
        ...(accountsOn && isMine ? { mine: true } : {}),
        ...(isClosed ? { closed: true } : {}),
        ...(talks ? { talks: true } : {}),
        connected,
        ...(away === undefined
          ? {}
          : {
              away: {
                ...(isClosed || away.heardMs === undefined ? {} : { since: new Date(away.heardMs).toISOString() }),
                ...(away.comes === undefined ? {} : { comes: away.comes }),
              },
            }),
        ...(isClosed || batteryLow === undefined ? {} : { batteryLow }),
        ...(isClosed || reading === undefined ? {} : { reading }),
        // An admin alone can approve it.
        ...(isMember || !waits ? {} : { waits }),
        ...marks[device.id],
      };
    }),
  );
  const inOrder = rooms.map((room) => room.toLocaleLowerCase());
  /** The household's rooms as it has them, then any other, then what stands in none. */
  const roomAt = ({ room }: SidebarDevice): number => {
    if (room === undefined) return Infinity;
    const at = inOrder.indexOf(room.toLocaleLowerCase());
    return at === -1 ? inOrder.length : at;
  };
  return rows.toSorted((one, other) => {
    const [here, there] = [roomAt(one), roomAt(other)];
    if (here !== there) return here < there ? -1 : 1;
    return (one.room ?? "").localeCompare(other.room ?? "") || one.name.localeCompare(other.name);
  });
}
