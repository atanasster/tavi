import {
  IPC_PASSWORD_NEEDED,
  IPC_SESSION_ENDED,
  personErasedAt,
  TaviError,
  type HubPayload,
  type HubStatus,
  type Invite,
  type IpcCaller,
  type PeopleLinkResult,
  type PeopleListResult,
  type Pairing,
  type PeopleMeResult,
  type PeoplePairResult,
  type PeoplePayload,
  type PeopleRepositoryPort,
  type PeopleSignInsResult,
  type Person,
  type SignInClaimedResult,
  type SignInEnterResult,
  type SignInPayload,
  type SignInStateResult,
} from "@tavi/contracts";
import { definedOnly } from "@tavi/contracts/util";
import type { IpcConnection } from "@tavi/runtime";

import { refuseKeyed, type IpcAnswer, type IpcRefusal } from "../../shared/ipc-decisions.js";
import { isPage, personCaller, type Caller } from "./caller.js";
import type { Invites } from "./invites.js";
import type { PairingMaker, Pairings } from "./pairing.js";
import { passwordRefusal } from "./passwords.js";
import type { SignIns } from "./sign-ins.js";
import type { Follower } from "../../shared/followers.js";
import type { Hub } from "../hub/owner.js";

/** The code of a try that has to wait; its `details.retryAfterMs` says how long. */
const RATE_LIMITED = "RATE_LIMITED";

export interface PeopleOwnerOptions {
  readonly people: PeopleRepositoryPort;
  readonly workspaceId: string;
  readonly signIns: SignIns;
  readonly invites: Invites;
  readonly pairings: Pairings;
  readonly hub: Hub;
  /** Told, before the answer, once somebody may act in the home who could not, or no longer may. */
  readonly onPeople?: () => Promise<void>;
  /** Told, before the answer, once a person chose another time zone, or none of their own. */
  readonly onZone?: (person: Person) => Promise<void>;
  readonly onError?: (message: string, error: unknown) => void;
  readonly newId: (prefix: string) => string;
}

/** The owner's side of people and sign-ins: what a request's caller may be, and the two commands about them. */
export interface PeopleOwner {
  /** Who a request that names a person is from: refused, before anything is run, when they are not signed in on its device. */
  readonly callerOf: (named: IpcCaller) => Promise<Caller | IpcRefusal>;
  readonly people: (payload: PeoplePayload, caller: Caller) => Promise<IpcAnswer<unknown>>;
  /**
   * Why a caller may not let a sender on a channel speak as a person: nothing, when they may. Whoever speaks as somebody
   * with an account reads their chats, so it takes what a link for a new password takes.
   */
  readonly refusedToSpeakFor: (principalId: string, caller: Caller, password: string | undefined) => Promise<IpcRefusal | undefined>;
  /** Why what an admin asks on a page waits for their password again: nothing, for one who gave it so lately that it holds for `leavesMs` more. */
  readonly refusedUntilProven: (caller: Caller, password: string | undefined, leavesMs?: number) => Promise<IpcRefusal | undefined>;
  /** A `hub` request; what changes how Tavi is reached, an admin who signed in a while ago gives their password again for. */
  readonly reach: (payload: HubPayload, caller: Caller) => Promise<IpcAnswer<HubStatus>>;
  readonly signIn: (
    payload: SignInPayload,
    from: { readonly connection: IpcConnection; readonly requestId: string },
  ) => Promise<IpcAnswer<unknown>>;
}

