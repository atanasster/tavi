import { z } from "zod";

import { keyedError, type ConnectFail, type ThingsConnecting } from "@tavi/contracts";
import type { CoreT } from "@tavi/contracts/locales/core";
import { errorMessage } from "@tavi/contracts/util";

import { readJsonBody } from "../../shared/json-body.js";
import type { WritableCredentialStore } from "../credentials/store.js";
import type { OAuthCallbackHandler } from "../oauth/core.js";
import { randomToken } from "../oauth/pkce.js";

/**
 * What lets Tavi in at the home's own Home Assistant: a person signs in there, on its own page, and Tavi keeps the permission
 * it answers with. It goes to the address that they gave and to no other, and nobody is told it.
 */

const REF = "things-home-assistant";
const KeptSchema = z.object({ url: z.string(), clientId: z.string(), refreshToken: z.string() });
type Kept = z.infer<typeof KeptSchema>;

const ASK_MS = 15_000;
/** One that runs out in a moment is changed for another before it is used. */
const EARLY_MS = 60_000;
const GrantSchema = z.object({ access_token: z.string().min(1), expires_in: z.number().positive() });
const FirstGrantSchema = GrantSchema.extend({ refresh_token: z.string().min(1) });
/** It says that this opens nothing: whoever is asked again later says no again. */
const NOT_LET_IN: ReadonlySet<number> = new Set([400, 401, 403]);

const under = (url: string, path: string): string => `${url.replace(/\/+$/, "")}${path}`;

/** What somebody typed, as an address: `homeassistant.local` is meant on Home Assistant's own port. */
export function homeAssistantAddress(typed: string): string {
  const text = typed.trim();
  const meant = /^[a-z][a-z0-9+.-]*:\/\//iu.test(text)
    ? text
    : /:\d+(?:\/|$)/u.test(text)
      ? `http://${text}`
      : `http://${text.replace(/^([^/]*)/u, "$1:8123")}`;
  return (URL.canParse(meant) ? new URL(meant).href : meant).replace(/\/+$/, "");
}

export interface HomeAssistantKeyOptions {
  readonly secrets: () => WritableCredentialStore;
  readonly fetch: typeof globalThis.fetch;
  readonly now: () => number;
}
export interface HomeAssistantKey {
  /**
   * What opens `url` for the next half hour: undefined where nobody signed in there, or it lets Tavi in no more; refused where
   * it does not answer. `refused`: the one that opened nothing.
   */
  token(url: string, refused?: string): Promise<string | undefined>;
  /** Whether somebody has to sign in there first, as far as is known: nobody did, or it said no. */
  isSignedOut(): boolean;
  /** Keeps what `code` is changed for. */
  take(url: string, clientId: string, code: string): Promise<void>;
  /** Gives the permission back. */
  forget(): Promise<void>;
}

export function createHomeAssistantKey({ secrets, fetch, now }: HomeAssistantKeyOptions): HomeAssistantKey {
  let open: { readonly url: string; readonly token: string; readonly until: number } | undefined;
  let isSignedOut = false;
  /** One at a time: two that ask at once would each change it. */
  let asking: { readonly url: string; readonly token: Promise<string | undefined> } | undefined;
  const ask = async (url: string, fields: Readonly<Record<string, string>>): Promise<Response> =>
    await fetch(under(url, "/auth/token"), {
      method: "POST",
      body: new URLSearchParams(fields),
      // It goes to the address that the person gave, and to no other.
      redirect: "error",
      signal: AbortSignal.timeout(ASK_MS),
    });
  const read = async (): Promise<Kept | undefined> => {
    const text = await secrets().getSecret(REF);
    if (text === null || text === undefined) return undefined;
    const kept = KeptSchema.safeParse(JSON.parse(text));
    return kept.success ? kept.data : undefined;
  };
  /** Whether or not it can be told now, it is the home's no more: a person sees it under their sign-ins there, too. */
  const revoked = async ({ url, refreshToken }: Kept): Promise<void> => {
    const answer = await fetch(under(url, "/auth/revoke"), {
      method: "POST",
      body: new URLSearchParams({ token: refreshToken }),
      redirect: "error",
      signal: AbortSignal.timeout(ASK_MS),
    }).catch(() => undefined);
    await answer?.body?.cancel();
  };
  const renewed = async (url: string): Promise<string | undefined> => {
    const kept = await read();
    if (kept?.url !== url) {
      isSignedOut = true;
      return undefined;
    }
    const answer = await ask(url, { grant_type: "refresh_token", refresh_token: kept.refreshToken, client_id: kept.clientId });
    if (NOT_LET_IN.has(answer.status)) {
      await answer.body?.cancel();
      isSignedOut = true;
      return undefined;
    }
    if (!answer.ok) throw new Error(`Home Assistant answered ${String(answer.status)}`);
    const grant = GrantSchema.parse(await readJsonBody(answer));
    isSignedOut = false;
    open = { url, token: grant.access_token, until: now() + grant.expires_in * 1_000 - EARLY_MS };
    return open.token;
  };
  return {
    isSignedOut: () => isSignedOut,
    token: async (url, refused) => {
      if (open?.url === url && open.token !== refused && now() < open.until) return open.token;
      if (asking?.url === url) return await asking.token;
      const its = { url, token: renewed(url) };
      asking = its;
      try {
        return await its.token;
      } finally {
        if (asking === its) asking = undefined;
      }
    },
    take: async (url, clientId, code) => {
      const answer = await ask(url, { grant_type: "authorization_code", code, client_id: clientId });
      if (!answer.ok) throw new Error(`Home Assistant answered ${String(answer.status)}`);
      const grant = FirstGrantSchema.parse(await readJsonBody(answer));
      const before = await read().catch(() => undefined);
      await secrets().setSecret(REF, JSON.stringify({ url, clientId, refreshToken: grant.refresh_token } satisfies Kept));
      isSignedOut = false;
      open = { url, token: grant.access_token, until: now() + grant.expires_in * 1_000 - EARLY_MS };
      if (before !== undefined) await revoked(before);
    },
    forget: async () => {
      const kept = await read().catch(() => undefined);
      open = undefined;
      await secrets().deleteSecret(REF);
      if (kept !== undefined) await revoked(kept);
    },
  };
}

