import { randomBytes } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";

import {
  IPC_SESSION_ENDED,
  LinkLookSchema,
  SignInClaimedResultSchema,
  SignInClaimResultSchema,
  SignInEnterResultSchema,
  SignInResolveResultSchema,
  SignInStateResultSchema,
  SignInTokenSchema,
  SignInWatchResultSchema,
  UI_AUTH_STATE_PATH,
  UI_JOIN_PATH,
  UI_RESET_PATH,
  UI_LINK_PATH,
  UI_PAIR_PATH,
  UI_PAIRED_PATH,
  UI_SIGN_IN_PATH,
  UI_SIGN_OUT_PATH,
  UI_TAB_PATH,
  UiJoinRequestSchema,
  UiResetRequestSchema,
  UiLinkRequestSchema,
  UiPairedRequestSchema,
  UiPairRequestSchema,
  UiSignInRequestSchema,
  type IpcCaller,
  type ResolvedSignIn,
  type SignInEnterResult,
  type SignInStateResult,
  type SignInPayload,
  type UiAuthState,
  type UiPairedAnswer,
  type UiRefusal,
  type UiSignedInAnswer,
} from "@tavi/contracts";
import { definedOnly, errorMessage } from "@tavi/contracts/util";
import type { ClientResponse, Connection } from "@tavi/client/node";
import { sha256Hex } from "@tavi/node-kit";
import { z } from "zod";

import { refuseKeyed } from "../shared/ipc-decisions.js";
import { countedAs, deviceOf, type Peer } from "./peer.js";

/**
 * People signed in to the web UI: `/auth/sign-in`, `/auth/sign-out`, `/auth/state` and `/auth/tab`, and the links
 * an admin makes: `/auth/link` says what one is, `/auth/join` makes its account and `/auth/reset` sets its new password. `/auth/pair` takes
 * the code of a device its person is signed in on, and `/auth/paired` says once they allowed this one.
 *
 * The owner holds every sign-in and decides each one. The bridge knows a cookie only as the owner last answered for it,
 * for half a minute, and forgets it the moment the owner says it ended. So a sign-in outlives this process: its cookie
 * is in the browser, and its digest with the owner. The secret a page adds is this process's own, as a terminal link's
 * session has one: a cookie goes to every server on this host whatever its port, and the secret to none of them.
 */

/** How long the bridge goes by the owner's last answer about a cookie. */
const REMEMBERED_MS = 30_000;
/** Cookies remembered at once; the oldest with no tab open is forgotten beyond this, and only asked about again. */
const REMEMBERED_MAX = 256;
/** Wrong passwords and links from one address, whatever the names, before it waits. */
const WRONG_MAX = 10;
const WRONG_WAIT_MS = 10 * 60_000;
/** Addresses counted at once. */
const ADDRESSES_MAX = 1_000;
/** Cookies of this name looked at on one request: another server on this host may have set one too. */
const COOKIES_MAX = 4;
/** A password is slow to check, and may wait behind others. */
const ASK_TIMEOUT_MS = 30_000;

/** A session as the bridge holds it, whichever way it began: its secret, and its tabs. */
export interface PageSession<Tab> {
  readonly secret: Buffer;
  readonly tabs: Set<Tab>;
  /** Who its requests are from; absent for a terminal link's, which is the main admin's. */
  readonly caller?: IpcCaller;
}

interface SignedIn<Tab> extends PageSession<Tab> {
  readonly caller: IpcCaller;
  /** The cookie's digest: the token itself is not kept. */
  readonly key: string;
  signIn: ResolvedSignIn;
  /** Until when the owner's last answer is gone by. */
  freshUntil: number;
}

/** The owner could not be asked: which is not to say that nobody is signed in. */
export const UNREACHABLE = Symbol("the owner could not be asked");

