import {
  LinkLookSchema,
  SignInClaimResultSchema,
  UI_AUTH_STATE_PATH,
  UI_JOIN_PATH,
  UI_LINK_PATH,
  UI_PAIR_PATH,
  UI_PAIRED_PATH,
  UI_RESET_PATH,
  UI_SIGN_IN_PATH,
  UI_SIGN_OUT_PATH,
  UI_TAB_PATH,
  UiAuthStateSchema,
  UiPairedAnswerSchema,
  UiRefusalSchema,
  UiSignedInAnswerSchema,
  type LinkLook,
  type SignInClaimResult,
  type UiAuthState,
  type UiJoinRequest,
  type UiPairedAnswer,
  type UiPairRequest,
  type UiResetRequest,
  type UiSignedInAnswer,
  type UiSignInRequest,
} from "@tavi/contracts";
import { definedOnly } from "@tavi/contracts/util";

import { translateNow } from "../../lib/i18n.js";
import { errorWords, type Outcome, type Readable } from "../../lib/ipc.js";
import type { SessionFetch } from "./session.js";

/** The bridge's sign-in requests, as the page makes them: a cookie the page never sees, and a secret for this tab. */
export interface Accounts {
  /** Whether there is anything to sign in to, and who this browser is signed in as; nothing when no owner answers. */
  readonly state: () => Promise<UiAuthState | undefined>;
  /** A secret for this tab of a browser that is signed in; nothing when it is not. */
  readonly tab: () => Promise<UiSignedInAnswer | undefined>;
  readonly signIn: (given: UiSignInRequest) => Promise<Outcome<UiSignedInAnswer>>;
  /** What a link does, and for whom; asking does not use it up. */
  readonly look: (token: string) => Promise<Outcome<LinkLook>>;
  /** An invite's link answered: the account made, and this browser signed in to it. */
  readonly join: (given: UiJoinRequest) => Promise<Outcome<UiSignedInAnswer>>;
  /** A reset link answered: the new password set, and this browser signed in with it. */
  readonly reset: (given: UiResetRequest) => Promise<Outcome<UiSignedInAnswer>>;
  /** The code of a device its person is signed in on: they allow this one there. */
  readonly pair: (given: UiPairRequest) => Promise<Outcome<SignInClaimResult>>;
  /** Whether they did, for the claim `pair` answered: this browser is then signed in. */
  readonly paired: (claim: string) => Promise<Outcome<UiPairedAnswer>>;
  /** This browser's sign-in ended and its cookie dropped, with what is left to say of it when the owner was not told. */
  readonly signOut: () => Promise<Outcome<string | undefined>>;
}

/** The refusals that asking again does not change: there is no such thing, or it was used already. Any other may pass. */
const CODES: Readonly<Record<number, string>> = { 404: "NOT_FOUND", 409: "CONFLICT" };

export function accountsAt(origin: string, fetch: SessionFetch): Accounts {
  const post = async (path: string, body: object = {}): Promise<{ readonly status: number; readonly body: unknown } | undefined> => {
    try {
      const response = await fetch(`${origin}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify(body),
      });
      return { status: response.status, body: await response.json().catch(() => undefined) };
    } catch {
      return undefined;
    }
  };
  const notAnswering = (): { readonly ok: false; readonly message: string } => ({
    ok: false,
    message: translateNow("app.session.notAnswering"),
  });
  /** Why the bridge refused, in the page's words. */
  const why = (body: unknown): string => {
    const refused = UiRefusalSchema.safeParse(body);
    return refused.success ? errorWords({ message: refused.data.error, i18n: refused.data.i18n }) : translateNow("app.session.unreadable");
  };
  /** What the bridge answers a request that somebody filled in: read by `schema`, or why it was refused. */
  const answered = async <T>(path: string, given: object, schema: Readable<T>): Promise<Outcome<T>> => {
    const answer = await post(path, given);
    if (answer === undefined) return notAnswering();
    if (answer.status !== 200) return { ok: false, message: why(answer.body), ...definedOnly({ code: CODES[answer.status] }) };
    const parsed = schema.safeParse(answer.body);
    return parsed.success ? { ok: true, value: parsed.data } : { ok: false, message: translateNow("app.session.unreadable") };
  };
  return {
    state: async () => {
      const answer = await post(UI_AUTH_STATE_PATH);
      return answer?.status === 200 ? UiAuthStateSchema.safeParse(answer.body).data : undefined;
    },
    tab: async () => {
      const answer = await post(UI_TAB_PATH);
      return answer?.status === 200 ? UiSignedInAnswerSchema.safeParse(answer.body).data : undefined;
    },
    signIn: async (given) => await answered(UI_SIGN_IN_PATH, given, UiSignedInAnswerSchema),
    look: async (token) => await answered(UI_LINK_PATH, { token }, LinkLookSchema),
    join: async (given) => await answered(UI_JOIN_PATH, given, UiSignedInAnswerSchema),
    reset: async (given) => await answered(UI_RESET_PATH, given, UiSignedInAnswerSchema),
    pair: async (given) => await answered(UI_PAIR_PATH, given, SignInClaimResultSchema),
    paired: async (claim) => await answered(UI_PAIRED_PATH, { claim }, UiPairedAnswerSchema),
    signOut: async () => {
      const answer = await post(UI_SIGN_OUT_PATH);
      if (answer === undefined) return notAnswering();
      if (answer.status === 200) return { ok: true, value: undefined };
      // The cookie is dropped with this one too: the owner alone could not be told.
      return answer.status === 503 ? { ok: true, value: why(answer.body) } : { ok: false, message: why(answer.body) };
    },
  };
}