/** Whether a Home Assistant answers at `url`, before somebody is sent there. */
export async function isHomeAssistant(url: string, fetch: typeof globalThis.fetch): Promise<boolean> {
  try {
    const answer = await fetch(under(url, "/manifest.json"), { redirect: "error", signal: AbortSignal.timeout(ASK_MS) });
    const said = z.object({ name: z.string() }).safeParse(answer.ok ? await readJsonBody(answer) : undefined);
    return said.success && said.data.name === "Home Assistant";
  } catch {
    return false;
  }
}

/** For so long somebody may take to sign in there. */
const SIGN_IN_MS = 10 * 60_000;
interface SignIn {
  readonly state: string;
  readonly page: string;
  readonly atMs: number;
  readonly t: CoreT;
  /** Takes the code that the browser came back with. */
  readonly onCode: (code: string) => Promise<void>;
  isUsed: boolean;
  ended?: "done" | ConnectFail;
}

/**
 * The home's sign-ins at its Home Assistant, of which there is one at a time: whoever begins another gave up the one before.
 * The browser comes back to Tavi's own page with a code, by which its state is known.
 */
export class HomeAssistantSignIns implements OAuthCallbackHandler {
  readonly #now: () => number;
  readonly #warn: (message: string, fields: Readonly<Record<string, unknown>>) => void;
  #last: SignIn | undefined;

  constructor(now: () => number, warn: (message: string, fields: Readonly<Record<string, unknown>>) => void) {
    this.#now = now;
    this.#warn = warn;
  }

  /** Answers the address to sign in at; `onCode` keeps what the code is changed for. */
  begin(url: string, origin: string, t: CoreT, onCode: (code: string, clientId: string) => Promise<void>): ThingsConnecting {
    if (!URL.canParse(origin) || !/^https?:$/u.test(new URL(origin).protocol)) throw keyedError("INVALID_INPUT", "error.home.badOrigin");
    const at = new URL(origin).origin;
    // What asks is known by where its page is: Home Assistant sends nobody back to anywhere else.
    const clientId = `${at}/`;
    const state = randomToken(24);
    const query = new URLSearchParams({ response_type: "code", client_id: clientId, redirect_uri: `${at}/oauth/callback`, state });
    const page = `${under(url, "/auth/authorize")}?${query.toString()}`;
    this.#last = { state, page, atMs: this.#now(), t, onCode: async (code) => await onCode(code, clientId), isUsed: false };
    return this.look();
  }

  look(): ThingsConnecting {
    const last = this.#last;
    if (last === undefined) return { how: "none" };
    if (last.ended === "done") return { how: "done" };
    const why = last.ended ?? (!last.isUsed && this.#isLate(last) ? "late" : undefined);
    return why === undefined ? { how: "waiting", page: last.page } : { how: "failed", why };
  }

  owns(state: string): boolean {
    return this.#last?.state === state;
  }

  async callback({ state, code, error }: Parameters<OAuthCallbackHandler["callback"]>[0]): ReturnType<OAuthCallbackHandler["callback"]> {
    const last = this.#last;
    if (last === undefined || last.state !== state || last.isUsed || this.#isLate(last))
      return { ok: false, message: last?.t("things.connect.over") ?? "" };
    last.isUsed = true;
    const ends = (how: NonNullable<SignIn["ended"]>) => {
      last.ended = how;
      return { ok: how === "done", message: last.t(how === "done" ? "things.connect.done" : `things.connect.${how}`) };
    };
    if (code === undefined) return ends(error === "access_denied" ? "refused" : "failed");
    try {
      await last.onCode(code);
      return ends("done");
    } catch (error) {
      this.#warn("a sign-in at the home's Home Assistant failed", { error: errorMessage(error) });
      return ends("failed");
    }
  }

  #isLate({ atMs }: SignIn): boolean {
    return this.#now() - atMs > SIGN_IN_MS;
  }
}
