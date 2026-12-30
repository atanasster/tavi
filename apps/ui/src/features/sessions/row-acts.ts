import type { SidebarDevice, TaskListRow } from "@tavi/contracts";

import { isDeletable, isShareable, isShared, othersIn } from "../chat/shared-chat.js";
import type { Listed } from "./sidebar-layout.js";

/** One thing a row's menu does. */
export type RowAct =
  | "pin"
  | "unpin"
  | "rename"
  | "unread"
  | "read"
  | "settings"
  | "share"
  | "people"
  | "properties"
  | "who"
  | "fresh"
  | "runs"
  | "schedule"
  | "archive"
  | "archiveForMe"
  | "unarchive"
  | "hide"
  | "show"
  | "devicePage"
  | "leave"
  | "delete";

/** Who reads the list, as far as it says what they may do. */
export interface RowReader {
  readonly me: string;
  readonly admin: boolean;
  /** Somebody else at home signs in to this Tavi, so a chat can be shared. */
  readonly others: boolean;
}

/** What a row's menu offers, in its groups: what the reader may not do is left out. */
export function rowActs(item: Listed, reader: RowReader): readonly (readonly RowAct[])[] {
  const groups = item.kind === "device" ? deviceActs(item.device, item.row, reader) : chatActs(item.row, reader);
  return groups.map((group) => group.filter((act) => act !== undefined)).filter((group) => group.length > 0);
}

type Groups = readonly (readonly (RowAct | undefined)[])[];

const pinning = ({ pinned }: Pick<TaskListRow, "pinned">): RowAct => (pinned === true ? "unpin" : "pin");

function chatActs(row: TaskListRow, { me, others }: RowReader): Groups {
  // A mark is on a place: a row without one is on no list.
  const isListed = row.place !== undefined;
  const isMine = row.principalId === undefined || row.principalId === me;
  const pin = isListed ? pinning(row) : undefined;
  const unread = isListed ? (row.unread === true ? "read" : "unread") : undefined;
  const away = (words: RowAct): RowAct | undefined => (isListed ? (row.archived === true ? "unarchive" : words) : undefined);
  const setUp = isMine ? (["settings", "fresh"] as const) : [];
  switch (row.section) {
    case "home":
      return [[unread], setUp];
    case "automatic": {
      const isScheduled = row.place?.kind === "routine" || row.place?.kind === "schedule";
      return [[pin], isScheduled ? ["runs", "schedule"] : [], [away("archive")]];
    }
    case "people":
      return [[pin, isMine ? "rename" : undefined, unread], setUp, [away("archive")]];
    default: {
      if (isShared(row) && !isMine) {
        // Everyone at home is in one shared with everyone: nobody leaves that alone.
        const canLeave = row.members.includes(me);
        return [[pin, unread], ["people"], [away("archiveForMe"), canLeave ? "leave" : undefined]];
      }
      const share = isShared(row) ? "people" : others && isShareable(row, me) ? "share" : undefined;
      return [
        [pin, isMine ? "rename" : undefined, unread],
        isMine ? ["settings", share, "fresh"] : [],
        [
          away(isShared(row) && othersIn(row, me).length > 0 ? "archiveForMe" : "archive"),
          isMine && isDeletable(row, me) ? "delete" : undefined,
        ],
      ];
    }
  }
}

/** `row`: the chat it speaks in now, where the reader may read it. */
function deviceActs(device: SidebarDevice, row: TaskListRow | undefined, { me, admin }: RowReader): Groups {
  const pin = pinning(device);
  const away = device.archived === true ? "show" : "hide";
  const isMine = device.mine === true;
  if (!admin)
    return [
      [pin, isMine ? "rename" : undefined],
      [isMine ? "settings" : undefined, "properties", isMine && row?.principalId === me ? "fresh" : undefined],
      [away],
    ];
  return [
    [pin, "rename"],
    ["settings", "properties", "who", row === undefined ? undefined : "fresh"],
    [away, "devicePage"],
  ];
}