export interface UiAuthOptions<Tab> {
  readonly connection: () => Promise<Connection | undefined>;
  readonly nextRequestId: () => string;
  readonly now: () => number;
  readonly log: (line: string) => void;
  /** What a sign-in's cookie is called at the port a request's page was loaded from: a browser's cookies tell no port. */
  readonly cookieNameOf: (request: IncomingMessage) => string;
  /** Whether a request's page was loaded over https, where a cookie is held to it. */
  readonly isSecure: (request: IncomingMessage) => boolean;
  readonly peerOf: (request: IncomingMessage) => Peer;
  /** Read a page's own POST, or answer why not; `undefined` once answered. */
  readonly readPagePost: <T>(
    request: IncomingMessage,
    response: ServerResponse,
    schema: z.ZodType<T>,
    expected: string,
  ) => Promise<T | undefined>;
  /** Whether a request is the page's own, by its exact `Origin`; refuses it otherwise. */
  readonly fromPage: (request: IncomingMessage, response: ServerResponse) => boolean;
  readonly respond: (response: ServerResponse, status: number, body: unknown) => void;
  /** End a terminal link's session, when this browser holds one, and answer the cookie that clears it. */
  readonly endLinkSession: (request: IncomingMessage) => string | undefined;
  /** A sign-in ended: its tabs are to be closed. */
  readonly onEnded: (session: PageSession<Tab>) => void;
}

export interface UiAuth<Tab> {
  /** Answers one of these requests; false when it is none of them. */
  readonly handle: (request: IncomingMessage, response: ServerResponse, path: string) => Promise<boolean>;
  /** Whether a request carries a cookie of a sign-in's shape: only then is there anything to ask the owner. */
  readonly mayBeSignedIn: (request: IncomingMessage) => boolean;
  /** The live sign-ins a request's cookies are. */
  readonly sessionsOf: (request: IncomingMessage) => Promise<readonly PageSession<Tab>[] | typeof UNREACHABLE>;
  /** Whether a session `sessionsOf` answered is still one: it may have ended since. */
  readonly holds: (session: PageSession<Tab>) => boolean;
  /** A sign-in ended, as the owner said or an answer showed. */
  readonly ended: (signInId: string) => void;
  /** Whether the hub is on, and where it is to be served; nothing when the owner cannot be asked. */
  readonly hubState: () => Promise<SignInStateResult | undefined>;
  /** Tell the owner where the web UI answers on the network, as the state of `revision` asked. */
  readonly serving: (revision: number, origins: readonly string[]) => Promise<void>;
  /** The owner's connection closed: what ended meanwhile is not told, so everything is asked again. */
  readonly ownerGone: () => void;
}

type Asked<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: ClientResponse["error"] };

