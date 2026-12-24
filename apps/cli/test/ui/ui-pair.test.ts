import { UI_AUTH_STATE_PATH, UI_PAIR_PATH, UI_PAIRED_PATH, type PeoplePairResult } from "@tavi/contracts";
import { temporaryDirectories } from "@tavi/test-support";
import { afterEach, describe, expect, it } from "vitest";

import { startUiBridge } from "../../src/server/ui-bridge.js";
import { householdOf, withSam } from "../support/household.js";

/** "Sign in on another device" from the new device's side, against a real owner. */

const directories = temporaryDirectories({ prefix: "tavi-ui-pair-" });
const running: (() => unknown)[] = [];
afterEach(async () => {
  for (const stop of running.splice(0).reverse()) await stop();
  directories.cleanup();
});

/** Sam, signed in on one device, with a code shown on it, and the web UI another one opens. */
async function pairing() {
  const directory = directories.create();
  const { bridge, join } = await householdOf(directory, running, { prepare: withSam });
  const { caller } = await join("Sam");
  const web = await startUiBridge({ dataDirectory: directory });
  running.push(() => web.close());
  const people = async <T>(payload: object): Promise<T> => {
    const answer = await bridge.ask("people", payload, caller);
    if (!answer.ok) throw new Error(answer.error?.message ?? "refused");
    return answer.result as T;
  };
  const made = await people<PeoplePairResult>({ action: "pair" });
  const post = async (path: string, body: object, headers: Record<string, string> = {}) =>
    await fetch(`${web.origin}${path}`, {
      method: "POST",
      headers: { origin: web.origin, "user-agent": "Mozilla/5.0 (Macintosh) Firefox/140.0", ...headers },
      body: JSON.stringify(body),
    });
  const claim = async () => ((await (await post(UI_PAIR_PATH, { code: made.code, keep: true })).json()) as { claim: string }).claim;
  const answer = async (allow: boolean) => await people({ action: "confirm-pair", pairingId: made.pairing.id, allow });
  return { people, made, post, claim, answer };
}

const saying = async (response: Response) => [response.status, ((await response.json()) as { i18n?: { key: string } }).i18n?.key];

describe("a code from another device in the web UI", () => {
  it("signs this browser in once it was allowed there", async () => {
    const { people, made, post, answer } = await pairing();
    const given = await post(UI_PAIR_PATH, { code: made.code, keep: true });
    expect([given.status, given.headers.get("set-cookie")]).toEqual([200, null]);
    const { claim, name } = (await given.json()) as { claim: string; name: string };
    expect(name).toBe("Sam");
    expect(await people({ action: "pairing", pairingId: made.pairing.id })).toMatchObject({
      state: "claimed",
      device: { label: "Firefox on Mac", via: "loopback" },
    });
    const early = await post(UI_PAIRED_PATH, { claim });
    expect([await early.json(), early.headers.get("set-cookie")]).toEqual([{ waiting: true }, null]);

    await answer(true);
    const allowed = await post(UI_PAIRED_PATH, { claim });
    expect(await allowed.json()).toMatchObject({ person: { id: "p-sam", name: "Sam" }, secret: expect.any(String) });
    const cookie = allowed.headers.get("set-cookie") ?? "";
    expect(cookie).toMatch(/HttpOnly; SameSite=Strict; Path=\/; Max-Age=\d+/u);
    const state = await post(UI_AUTH_STATE_PATH, {}, { cookie: cookie.split(";")[0] ?? "" });
    expect(await state.json()).toMatchObject({ person: { name: "Sam" } });
    expect(await saying(await post(UI_PAIRED_PATH, { claim }))).toEqual([409, "error.people.pairingOver"]);
  });

  it("is told when it was turned away there", async () => {
    const { post, claim: give, answer } = await pairing();
    const claim = await give();
    await answer(false);
    const refused = await post(UI_PAIRED_PATH, { claim });
    expect(refused.headers.get("set-cookie")).toBeNull();
    expect(await saying(refused)).toEqual([409, "error.people.pairingRefused"]);
  });

  it("makes an address that guesses wait, and answers another site's page nothing", async () => {
    const { made, post } = await pairing();
    expect((await post(UI_PAIR_PATH, { code: made.code, keep: true }, { origin: "http://elsewhere.example" })).status).toBe(403);
    const wrong = `${made.code.slice(0, 7)}${made.code.endsWith("B") ? "C" : "B"}`;
    for (let tries = 0; tries < 10; tries += 1)
      expect(await saying(await post(UI_PAIR_PATH, { code: wrong, keep: true }))).toEqual([404, "error.people.codeUnknown"]);
    expect((await post(UI_PAIR_PATH, { code: made.code, keep: true })).status).toBe(429);
  });
});
