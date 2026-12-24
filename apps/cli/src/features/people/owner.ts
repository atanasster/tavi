import {
  IPC_SESSION_ENDED,
  type HubMode,
  type IpcCaller,
  type PeopleMeResult,
  type PeoplePayload,
  type PeopleRepositoryPort,
  type PeopleSignInsResult,
  type Person,
  type SignInPayload,
  type SignInStateResult,
} from "@tavi/contracts";
import type { IpcConnection } from "@tavi/runtime";

import { refuseKeyed, type IpcAnswer, type IpcRefusal } from "../../shared/ipc-decisions.js";
import { PASSWORD_MAX, PASSWORD_MIN, passwordProblem } from "./passwords.js";
import type { SignIns } from "./sign-ins.js";

/** The code of a try that has to wait; its `details.retryAfterMs` says how long. */
const RATE_LIMITED = "RATE_LIMITED";

export interface PeopleOwnerOptions {
  readonly people: PeopleRepositoryPort;
  readonly workspaceId: string;
  readonly signIns: SignIns;
  readonly newId: (prefix: string) => string;
}

/** The owner's side of people and sign-ins: what a request's caller may be, and the two commands about them. */
export interface PeopleOwner {
  /** Refused, before anything is run, when the device a request comes from is not signed in as the person it names. */
  readonly callerRefusal: (caller: IpcCaller | undefined) => IpcRefusal | undefined;
  readonly people: (
    payload: PeoplePayload,
    from: { readonly caller: IpcCaller | undefined; readonly fromBridge: boolean },
  ) => Promise<IpcAnswer<unknown>>;
  readonly signIn: (
    payload: SignInPayload,
    from: { readonly connection: IpcConnection; readonly requestId: string },
  ) => Promise<IpcAnswer<unknown>>;
}

export function createPeopleOwner({ people, workspaceId, signIns, newId }: PeopleOwnerOptions): PeopleOwner {
  /** Whom a request acts for: the person signed in, or, with none named, the main admin at the host's terminal. */
  const personOf = async (caller: IpcCaller | undefined): Promise<Person | undefined> =>
    caller === undefined
      ? (await people.list(workspaceId)).find((person) => person.primary)
      : await people.get(workspaceId, caller.personId);

  /** There is something to sign in to once somebody can. */
  const mode = async (): Promise<HubMode> =>
    (await people.list(workspaceId)).some((person) => person.state === "active") ? "hub" : "solo";

  return {
    callerRefusal: (caller) =>
      caller === undefined || signIns.isLive(caller) ? undefined : refuseKeyed(IPC_SESSION_ENDED, "error.people.signInEnded"),

    people: async (payload, { caller, fromBridge }) => {
      const person = await personOf(caller);
      if (person === undefined) return refuseKeyed("NOT_FOUND", "error.people.noAccounts");
      switch (payload.action) {
        case "me": {
          const result: PeopleMeResult = { person, ...(caller === undefined ? {} : { signInId: caller.signInId }) };
          return { ok: true, result };
        }
        case "sign-ins": {
          const result: PeopleSignInsResult = {
            signIns: await signIns.list(person.principalId),
            ...(caller === undefined ? {} : { current: caller.signInId }),
          };
          return { ok: true, result };
        }
        case "end-sign-in": {
          // One's own only; another's is not here, whether or not it exists.
          const own = (await signIns.list(person.principalId)).some((one) => one.id === payload.signInId);
          if (!own || !(await signIns.end(payload.signInId))) return refuseKeyed("NOT_FOUND", "error.people.deviceNotFound");
          return { ok: true, result: {} };
        }
        case "password": {
          const checked = await signIns.check(person, payload.current);
          if (checked === "wrong") return refuseKeyed("NOT_AUTHORIZED", "error.people.wrongCurrentPassword");
          if ("waitMs" in checked) return waitRefusal(checked.waitMs);
          const refused = passwordRefusal(payload.next, person);
          if (refused !== undefined) return refused;
          const changed = await signIns.setPassword(person, payload.next, { except: caller?.signInId, instead: checked.stored });
          return changed ? { ok: true, result: {} } : refuseKeyed("NOT_AUTHORIZED", "error.people.wrongCurrentPassword");
        }
        case "set-password": {
          if (fromBridge) return refuseKeyed("NOT_AUTHORIZED", "error.people.terminalOnly");
          const named = await people.byName(workspaceId, payload.name);
          if (named === undefined) return refuseKeyed("NOT_FOUND", "error.people.personNotFound", { name: payload.name });
          // Someone a channel knows has no account until they are invited, and choose to have one.
          if (named.state !== "active" && !named.primary) return refuseKeyed("CONFLICT", "error.people.noAccountYet", { name: named.name });
          const refused = passwordRefusal(payload.next, named);
          if (refused !== undefined) return refused;
          await signIns.setPassword(named, payload.next);
          return { ok: true, result: {} };
        }
      }
    },

    signIn: async (payload, { connection, requestId }) => {
      if (!connection.viaBridge()) return refuseKeyed("NOT_AUTHORIZED", "error.people.bridgeOnly");
      switch (payload.action) {
        case "watch": {
          const subscriptionId = newId("sign-in-watch");
          let stop = (): void => {};
          connection.createSubscription({ subscriptionId, requestId, onDropped: () => stop() });
          // A watch that was given up is noticed at the next end: there is nothing to tell it before.
          stop = signIns.onEnded((signInId) => {
            if (!connection.sendSignInEnded(subscriptionId, signInId)) stop();
          });
          connection.onClose(() => stop());
          return { ok: true, result: { subscriptionId } };
        }
        case "state": {
          const result: SignInStateResult = { mode: await mode() };
          return { ok: true, result };
        }
        case "enter": {
          const entered = await signIns.enter(payload);
          if (entered.kind === "in") return { ok: true, result: entered.result };
          return entered.kind === "wait" ? waitRefusal(entered.forMs) : refuseKeyed("NOT_AUTHORIZED", "error.people.wrongSignIn");
        }
        case "resolve": {
          const signIn = await signIns.resolve(payload.token);
          return { ok: true, result: signIn === undefined ? {} : { signIn } };
        }
        case "end":
          // One that is not signed in is already signed out.
          await signIns.end(payload.signInId);
          return { ok: true, result: {} };
      }
    },
  };
}

function waitRefusal(waitMs: number): IpcRefusal {
  const refusal = refuseKeyed(RATE_LIMITED, "error.people.wait", { seconds: Math.ceil(waitMs / 1000) });
  return { ok: false, error: { ...refusal.error, details: { retryAfterMs: Math.ceil(waitMs) } } };
}

function passwordRefusal(password: string, person: Person): IpcRefusal | undefined {
  switch (passwordProblem(password, [person.name])) {
    case "too-short":
      return refuseKeyed("INVALID_INPUT", "error.people.passwordTooShort", { min: PASSWORD_MIN });
    case "too-long":
      return refuseKeyed("INVALID_INPUT", "error.people.passwordTooLong", { max: PASSWORD_MAX });
    case "too-common":
      return refuseKeyed("INVALID_INPUT", "error.people.passwordTooCommon");
    case undefined:
      return undefined;
  }
}