export function createUiAuth<Tab>(options: UiAuthOptions<Tab>): UiAuth<Tab> {
  const { now, respond } = options;
  const remembered = new Map<string, SignedIn<Tab>>();
  const asking = new Map<string, Promise<SignedIn<Tab> | undefined | typeof UNREACHABLE>>();
  /** Sign-ins that ended lately, and when: an answer under way at the time may still say one is live. */
  const endedLately = new Map<string, number>();
  const watched = new WeakMap<Connection, Promise<boolean>>();
  const wrong = createWrongCount(now);

  // ---- The owner --------------------------------------------------------

  const request = async (connection: Connection, payload: SignInPayload): Promise<ClientResponse> =>
    await connection.request("sign-in", payload, options.nextRequestId(), { timeoutMs: ASK_TIMEOUT_MS });

  /** An answer no page is told of, since it says how the owner failed and not what a person did: said here instead. */
  const logRefusal = (action: SignInPayload["action"], error: ClientResponse["error"]): void => {
    if (!isForPage(error)) options.log(`ui: the owner could not answer ${action}: ${error?.code ?? "?"}: ${error?.message ?? ""}`);
  };

  /** Told of every end from before the first answer is gone by: one that ends in between is then not missed. */
  const watching = (connection: Connection): Promise<boolean> => {
    const known = watched.get(connection);
    if (known !== undefined) return known;
    const unheard = connection.onSignInEnded(({ signInId }) => ended(signInId));
    const started = request(connection, { action: "watch" })
      .then(
        (answer) => {
          if (!answer.ok) logRefusal("watch", answer.error);
          return answer.ok && SignInWatchResultSchema.safeParse(answer.result).success;
        },
        () => false,
      )
      .then((watches) => {
        if (!watches) unheard();
        return watches;
      });
    watched.set(connection, started);
    return started;
  };

  async function ask<T>(payload: SignInPayload, schema: z.ZodType<T>): Promise<Asked<T> | typeof UNREACHABLE> {
    try {
      const connection = await options.connection();
      if (connection === undefined) return UNREACHABLE;
      if (!(await watching(connection))) {
        watched.delete(connection);
        return UNREACHABLE;
      }
      const answer = await request(connection, payload);
      if (!answer.ok) {
        logRefusal(payload.action, answer.error);
        return { ok: false, error: answer.error };
      }
      return { ok: true, value: schema.parse(answer.result) };
    } catch (error) {
      options.log(`ui: the owner did not answer about a sign-in: ${errorMessage(error)}`);
      return UNREACHABLE;
    }
  }

  // ---- What is remembered -----------------------------------------------

  function ended(signInId: string): void {
    const at = now();
    for (const [id, since] of endedLately) if (at - since > ASK_TIMEOUT_MS) endedLately.delete(id);
    endedLately.set(signInId, at);
    for (const session of remembered.values()) if (session.signIn.signInId === signInId) forget(session);
  }

  const isHeld = (session: SignedIn<Tab>): boolean => remembered.get(session.key) === session;

  function forget(session: SignedIn<Tab>): void {
    remembered.delete(session.key);
    options.onEnded(session);
  }

  function remember(token: string, signIn: ResolvedSignIn): SignedIn<Tab> | undefined {
    if (endedLately.has(signIn.signInId)) return undefined;
    const key = sha256Hex(token);
    const freshUntil = Math.min(now() + REMEMBERED_MS, signIn.expiresAt);
    const known = remembered.get(key);
    if (known !== undefined) {
      known.signIn = signIn;
      known.freshUntil = freshUntil;
      return known;
    }
    const session: SignedIn<Tab> = {
      key,
      secret: randomBytes(32),
      tabs: new Set(),
      caller: { personId: signIn.personId, signInId: signIn.signInId },
      signIn,
      freshUntil,
    };
    remembered.set(key, session);
    if (remembered.size > REMEMBERED_MAX) {
      const oldest = [...remembered.values()].find((one) => one !== session && one.tabs.size === 0);
      if (oldest !== undefined) remembered.delete(oldest.key);
    }
    return session;
  }

  const resolve = (token: string): Promise<SignedIn<Tab> | undefined | typeof UNREACHABLE> => {
    const key = sha256Hex(token);
    const known = remembered.get(key);
    if (known !== undefined && known.freshUntil > now()) return Promise.resolve(known);
    const under = asking.get(key);
    if (under !== undefined) return under;
    const asked = (async () => {
      const answer = await ask({ action: "resolve", token }, SignInResolveResultSchema);
      if (answer === UNREACHABLE || !answer.ok) return UNREACHABLE;
      if (answer.value.signIn !== undefined) return remember(token, answer.value.signIn);
      const stale = remembered.get(key);
      if (stale !== undefined) forget(stale);
      return undefined;
    })().finally(() => asking.delete(key));
    asking.set(key, asked);
    return asked;
  };

  // ---- Cookies ----------------------------------------------------------

  /**
   * Over https the cookie has a name only an https page of this very host can set (`__Host-`): the same host may be
   * served over plain http on another port, and cookies tell neither the port nor the scheme.
   */
  const cookieNameFor = (request: IncomingMessage): string =>
    `${options.isSecure(request) ? "__Host-" : ""}${options.cookieNameOf(request)}`;

  const tokensOf = (request: IncomingMessage): readonly string[] =>
    cookiesNamed(request.headers.cookie, cookieNameFor(request))
      .filter((value) => SignInTokenSchema.safeParse(value).success)
      .slice(0, COOKIES_MAX);

  const cookie = (request: IncomingMessage, value: string, maxAgeSeconds?: number): string =>
    // `Secure` over https only: over plain http a browser would not send one back.
    `${cookieNameFor(request)}=${value}; ${options.isSecure(request) ? "Secure; " : ""}HttpOnly; SameSite=Strict; Path=/${maxAgeSeconds === undefined ? "" : `; Max-Age=${String(maxAgeSeconds)}`}`;

  /** The cookie of a sign-in: kept as long as the sign-in lasts, or until the browser is closed. */
  const cookieOf = (request: IncomingMessage, token: string, signIn: ResolvedSignIn): string =>
    cookie(request, token, signIn.keep ? Math.max(0, Math.floor((signIn.expiresAt - now()) / 1000)) : undefined);

  const signedInWith = async (
    request: IncomingMessage,
  ): Promise<readonly { readonly token: string; readonly session: SignedIn<Tab> }[] | typeof UNREACHABLE> => {
    const answers = await Promise.all(tokensOf(request).map(async (token) => ({ token, session: await resolve(token) })));
    // One may have ended while another was asked about.
    const found = answers.flatMap(({ token, session }) => (typeof session === "object" && isHeld(session) ? [{ token, session }] : []));
    return found.length === 0 && answers.some(({ session }) => session === UNREACHABLE) ? UNREACHABLE : found;
  };

  // ---- The requests -----------------------------------------------------

  const noOwner = (response: ServerResponse): void =>
    respond(response, 503, { error: "no tavi owner this bridge can reach is serving this data directory" } satisfies UiRefusal);

  const answerSignedIn = (request: IncomingMessage, response: ServerResponse, token: string, session: SignedIn<Tab>): void => {
    const { signIn, secret } = session;
    response.setHeader("set-cookie", cookieOf(request, token, signIn));
    respond(response, 200, {
      secret: secret.toString("base64url"),
      person: { id: signIn.personId, name: signIn.name },
    } satisfies UiSignedInAnswer);
  };

  /** Sign out whoever this browser was signed in as; false when the owner could not be told, and still lists one. */
  const endSignIns = async (request: IncomingMessage): Promise<boolean> => {
    const before = await signedInWith(request);
    let told = before !== UNREACHABLE;
    for (const { session } of before === UNREACHABLE ? [] : before) {
      const { signInId } = session.signIn;
      const answer = await ask({ action: "end", signInId }, z.unknown());
      if (answer === UNREACHABLE || !answer.ok) told = false;
      ended(signInId);
    }
    if (!told) options.log("ui: the owner could not be told of a sign-out: the sign-in lasts until it is ended or runs out");
    return told;
  };

  /**
   * Ask the owner something a stranger could guess at, counted against their address when it was wrong (`wrongCode`).
   * Nothing once the refusal is answered.
   */
  async function tryOnce<T>(
    request: IncomingMessage,
    response: ServerResponse,
    payload: SignInPayload,
    schema: z.ZodType<T>,
    wrongCode: string,
  ): Promise<T | undefined> {
    const attempt = wrong.begin(countedAs(options.peerOf(request).address));
    if ("waitMs" in attempt) {
      refuse(
        response,
        429,
        refuseKeyed("RATE_LIMITED", "error.people.wait", { seconds: Math.ceil(attempt.waitMs / 1000) }).error,
        attempt.waitMs,
      );
      return;
    }
    const answer = await ask(payload, schema);
    // Counted against the address only when the owner found it wrong.
    if (answer === UNREACHABLE || answer.ok || answer.error?.code !== wrongCode) attempt.takeBack();
    return valueOf(response, answer);
  }

  /** What the owner answered, or nothing once its refusal is. */
  function valueOf<T>(response: ServerResponse, answer: Asked<T> | typeof UNREACHABLE): T | undefined {
    if (answer === UNREACHABLE) {
      noOwner(response);
      return;
    }
    if (!answer.ok) {
      const status = statusOf(answer.error);
      if (status === undefined) {
        noOwner(response);
        return;
      }
      const retryAfterMs = answer.error?.details?.["retryAfterMs"];
      refuse(response, status, answer.error, typeof retryAfterMs === "number" ? retryAfterMs : undefined);
      return;
    }
    return answer.value;
  }

  const askedFrom = (request: IncomingMessage) => ({
    device: deviceOf(request.headers["user-agent"], options.peerOf(request).via),
  });

  async function signIn(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const given = await options.readPagePost(request, response, UiSignInRequestSchema, "{ name, password, keep }");
    if (given === undefined) return;
    const payload = { action: "enter", ...given, ...askedFrom(request) } as const;
    const entered = await tryOnce(request, response, payload, SignInEnterResultSchema, "NOT_AUTHORIZED");
    if (entered !== undefined) await begin(request, response, entered, "ui: a person signed in");
  }

  async function link(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const given = await options.readPagePost(request, response, UiLinkRequestSchema, "{ token }");
    if (given === undefined) return;
    const look = await tryOnce(request, response, { action: "look", ...given }, LinkLookSchema, "NOT_FOUND");
    if (look !== undefined) respond(response, 200, look);
  }

  async function join(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const given = await options.readPagePost(request, response, UiJoinRequestSchema, "{ token, name, password, keep }");
    if (given === undefined) return;
    const payload = { action: "join", ...given, ...askedFrom(request) } as const;
    const joined = await tryOnce(request, response, payload, SignInEnterResultSchema, "NOT_FOUND");
    if (joined !== undefined) await begin(request, response, joined, "ui: a person joined by an invite and signed in");
  }

  async function reset(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const given = await options.readPagePost(request, response, UiResetRequestSchema, "{ token, password, keep }");
    if (given === undefined) return;
    const payload = { action: "reset", ...given, ...askedFrom(request) } as const;
    const entered = await tryOnce(request, response, payload, SignInEnterResultSchema, "NOT_FOUND");
    if (entered !== undefined) await begin(request, response, entered, "ui: a person chose a new password by a link and signed in");
  }

  async function pair(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const given = await options.readPagePost(request, response, UiPairRequestSchema, "{ code, keep }");
    if (given === undefined) return;
    const payload = { action: "claim", ...given, ...askedFrom(request) } as const;
    const claimed = await tryOnce(request, response, payload, SignInClaimResultSchema, "NOT_FOUND");
    if (claimed !== undefined) respond(response, 200, claimed);
  }

  async function paired(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const given = await options.readPagePost(request, response, UiPairedRequestSchema, "{ claim }");
    if (given === undefined) return;
    // Asked every other second, and no more to be guessed than a cookie: not counted.
    const answer = valueOf(response, await ask({ action: "claimed", ...given }, SignInClaimedResultSchema));
    if (answer === undefined) return;
    if ("waiting" in answer) respond(response, 200, answer satisfies UiPairedAnswer);
    else await begin(request, response, answer, "ui: a person signed in from another of their devices");
  }

  /** This browser is a person's from now on. */
  async function begin(request: IncomingMessage, response: ServerResponse, entered: SignInEnterResult, said: string): Promise<void> {
    const session = remember(entered.token, entered.signIn);
    if (session === undefined) {
      refuse(response, 401, refuseKeyed(IPC_SESSION_ENDED, "error.people.signInEnded").error);
      return;
    }
    // One browser is one person's at a time: its cookie is replaced, so what it held would never be used again.
    await endSignIns(request);
    options.log(said);
    answerSignedIn(request, response, entered.token, session);
  }

  function refuse(response: ServerResponse, status: number, error: ClientResponse["error"], retryAfterMs?: number): void {
    if (retryAfterMs !== undefined) response.setHeader("retry-after", String(Math.ceil(retryAfterMs / 1000)));
    respond(response, status, {
      error: error?.message ?? "refused",
      ...(error?.i18n === undefined ? {} : { i18n: error.i18n }),
      ...(retryAfterMs === undefined ? {} : { retryAfterMs: Math.ceil(retryAfterMs) }),
    } satisfies UiRefusal);
  }

  async function signOut(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const told = await endSignIns(request);
    const link = options.endLinkSession(request);
    response.setHeader("set-cookie", [cookie(request, "", 0), ...(link === undefined ? [] : [link])]);
    if (told) respond(response, 200, {});
    else refuse(response, 503, refuseKeyed("UNAVAILABLE", "error.people.signOutUntold").error);
  }

  async function state(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const [mode, signedIn] = await Promise.all([ask({ action: "state" }, SignInStateResultSchema), signedInWith(request)]);
    if (mode === UNREACHABLE || !mode.ok || signedIn === UNREACHABLE) {
      noOwner(response);
      return;
    }
    const who = signedIn[0]?.session.signIn;
    respond(response, 200, {
      mode: mode.value.mode,
      ...definedOnly({ home: mode.value.home }),
      ...(who === undefined ? {} : { person: { id: who.personId, name: who.name } }),
    } satisfies UiAuthState);
  }

  async function tab(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const signedIn = await signedInWith(request);
    if (signedIn === UNREACHABLE) {
      noOwner(response);
      return;
    }
    const first = signedIn[0];
    if (first === undefined) {
      refuse(response, 401, refuseKeyed(IPC_SESSION_ENDED, "error.people.signInEnded").error);
      return;
    }
    answerSignedIn(request, response, first.token, first.session);
  }

  const routes: Readonly<Record<string, (request: IncomingMessage, response: ServerResponse) => Promise<void>>> = {
    [UI_SIGN_IN_PATH]: signIn,
    [UI_LINK_PATH]: link,
    [UI_JOIN_PATH]: join,
    [UI_RESET_PATH]: reset,
    [UI_PAIR_PATH]: pair,
    [UI_PAIRED_PATH]: paired,
    [UI_SIGN_OUT_PATH]: signOut,
    [UI_AUTH_STATE_PATH]: state,
    [UI_TAB_PATH]: tab,
  };

  return {
    handle: async (request, response, path) => {
      const route = Object.hasOwn(routes, path) ? routes[path] : undefined;
      if (route === undefined) return false;
      if (request.method !== "POST") {
        response.setHeader("allow", "POST");
        respond(response, 405, { error: "not found" } satisfies UiRefusal);
      } else if (options.fromPage(request, response)) {
        await route(request, response);
      }
      return true;
    },
    mayBeSignedIn: (request) => tokensOf(request).length > 0,
    sessionsOf: async (request) => {
      const found = await signedInWith(request);
      return found === UNREACHABLE ? UNREACHABLE : found.map((one) => one.session);
    },
    holds: (session) => [...remembered.values()].some((one) => one === session),
    ended,
    hubState: async () => {
      const state = await ask({ action: "state" }, SignInStateResultSchema);
      return state === UNREACHABLE || !state.ok ? undefined : state.value;
    },
    serving: async (revision, origins) => {
      await ask({ action: "serving", revision, origins: [...origins] }, z.unknown());
    },
    ownerGone: () => {
      for (const session of remembered.values()) session.freshUntil = 0;
    },
  };
}

