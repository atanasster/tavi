import type { TaviClient } from "@tavi/client/browser";
import { TaviError, linkIn, pairCodeIn, type LinkKind, type UiAuthState, type UiSignedInAnswer } from "@tavi/contracts";
import { errorMessage } from "@tavi/contracts/util";

import type { Accounts } from "./accounts.js";
import { openSession, type PageHistory, type PageLocation, type SessionFetch } from "./session.js";
import { translateNow } from "../../lib/i18n.js";
import { readStored, removeStored, writeStored } from "../../lib/storage.js";

/**
 * The tab's own storage (`sessionStorage`): scoped to this page's origin —
 * its port included, so another loopback server never reads it — and gone
 * when the tab closes. Every access may throw (storage disabled): a page that
 * cannot use it works as before, a reload needing a new link.
 */
export interface PageStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** Where the tab keeps its session's secret, so a reload keeps the session. */
export const SESSION_SECRET_KEY = "tavi.session";

/** A link an admin made: an invite's, or one to choose a new password with. */
interface HouseholdLink {
  readonly kind: LinkKind;
  /** Absent for a link that lost part of itself on its way here. */
  readonly token: string | undefined;
}

/** A page's sign-ins: the bridge's requests, and what the page does about them. */
interface PageAccounts extends Pick<Accounts, "state" | "tab"> {
  /** Whether anybody has signed in on this browser before. */
  readonly met: () => boolean;
  /** Speak a new browser's own language: before anything is said on the way to the sign-in page. */
  readonly speak: () => Promise<void>;
  /** Show the sign-in page of a `home`, as it is called, until somebody is in; `notice` is why a page that was open asks, `code` what a link from another device brought. */
  readonly ask: (notice: string | undefined, home: string | undefined, code?: string) => Promise<UiSignedInAnswer>;
  /** Show the page a link of the household's opens, until somebody is in, or leaves it for the sign-in page. */
  readonly answerLink: (link: HouseholdLink, home: string | undefined) => Promise<UiSignedInAnswer | undefined>;
  /** Told who this tab is for, before anything of theirs is kept; answers whether it was somebody else's until now. */
  readonly remember: (person: UiSignedInAnswer["person"]) => boolean;
  /** The same for a page opened from a terminal link. */
  readonly opened: (personId: string) => boolean;
  /** Whom the owner says this session acts for: a kept one may be a terminal link's on a browser somebody else signed in on. */
  readonly who: (client: TaviClient) => Promise<string | undefined>;
  /** Load the page again: the session it had is over. */
  readonly reload: () => void;
  readonly pause: (ms: number) => Promise<void>;
}

/** How often an owner that does not answer is asked again, and one that answered whether the sign-in still holds. */
const AWAY_MS = 5_000;
const HOLDS_MS = 30_000;

/** What the page's start needs from its host: a test passes fakes. */
export interface PageHost {
  /** The tab's storage, when it has one: a reload reuses the session kept there. */
  readonly storage?: PageStorage;
  readonly location: PageLocation;
  readonly history: PageHistory;
  readonly fetch: SessionFetch;
  readonly connect: (secret: string) => Promise<TaviClient>;
  /** Show a line in place of the canvas. */
  readonly message: (text: string) => void;
  /** Say the page is connecting, inside the app's frame drawn at once (UI-30); without it, a line as `message`. */
  readonly connecting?: (text: string) => void;
  /** Signing in with a name and a password; without it the page knows terminal links alone. */
  readonly accounts?: PageAccounts;
  /** Render the canvas over a connected client: for `personId`, while people sign in to this Tavi. */
  readonly render: (client: TaviClient, personId?: string) => void;
  /**
   * Takes up the language of the home that `client` reached, before its canvas is first drawn: what this browser
   * showed last may be another home's, or of before the language was changed elsewhere, and a page drawn in one
   * language and then again in another reads as a fault.
   */
  readonly speaks?: (client: TaviClient) => Promise<void>;
}