export function createPeopleOwner({
  people,
  workspaceId,
  signIns,
  invites,
  pairings,
  hub,
  onPeople,
  onZone,
  onError,
  newId,
}: PeopleOwnerOptions): PeopleOwner {
  const servers = new WeakMap<IpcConnection, Follower>();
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

  /** Why what an admin asks is not done until they give their password: nothing, for one who did lately, or at the host. */
  const unproven = async (
    caller: Caller,
    asking: Person,
    password: string | undefined,
    leavesMs?: number,
  ): Promise<IpcRefusal | undefined> => {
    if (caller.via !== "sign-in") return undefined;
    const confirmed = await signIns.confirm(caller.signInId, asking, password, leavesMs);
    if (confirmed === "confirmed") return undefined;
    if (confirmed === "ended") return refuseKeyed(IPC_SESSION_ENDED, "error.people.signInEnded");
    if (confirmed === "needed") return refuseKeyed(IPC_PASSWORD_NEEDED, "error.people.passwordAgain");
    return confirmed === "wrong" ? refuseKeyed("NOT_AUTHORIZED", "error.people.wrongCurrentPassword") : waitRefusal(confirmed.waitMs);
  };
  /** Why what an admin asks on a page waits for their password again. */
  const refusedUntilProven = async (caller: Caller, password: string | undefined, leavesMs?: number): Promise<IpcRefusal | undefined> => {
    const asking = await personOf(caller);
    return asking === undefined ? refuseKeyed("NOT_FOUND", "error.people.noAccounts") : await unproven(caller, asking, password, leavesMs);
  };
  /** Somebody with an account that may be changed, or why not. The main admin's may not: there is always one who can mend the rest. */
  const changeable = async (personId: string, action: "role" | "remove" | "reset-link"): Promise<Person | IpcRefusal> => {
    const person = await people.get(workspaceId, personId);
    if (person === undefined || person.state === "removed") return refuseKeyed("NOT_FOUND", "error.people.notHere");
    if (person.primary)
      return refuseKeyed("CONFLICT", `error.people.${action === "reset-link" ? "mainAdminReset" : "mainAdminStays"}`, {
        name: person.name,
      });
    if (person.state !== "active")
      return refuseKeyed("CONFLICT", `error.people.${action === "remove" ? "channelOnly" : "noAccountYet"}`, { name: person.name });
    return person;
  };
  /** A pairing as the device that made it follows it; another's, or one that was dropped, is over. */
  const paired = (pairing: Pairing | undefined): IpcAnswer<Pairing> =>
    pairing === undefined ? refuseKeyed("NOT_FOUND", "error.people.pairingOver") : { ok: true, result: pairing };
  const linked = (
    name: string,
    made: { readonly invite: Pick<Invite, "id" | "expiresAt">; readonly token: string },
    kind: PeopleLinkResult["kind"],
  ) => {
    const { id, expiresAt } = made.invite;
    const result: PeopleLinkResult = { id, kind, name, expiresAt, token: made.token, urls: hub.urls() };
    return { ok: true, result } as const;
  };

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
      const maker: PairingMaker = { person, signInId };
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
          // One's own, or anybody's for an admin; another's is not here to a member, whether or not it exists.
          const whose = signIns.whose(payload.signInId);
          const theirs = whose !== undefined && (whose === person.principalId || caller.role === "admin");
          if (!theirs || !(await signIns.end(payload.signInId))) return refuseKeyed("NOT_FOUND", "error.people.deviceNotFound");
          return { ok: true, result: {} };
        }
        case "list": {
          const known = await people.list(workspaceId, { removed: true });
          const everyone = known.filter((one) => one.removedAt === null);
          const result: PeopleListResult = {
            people: await Promise.all(everyone.map(async (one) => ({ person: one, signIns: await signIns.list(one.principalId) }))),
            invites: await invites.list(),
            removed: known.flatMap((one) => (one.removedAt === null ? [] : [{ person: one, erasedAt: personErasedAt(one.removedAt) }])),
            ...definedOnly({ current: signInId }),
          };
          return { ok: true, result };
        }
        case "invite": {
          if (hub.mode() === "solo") return refuseKeyed("CONFLICT", "error.people.hubNeeded");
          // Another admin is as much as a change of role.
          const refused = payload.role === "admin" ? await unproven(caller, person, payload.password) : undefined;
          if (refused !== undefined) return refused;
          const made = await invites.make(payload, person);
          return "ok" in made ? made : linked(made.invite.name, made, "invite");
        }
        case "cancel-invite":
          return (await invites.cancel(payload.inviteId))
            ? { ok: true, result: {} }
            : refuseKeyed("NOT_FOUND", "error.people.inviteNotFound");
        case "reset-link": {
          if (hub.mode() === "solo") return refuseKeyed("CONFLICT", "error.people.hubNeeded");
          const whose = await changeable(payload.personId, payload.action);
          if ("ok" in whose) return whose;
          // Whoever holds the link can become them.
          const refused = await unproven(caller, person, payload.password);
          if (refused !== undefined) return refused;
          const made = await invites.makeReset(whose, person);
          return "ok" in made ? made : linked(whose.name, made, "reset");
        }
        case "role":
        case "remove": {
          const whose = await changeable(payload.personId, payload.action);
          if ("ok" in whose) return whose;
          if (payload.action === "role" && payload.role === whose.role) return { ok: true, result: {} };
          const refused = await unproven(caller, person, payload.password);
          if (refused !== undefined) return refused;
          const change = payload.action === "role" ? { role: payload.role } : ({ removed: true } as const);
          if (!(await signIns.changeStanding(whose, change, person))) return refuseKeyed("NOT_AUTHORIZED", "error.people.adminOnly");
          await onPeople?.();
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
        case "profile": {
          const { name, language, timezone } = payload;
          let changed: Person;
          try {
            changed = await people.update({ workspaceId, principalId: person.principalId }, definedOnly({ name, language, timezone }));
          } catch (error) {
            if (name !== undefined && TaviError.from(error).code === "CONFLICT")
              return refuseKeyed("CONFLICT", "error.people.nameTaken", { name });
            throw error;
          }
          // The change is saved: what goes by it catching up late is no reason to say it was not.
          if (timezone !== undefined)
            await onZone?.(changed).catch((error: unknown) => onError?.("a person's new time zone could not be told on", error));
          const result: PeopleMeResult = { person: changed, ...definedOnly({ signInId }) };
          return { ok: true, result };
        }
        case "pair": {
          if (hub.mode() === "solo") return refuseKeyed("CONFLICT", "error.people.hubNeeded");
          const result: PeoplePairResult = { ...pairings.make(maker), urls: hub.urls() };
          return { ok: true, result };
        }
        case "pairing":
          return paired(pairings.look(payload.pairingId, maker));
        case "confirm-pair":
          return paired(pairings.answer(payload.pairingId, payload.allow, maker));
        case "cancel-pair":
          // One that is over needs no cancelling.
          pairings.cancel(payload.pairingId, maker);
          return { ok: true, result: {} };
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

    refusedToSpeakFor: async (principalId, caller, password) => {
      if (caller.via !== "sign-in" || caller.principalId === principalId) return undefined;
      const whose = await people.get(workspaceId, principalId);
      if (whose === undefined || (!whose.primary && whose.state !== "active")) return undefined;
      if (whose.primary) return refuseKeyed("NOT_AUTHORIZED", "error.channels.mainAdminOnly", { name: whose.name });
      return await refusedUntilProven(caller, password);
    },

    refusedUntilProven,

    reach: async (payload, caller) => {
      if (caller.via === "sign-in" && caller.role === "admin" && (payload.action === "off" || payload.action === "tailscale")) {
        const refused = await refusedUntilProven(caller, payload.password);
        if (refused !== undefined) return refused;
      }
      return await hub.command(payload, caller);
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
        case "reset": {
          if (hub.mode() === "solo") return hubOff();
          const reset = await invites.reset(payload);
          return "ok" in reset ? reset : await begun(reset);
        }
        case "claim": {
          if (hub.mode() === "solo") return hubOff();
          const claimed = pairings.claim(payload);
          return "ok" in claimed ? claimed : { ok: true, result: claimed };
        }
        case "claimed": {
          if (hub.mode() === "solo") return hubOff();
          const answered = await pairings.claimed(payload.claim);
          if (answered === undefined) return { ok: true, result: { waiting: true } satisfies SignInClaimedResult };
          return "ok" in answered ? answered : await begun(answered);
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
