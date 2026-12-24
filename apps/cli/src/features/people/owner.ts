import type { IpcCaller, PeoplePayload, SignInPayload } from "@tavi/contracts";
import { IPC_SESSION_ENDED } from "@tavi/contracts";
import type { IpcConnection } from "@tavi/runtime";

import { refuseKeyed, type IpcAnswer, type IpcRefusal } from "../../shared/ipc-decisions.js";

/**
 * A request that says who it is from is run only while that device is signed in. No account exists on this Tavi, so no
 * device is: the bridge is told the sign-in ended, and the page signs in again.
 */
export function callerRefusal(caller: IpcCaller | undefined): IpcRefusal | undefined {
  return caller === undefined ? undefined : refuseKeyed(IPC_SESSION_ENDED, "error.people.signInEnded");
}

/** The `people` command: a person's account and devices, of which there are none before accounts are on. */
export async function peopleCommand(_payload: PeoplePayload): Promise<IpcAnswer<unknown>> {
  return refuseKeyed("NOT_FOUND", "error.people.noAccounts");
}

/** The `sign-in` command, which only the web bridge may send: it is how a cookie becomes a person. */
export async function signInCommand(
  payload: SignInPayload,
  from: { readonly connection: IpcConnection; readonly requestId: string; readonly newId: () => string },
): Promise<IpcAnswer<unknown>> {
  if (!from.connection.viaBridge()) return refuseKeyed("NOT_AUTHORIZED", "error.people.bridgeOnly");
  switch (payload.action) {
    case "watch": {
      const subscriptionId = from.newId();
      from.connection.createSubscription({ subscriptionId, requestId: from.requestId, onDropped: () => {} });
      return { ok: true, result: { subscriptionId } };
    }
    case "state":
      return { ok: true, result: { mode: "solo" } };
    case "enter":
      return refuseKeyed("NOT_FOUND", "error.people.noAccounts");
    case "resolve":
    case "end":
      // No token is a sign-in's, and one that is not signed in is already signed out.
      return { ok: true, result: {} };
  }
}