/**
 * The page's start, in order: exchange the link's token
 * (scrubbed from the address bar first), connect through the bridge with the
 * secret, then render. The secret is kept in the tab's own storage:
 * reloaded, the page reuses it — the bridge still asks for the cookie as well,
 * and the session's 12 h — rather than ask for a new link. With no session of
 * either kind, a browser somebody is signed in on gets one for this tab, and
 * any other the sign-in page, while there is anything to sign in to.
 */
export async function startPage(host: PageHost): Promise<void> {
  const { storage } = host;
  const link = linkIn(host.location.hash);
  const code = pairCodeIn(host.location.hash);
  if (link !== undefined || code !== undefined) {
    // Out of the address bar and the history first, as a terminal link's token is.
    host.history.replaceState(null, "", host.location.pathname);
    await signInOr(host, () => translateNow("app.start.linkNoHub"), undefined, { link, code });
    return;
  }
  const opened = await openSession(host.location, host.history, host.fetch);
  if (opened.kind === "session") {
    await enter(host, opened.secret, { link: true });
    return;
  }
  const kept = opened.kind === "no-link" && storage !== undefined ? readStored(SESSION_SECRET_KEY, storage) : undefined;
  if (kept === undefined || kept === "") {
    const refused = opened.kind === "refused" ? () => opened.message : undefined;
    await signInOr(host, refused ?? (() => translateNow("app.start.noLink")), refused);
    return;
  }
  (host.connecting ?? host.message)(translateNow("app.start.connecting"));
  let client: TaviClient;
  try {
    client = await host.connect(kept);
  } catch {
    // The kept session is over (expired, or `tavi ui` restarted): forgotten, and another asked for.
    if (storage !== undefined) removeStored(SESSION_SECRET_KEY, storage);
    await signInOr(
      host,
      () => translateNow("app.start.signInEnded"),
      () => translateNow("signIn.ended"),
    );
    return;
  }
  await show(host, client, {});
}

/** How a session was come by: from a terminal link, or by this person signing in. Neither, for one a reload kept. */
interface CameBy {
  readonly link?: true;
  readonly personId?: string;
}

/** Connect with a session just opened, kept for a reload, and render. */
async function enter(host: PageHost, secret: string, by: CameBy): Promise<void> {
  if (host.storage !== undefined) writeStored(SESSION_SECRET_KEY, secret, host.storage);
  (host.connecting ?? host.message)(translateNow("app.start.connecting"));
  let client: TaviClient;
  try {
    client = await host.connect(secret);
  } catch (error) {
    host.message(translateNow("app.start.unreachable", { error: errorMessage(error) }));
    return;
  }
  await show(host, client, by);
}

/**
 * This browser's sign-in, or the sign-in page; `message` where only a terminal link opens the page. Both are put into
 * words when they are shown: the page may take up the browser's own language first.
 */
async function signInOr(
  host: PageHost,
  message: () => string,
  notice: (() => string) | undefined,
  { link, code }: { readonly link?: HouseholdLink | undefined; readonly code?: string | undefined } = {},
): Promise<void> {
  const { accounts } = host;
  const state = accounts === undefined ? undefined : await answered(host, accounts, link !== undefined || code !== undefined);
  if (accounts === undefined || state?.mode !== "hub") {
    host.message(message());
    return;
  }
  await accounts.speak();
  // A link is for whoever opened it, whoever this browser is signed in as.
  const answeredLink =
    code !== undefined
      ? await accounts.ask(undefined, state.home, code)
      : link !== undefined
        ? await accounts.answerLink(link, state.home)
        : undefined;
  const { person, secret } =
    answeredLink ?? (state.person === undefined ? undefined : await accounts.tab()) ?? (await accounts.ask(notice?.(), state.home));
  if (accounts.remember(person)) leaveAddress(host);
  await enter(host, secret, { personId: person.id });
}

/** Whether people sign in here. On a browser where they have, or that opened a link, an owner that does not answer is waited for. */
async function answered(host: PageHost, accounts: PageAccounts, linked: boolean): Promise<UiAuthState | undefined> {
  for (;;) {
    const state = await accounts.state();
    if (state !== undefined || !(linked || accounts.met())) return state;
    (host.connecting ?? host.message)(translateNow("app.start.away"));
    await accounts.pause(AWAY_MS);
  }
}

