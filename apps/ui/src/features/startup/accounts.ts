import {
  UI_AUTH_STATE_PATH,
  UI_SIGN_IN_PATH,
  UI_SIGN_OUT_PATH,
  UI_TAB_PATH,
  UiAuthStateSchema,
  UiRefusalSchema,
  UiSignedInAnswerSchema,
  type UiAuthState,
  type UiSignedInAnswer,
  type UiSignInRequest,
} from "@tavi/contracts";

import { translateNow } from "../../lib/i18n.js";
import { errorWords, type Outcome } from "../../lib/ipc.js";
import type { SessionFetch } from "./session.js";

/** The bridge's sign-in requests, as the page makes them: a cookie the page never sees, and a secret for this tab. */
export interface Accounts {
  /** Whether there is anything to sign in to, and who this browser is signed in as; nothing when no owner answers. */
  readonly state: () => Promise<UiAuthState | undefined>;
  /** A secret for this tab of a browser that is signed in; nothing when it is not. */
  readonly tab: () => Promise<UiSignedInAnswer | undefined>;
  readonly signIn: (given: UiSignInRequest) => Promise<Outcome<UiSignedInAnswer>>;
  /** This browser's sign-in ended and its cookie dropped, with what is left to say of it when the owner was not told. */
  readonly signOut: () => Promise<Outcome<string | undefined>>;
}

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
  return {
    state: async () => {
      const answer = await post(UI_AUTH_STATE_PATH);
      return answer?.status === 200 ? UiAuthStateSchema.safeParse(answer.body).data : undefined;
    },
    tab: async () => {
      const answer = await post(UI_TAB_PATH);
      return answer?.status === 200 ? UiSignedInAnswerSchema.safeParse(answer.body).data : undefined;
    },
    signIn: async (given) => {
      const answer = await post(UI_SIGN_IN_PATH, given);
      if (answer === undefined) return notAnswering();
      if (answer.status === 200) {
        const signedIn = UiSignedInAnswerSchema.safeParse(answer.body);
        return signedIn.success ? { ok: true, value: signedIn.data } : { ok: false, message: translateNow("app.session.unreadable") };
      }
      return { ok: false, message: why(answer.body) };
    },
    signOut: async () => {
      const answer = await post(UI_SIGN_OUT_PATH);
      if (answer === undefined) return notAnswering();
      if (answer.status === 200) return { ok: true, value: undefined };
      // The cookie is dropped with this one too: the owner alone could not be told.
      return answer.status === 503 ? { ok: true, value: why(answer.body) } : { ok: false, message: why(answer.body) };
    },
  };
}
