import { personActor, type IpcCaller, type Person } from "@tavi/contracts";
import type { AccessPolicy } from "@tavi/runtime";

/**
 * Who a request is from, as the owner established it: at the host's terminal, on a page opened with the terminal's
 * link, or on a page somebody signed in on. The first two are the main admin. Nothing in it is ever a payload's word.
 */
export type Caller =
  | { readonly via: "terminal" | "link"; readonly role: "admin"; readonly primary: true }
  | {
      readonly via: "sign-in";
      readonly signInId: string;
      readonly principalId: string;
      readonly name: string;
      readonly role: Person["role"];
      readonly primary: boolean;
    };

/** The caller of a request that names nobody: the main admin, on a page from a terminal's link or at the terminal. */
export const hostCaller = (fromBridge: boolean): Caller => ({ via: fromBridge ? "link" : "terminal", role: "admin", primary: true });

/** The caller of a request from a page `person` is signed in on. */
export const personCaller = ({ signInId }: IpcCaller, { principalId, name, role, primary }: Person): Caller => ({
  via: "sign-in",
  signInId,
  principalId,
  name,
  role,
  primary,
});

/** Whether a page asks, whoever is on it: what only the host's terminal may do is refused it. */
export const isPage = (caller: Caller): boolean => caller.via !== "terminal";

/** Whom a request acts as in a workspace: the person signed in while they are allowed there, else the workspace's own. */
export const actingAs =
  (access: Pick<AccessPolicy, "actsIn" | "resolveWorkspace">, caller: Caller) =>
  (workspaceId: string): string | undefined => {
    if (caller.via !== "sign-in" || caller.primary) return access.resolveWorkspace(workspaceId)?.principalId;
    return access.actsIn(workspaceId, caller.principalId) ? caller.principalId : undefined;
  };

/** What a change is recorded as made by: the front end, for the main admin at the host; else the person. */
export const actorOf = (caller: Caller): string =>
  caller.via === "sign-in" ? personActor(caller.name) : operatorActor(caller.via === "link");

/**
 * The label of a change made by the main admin at the host: which front end asked, and nothing about what it may do.
 */
export function operatorActor(fromPage: boolean | undefined): string {
  return fromPage === true ? "operator:ui" : "operator:cli";
}

/**
 * Whom a decision is recorded as made by. A terminal may say; a page may not, so what it says is dropped: the person
 * signed in on it, or nobody named, which is the main admin.
 */
export const deciderOf = (caller: Caller, said: string | undefined): string | undefined =>
  caller.via === "sign-in" ? caller.principalId : caller.via === "terminal" ? said : undefined;