/** The address was somebody else's: their chat, or the page they had open. */
const leaveAddress = (host: PageHost): void => host.history.replaceState(null, "", "/");

async function show(host: PageHost, client: TaviClient, by: CameBy): Promise<void> {
  await host.speaks?.(client);
  await draw(host, client, by);
}

async function draw(host: PageHost, client: TaviClient, { link, personId }: CameBy): Promise<void> {
  const { accounts } = host;
  if (accounts === undefined) {
    host.render(client);
    return;
  }
  // Heard from here on: it may close while the rest is asked.
  const closed = new Promise<void>((resolve) => {
    client.onState((state) => {
      if (state === "closed") resolve();
    });
    if (client.state === "closed") resolve();
  });
  const state = personId === undefined ? await accounts.state() : undefined;
  const hub = personId !== undefined || (state === undefined ? accounts.met() : state.mode === "hub");
  if (!hub) {
    host.render(client);
    return;
  }
  const actsFor = personId ?? (await whoItIs(host, accounts, client));
  if (actsFor === undefined) {
    // Closed before the owner said: there is no page yet to say why, so it starts from the beginning.
    await accounts.pause(AWAY_MS);
    accounts.reload();
    return;
  }
  if (link === true && accounts.opened(actsFor)) leaveAddress(host);
  host.render(client, actsFor);
  void closed.then(() => startOver(accounts, client, personId ?? state?.person?.id));
}

/**
 * Whom the session acts for, asked until the owner says: taken for somebody else's, the page would look for the wrong
 * person's chats. Undefined once the connection is closed.
 */
async function whoItIs(host: PageHost, accounts: PageAccounts, client: TaviClient): Promise<string | undefined> {
  for (;;) {
    const personId = await accounts.who(client);
    if (personId !== undefined || client.state === "closed") return personId;
    (host.connecting ?? host.message)(translateNow("app.start.away"));
    await accounts.pause(AWAY_MS);
  }
}

/**
 * Loads the page again once its session is over, so whoever holds this device sees nothing more of it. The client is
 * closed for good by now, and says itself when the bridge refused the session. Closed for another reason, with the
 * person still signed in, the page stays as it is and says why: loaded again, it would only fail the same way.
 */
async function startOver(accounts: PageAccounts, client: TaviClient, personId: string | undefined): Promise<void> {
  const { failure } = client;
  if (failure instanceof TaviError && failure.code === "NOT_AUTHORIZED") {
    accounts.reload();
    return;
  }
  let away = false;
  for (;;) {
    const state = await accounts.state();
    // An owner that was away is back, or the person is not signed in here any more.
    if (state !== undefined && (away || (personId !== undefined && state.person?.id !== personId))) {
      accounts.reload();
      return;
    }
    away = state === undefined;
    await accounts.pause(away ? AWAY_MS : HOLDS_MS);
  }
}

/** A `tavi ui` link's fragment: its one-time token, 32 random bytes in base64url. */
const TERMINAL_LINK = /^#[A-Za-z0-9_-]{43}$/;

/** What watching for a new link needs from the page: a test passes fakes. */
export interface LinkWatchHost {
  readonly location: Pick<PageLocation, "pathname" | "hash">;
  readonly addEventListener: (type: "hashchange", listener: () => void) => void;
  /** Load the page again, at its current address. */
  readonly reload: () => void;
}

/**
 * A new link opened in a tab already showing the page: the page loads again
 * and signs in with it. Its address differs from the tab's only in the
 * fragment, so the browser does not load it — it only changes the fragment —
 * and a tab whose `tavi ui` restarted would otherwise keep its ended session.
 * Only a token at the page's root counts: a settings anchor is never one.
 */
export function watchForNewLink(host: LinkWatchHost): void {
  host.addEventListener("hashchange", () => {
    const { pathname, hash } = host.location;
    if (pathname === "/" && (TERMINAL_LINK.test(hash) || linkIn(hash) !== undefined || pairCodeIn(hash) !== undefined)) host.reload();
  });
}