/** How each of the owner's refusals of a sign-in is answered over HTTP. */
const STATUS_OF: Readonly<Record<string, number>> = {
  NOT_AUTHORIZED: 401,
  RATE_LIMITED: 429,
  INVALID_INPUT: 400,
  NOT_FOUND: 404,
  CONFLICT: 409,
};

/** A refusal's status, or nothing for a failure of the owner's own. Of what it is out of, only its turns at a password are the page's. */
const statusOf = (error: ClientResponse["error"]): number | undefined =>
  error?.i18n?.key === "error.people.busy" ? 429 : STATUS_OF[error?.code ?? ""];

/** Whether a refusal is about what the person asked, and so theirs to read. */
const isForPage = (error: ClientResponse["error"]): boolean => statusOf(error) !== undefined;

/** Every value a `Cookie` header gives `name`: cookies are not isolated by port, so another server may have set one too. */
export function cookiesNamed(header: string | undefined, name: string): readonly string[] {
  if (header === undefined) return [];
  return header.split(";").flatMap((part) => {
    const [key, ...rest] = part.trim().split("=");
    return key === name ? [rest.join("=")] : [];
  });
}

type Attempt = { readonly waitMs: number } | { readonly takeBack: () => void };

/**
 * Wrong passwords by address: ten, and it waits ten minutes. A right one does not clear them, or somebody with an
 * account could go on guessing at the others by signing in between; ten quiet minutes do.
 */
function createWrongCount(now: () => number): { readonly begin: (address: string) => Attempt } {
  interface Count {
    wrong: number;
    last: number;
  }
  const counts = new Map<string, Count>();
  return {
    begin: (address) => {
      const at = now();
      let count = counts.get(address);
      if (count === undefined || at - count.last >= WRONG_WAIT_MS) count = { wrong: 0, last: at };
      if (count.wrong >= WRONG_MAX) return { waitMs: count.last + WRONG_WAIT_MS - at };
      // Counted from the start, and taken back unless it was wrong: many sent together are not all let through.
      count.wrong += 1;
      count.last = at;
      const counted = count;
      counts.delete(address);
      counts.set(address, counted);
      if (counts.size > ADDRESSES_MAX) {
        const oldest = counts.keys().next();
        if (oldest.done !== true) counts.delete(oldest.value);
      }
      return {
        takeBack: () => {
          counted.wrong -= 1;
        },
      };
    },
  };
}
