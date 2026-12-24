import {
  IPC_SESSION_ENDED,
  type IpcCaller,
  type PeopleMeResult,
  type PeoplePayload,
  type PeopleRepositoryPort,
  type PeopleSignInsResult,
  type Person,
  type SignInEnterResult,
  type SignInPayload,
  type SignInStateResult,
} from "@tavi/contracts";
import { definedOnly } from "@tavi/contracts/util";
import type { IpcConnection } from "@tavi/runtime";

import { refuseKeyed, type IpcAnswer, type IpcRefusal } from "../../shared/ipc-decisions.js";
import { isPage, personCaller, type Caller } from "./caller.js";
import type { Invites } from "./invites.js";
import { passwordRefusal } from "./passwords.js";
import type { SignIns } from "./sign-ins.js";
import type { Hub, HubServer } from "../hub/owner.js";

/** The code of a try that has to wait; its `details.retryAfterMs` says how long. */
const RATE_LIMITED = "RATE_LIMITED";

export interface PeopleOwnerOptions {
  readonly people: PeopleRepositoryPort;
  readonly workspaceId: string;
  readonly signIns: SignIns;
  readonly invites: Invites;
  readonly hub: Hub;
  readonly newId: (prefix: string) => string;
}

/** The owner's side of people and sign-ins: what a request's caller may be, and the two commands about them. */
export interface PeopleOwner {
  /** Who a request that names a person is from: refused, before anything is run, when they are not signed in on its device. */
  readonly callerOf: (named: IpcCaller) => Promise<Caller | IpcRefusal>;
  readonly people: (payload: PeoplePayload, caller: Caller) => Promise<IpcAnswer<unknown>>;
  readonly signIn: (
    payload: SignInPayload,
    from: { readonly connection: IpcConnection; readonly requestId: string },
  ) => Promise<IpcAnswer<unknown>>;
}

export function createPeopleOwner({ people, workspaceId, signIns, invites, hub, newId }: PeopleOwnerOptions): PeopleOwner {
  const servers = new WeakMap<IpcConnection, HubServer>();
  const hubOff = (): IpcRefusal => refuseKeyed("CONFLICT", "error.people.hubOff");
  /** A sign-in just begun, unless the hub was turned off meanwhile: then it ends with the rest. */
  const begun = async (result: SignInEnterResult): Promise<IpcAnswer<unknown>> => {
    if (hub.mode() === "hub") return { ok: true, result };
    await signIns.end(result.signIn.signInId);
    return hubOff();
  };
  /** Whom a request acts for: the person signed in, or, with none named, the main admin at the host's terminal. */
  const personOf = async (caller: Caller): Promise<Person | undefined> =>
    caller.via === "sign-in"
      ? await people.get(workspaceId, caller.principalId)
      : (await people.list(workspaceId)).find((person) => person.primary);

  return {
    callerOf: async (named) => {
      const live = (): boolean => hub.mode() === "hub" && signIns.isLive(named);
      const person = live() ? await people.get(workspaceId, named.personId) : undefined;
      // Asked again: it may have ended while the person was looked up.
      if (person?.state !== "active" || !live()) return refuseKeyed(IPC_SESSION_ENDED, "error.people.signInEnded");
      return personCaller(named, person);
    },

    people: async (payload, caller) => {
      const signInId = caller.via === "sign-in" ? caller.signInId : undefined;
      const person = await personOf(caller);
      if (person === undefined) return refuseKeyed("NOT_FOUND", "error.people.noAccounts");
      switch (payload.action) {
        case "me": {
          const result: PeopleMeResult = { person, ...definedOnly({ signInId }) };
          return { ok: true, result };
        }
        case "sign-ins": {
          const result: PeopleSignInsResult = {
            signIns: await signIns.list(person.principalId),
            ...definedOnly({ current: signInId }),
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
          const refused = passwordRefusal(payload.next, person.name);
          if (refused !== undefined) return refused;
          const changed = await signIns.setPassword(person, payload.next, { except: signInId, instead: checked.stored });
          return changed ? { ok: true, result: {} } : refuseKeyed("NOT_AUTHORIZED", "error.people.wrongCurrentPassword");
        }
        case "set-password": {
          if (isPage(caller)) return refuseKeyed("NOT_AUTHORIZED", "error.people.terminalOnly");
          const named = await people.byName(workspaceId, payload.name);
          if (named === undefined) return refuseKeyed("NOT_FOUND", "error.people.personNotFound", { name: payload.name });
          // Someone a channel knows has no account until they are invited, and choose to have one.
          if (named.state !== "active" && !named.primary) return refuseKeyed("CONFLICT", "error.people.noAccountYet", { name: named.name });
          const refused = passwordRefusal(payload.next, named.name);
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
          // A watch that was given up is noticed at the next thing to tell it.
          const unheard = signIns.onEnded((signInId) => {
            if (!connection.sendSignInEnded(subscriptionId, signInId)) stop();
          });
          const server = hub.attach(() => {
            if (!connection.sendHubChanged(subscriptionId)) stop();
          });
          servers.set(connection, server);
          stop = () => {
            unheard();
            server.gone();
          };
          connection.onClose(() => stop());
          return { ok: true, result: { subscriptionId } };
        }
        case "state": {
          const result: SignInStateResult = hub.state();
          return { ok: true, result };
        }
        case "serving":
          servers.get(connection)?.served(payload.revision, payload.origins);
          return { ok: true, result: {} };
        case "enter": {
          if (hub.mode() === "solo") return hubOff();
          const entered = await signIns.enter(payload);
          if (entered.kind === "in") return await begun(entered.result);
          return entered.kind === "wait" ? waitRefusal(entered.forMs) : refuseKeyed("NOT_AUTHORIZED", "error.people.wrongSignIn");
        }
        case "look": {
          if (hub.mode() === "solo") return hubOff();
          const look = await invites.look(payload.token);
          return "ok" in look ? look : { ok: true, result: look };
        }
        case "join": {
          if (hub.mode() === "solo") return hubOff();
          const joined = await invites.join(payload);
          return "ok" in joined ? joined : await begun(joined);
        }
        case "resolve": {
          const signIn = hub.mode() === "hub" ? await signIns.resolve(payload.token) : undefined;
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
