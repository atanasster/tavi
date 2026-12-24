import { mayAsk, pageAccessLevel, type IpcCommand, type IpcParsedPayload } from "@tavi/contracts";
import { isRecord } from "@tavi/contracts/util";

import { refuseKeyed, type IpcRefusal } from "../../shared/ipc-decisions.js";
import type { Caller } from "./caller.js";

/** Something of a command that is a member's which is an admin's alone, and the words it is refused with. */
interface AdminPart<C extends IpcCommand> {
  readonly named: (payload: IpcParsedPayload<C>) => boolean;
  readonly words: Parameters<typeof refuseKeyed>[1];
}

const always: AdminPart<"approve" | "approvals"> = {
  // The rule it writes holds for the whole household.
  named: (payload) =>
    payload.scope === "always" || ("decisions" in payload && payload.decisions?.some(({ scope }) => scope === "always") === true),
  words: "error.approval.alwaysAdminOnly",
};

const ADMIN_PARTS: { readonly [C in IpcCommand]?: AdminPart<C> } = {
  // A chat keeps the model its first message names, as `models set-chat` would set it.
  run: { named: ({ model }) => model !== undefined, words: "error.people.adminOnly" },
  approve: always,
  approvals: always,
  schedules: {
    // Both name a place on the computer Tavi runs on.
    named: ({ folder, precheck }) => typeof folder === "string" || /^\s*file-changed\b/i.test(precheck ?? ""),
    words: "error.schedule.hostFolderAdminOnly",
  },
};

/**
 * Why whoever asks may not have what they ask for, by its level; undefined when they may. A terminal may ask anything.
 * So may a page from its link, but for what the hub keeps to the terminal while it is on.
 */
export function refusedLevel<C extends IpcCommand>(
  caller: Caller,
  command: C,
  payload: IpcParsedPayload<C>,
  hubOn: boolean,
): IpcRefusal | undefined {
  if (caller.via === "terminal") return undefined;
  if (caller.via === "link")
    return hubOn && command === "reset-instance" ? refuseKeyed("NOT_AUTHORIZED", "error.people.terminalOnly") : undefined;
  const level = pageAccessLevel(command, payload);
  if (!mayAsk(caller.role, level))
    return refuseKeyed("NOT_AUTHORIZED", level === "admin" ? "error.people.adminOnly" : "error.people.terminalOnly");
  if (caller.role === "admin" || !isRecord(payload)) return undefined;
  const part = ADMIN_PARTS[command] as AdminPart<C> | undefined;
  return part?.named(payload) === true ? refuseKeyed("NOT_AUTHORIZED", part.words) : undefined;
}
