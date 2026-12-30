import { describe, expect, it } from "vitest";

import { accountsAt } from "../../../src/features/startup/accounts.js";
import type { SessionFetch } from "../../../src/features/startup/session.js";

const ORIGIN = "http://192.168.1.20:8790";
const SIGNED_IN = { secret: "s3cret", person: { id: "p1", name: "Ana" } };

function answering(status: number, body: unknown) {
  const asked: { url: string; body: unknown }[] = [];
  const fetch: SessionFetch = (url, init) => {
    asked.push({ url, body: JSON.parse(init.body) });
    return Promise.resolve({
      ok: status === 200,
      status,
      json: () => (body === undefined ? Promise.reject(new Error("empty")) : Promise.resolve(body)),
    });
  };
  return { asked, accounts: accountsAt(ORIGIN, fetch) };
}
const nobodyAnswers = accountsAt(ORIGIN, () => Promise.reject(new TypeError("Failed to fetch")));

describe("the page's sign-in requests", () => {
  it("answer whether there is anything to sign in to, and nothing when no owner says", async () => {
    const { asked, accounts } = answering(200, { mode: "hub", person: SIGNED_IN.person });
    expect(await accounts.state()).toEqual({ mode: "hub", person: SIGNED_IN.person });
    expect(asked).toEqual([{ url: `${ORIGIN}/auth/state`, body: {} }]);
    for (const none of [answering(503, { error: "no owner" }), answering(200, undefined), answering(200, { mode: "other" })])
      expect(await none.accounts.state()).toBeUndefined();
    expect(await nobodyAnswers.state()).toBeUndefined();
  });

  it("sign in with what was typed, and say why it was refused in the page's words", async () => {
    const given = { name: "Ana", password: "three small green boats", keep: true };
    const right = answering(200, SIGNED_IN);
    expect(await right.accounts.signIn(given)).toEqual({ ok: true, value: SIGNED_IN });
    expect(right.asked).toEqual([{ url: `${ORIGIN}/auth/sign-in`, body: given }]);

    const waiting = answering(429, { error: "wait", i18n: { key: "error.people.wait", params: { seconds: 8 } }, retryAfterMs: 8000 });
    expect(await waiting.accounts.signIn(given)).toEqual({ ok: false, message: expect.stringContaining("8") });
    expect(await answering(500, undefined).accounts.signIn(given)).toMatchObject({ ok: false });
    expect(await nobodyAnswers.signIn(given)).toEqual({ ok: false, message: "Tavi is not answering. Run `tavi start` on its computer." });
  });

  it("ask what a link does, telling one that is over from one that could not be looked up", async () => {
    const look = { kind: "invite", name: "Sam", invitedBy: "Ana", expiresAt: "2026-12-30T10:00:00.000Z" };
    const good = answering(200, look);
    expect(await good.accounts.look("t")).toEqual({ ok: true, value: look });
    expect(good.asked).toEqual([{ url: `${ORIGIN}/auth/link`, body: { token: "t" } }]);
    for (const [status, code] of [
      [404, "NOT_FOUND"],
      [409, "CONFLICT"],
      [429, undefined],
      [503, undefined],
    ] as const)
      expect(await answering(status, { error: "no" }).accounts.look("t"), String(status)).toEqual({
        ok: false,
        message: "no",
        ...(code === undefined ? {} : { code }),
      });
    expect((await nobodyAnswers.look("t")).ok).toBe(false);
  });

  it("get a tab of a signed-in browser its secret, and none for another", async () => {
    expect(await answering(200, SIGNED_IN).accounts.tab()).toEqual(SIGNED_IN);
    expect(await answering(401, { error: "signed out" }).accounts.tab()).toBeUndefined();
  });

  it("sign out whatever the owner heard, as long as the bridge did", async () => {
    expect(await answering(200, {}).accounts.signOut()).toEqual({ ok: true });
    // The cookie is gone with this one too, and there is something left to say.
    expect(await answering(503, { error: "still listed" }).accounts.signOut()).toEqual({ ok: true, value: "still listed" });
    for (const status of [403, 500])
      expect(await answering(status, { error: "no" }).accounts.signOut()).toEqual({ ok: false, message: "no" });
    expect(await nobodyAnswers.signOut()).toMatchObject({ ok: false });
  });
});
