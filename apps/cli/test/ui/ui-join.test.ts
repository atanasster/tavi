import {
  UI_JOIN_PATH,
  UI_LINK_PATH,
  UI_OWNER_PATH,
  UI_RESET_PATH,
  UI_SECRET_HEADER,
  UI_SIGN_IN_PATH,
  type UiSignedInAnswer,
} from "@tavi/contracts";
import type { SignInEnterResult } from "@tavi/contracts";
import { sha256Hex } from "@tavi/node-kit";
import { temporaryDirectories } from "@tavi/test-support";
import { afterEach, describe, expect, it } from "vitest";

import { startUiBridge, type UiBridge } from "../../src/server/ui-bridge.js";
import { householdOf } from "../support/household.js";
import { PASSWORD } from "../support/hub-owner.js";

/** Opening an invite's link in a browser, against a real owner. */

const directories = temporaryDirectories({ prefix: "tavi-ui-join-" });
const running: (() => unknown)[] = [];
afterEach(async () => {
  for (const stop of running.splice(0).reverse()) await stop();
  directories.cleanup();
});

const TOKEN = "t".repeat(43);
const EXPIRED = "e".repeat(43);

/** A home with an invite for Sam, another that ran out, and its web UI. */
async function invitedHome() {
  const directory = directories.create();
  const from = Date.now();
  const invite = (id: string, name: string, expiresAt: number) => ({
    kind: "invite" as const,
    id,
    principalId: null,
    name,
    role: "member" as const,
    createdBy: "operator",
    createdAt: new Date(from - 1000).toISOString(),
    expiresAt: new Date(expiresAt).toISOString(),
  });
  const home = await householdOf(directory, running, {
    prepare: async (people) => {
      const workspaceId = "default";
      await people.addInvite({ workspaceId, tokenSha256: sha256Hex(TOKEN), invite: invite("i-sam", "Sam", from + 3_600_000) });
      await people.addInvite({ workspaceId, tokenSha256: sha256Hex(EXPIRED), invite: invite("i-leo", "Leo", from - 1) });
    },
  });
  const bridge = await startUiBridge({ dataDirectory: directory });
  running.push(() => bridge.close());
  return { ...home, web: bridge };
}

const post = async (bridge: UiBridge, path: string, body: unknown, headers: Record<string, string> = {}): Promise<Response> =>
  await fetch(`${bridge.origin}${path}`, { method: "POST", headers: { origin: bridge.origin, ...headers }, body: JSON.stringify(body) });
const join = async (bridge: UiBridge, given: Record<string, unknown> = {}) =>
  await post(bridge, UI_JOIN_PATH, { token: TOKEN, name: "Sam", password: PASSWORD, keep: true, ...given });
const saying = async (answer: Response) => [answer.status, ((await answer.json()) as { i18n?: { key: string } }).i18n?.key];

describe("an invite's link in the web UI", () => {
  it("makes an account and signs its person in, once", async () => {
    const { web: bridge } = await invitedHome();
    const look = await post(bridge, UI_LINK_PATH, { token: TOKEN });
    expect(await look.json()).toMatchObject({ name: "Sam", invitedBy: "Admin" });

    const joined = await join(bridge);
    expect(joined.status).toBe(200);
    const { secret, person } = (await joined.json()) as UiSignedInAnswer;
    expect(person.name).toBe("Sam");
    const cookie = joined.headers.get("set-cookie") ?? "";
    expect(cookie).toMatch(/HttpOnly; SameSite=Strict; Path=\/; Max-Age=\d+/);
    // The cookie and the secret are a sign-in's like any other.
    const auth = { cookie: cookie.split(";")[0] ?? "", [UI_SECRET_HEADER]: secret };
    expect((await post(bridge, UI_OWNER_PATH, {}, auth)).status).toBe(200);
    expect((await post(bridge, UI_SIGN_IN_PATH, { name: "Sam", password: PASSWORD, keep: false })).status).toBe(200);

    expect(await saying(await join(bridge, { name: "Leo" }))).toEqual([409, "error.people.linkUsed"]);
    expect(await saying(await post(bridge, UI_LINK_PATH, { token: TOKEN }))).toEqual([409, "error.people.linkUsed"]);
  });

  it("says when a link ran out or is none, and takes neither from another site nor with the hub off", async () => {
    const { web: bridge, terminal } = await invitedHome();
    expect(await saying(await join(bridge, { token: EXPIRED }))).toEqual([409, "error.people.linkExpired"]);
    expect(await saying(await join(bridge, { token: "n".repeat(43) }))).toEqual([404, "error.people.linkUnknown"]);
    expect((await join(bridge, { token: "short" })).status).toBe(400);
    expect((await post(bridge, UI_JOIN_PATH, {}, { origin: "http://elsewhere.example" })).status).toBe(403);
    expect((await terminal.ask("hub", { action: "off" })).ok).toBe(true);
    expect(await saying(await join(bridge))).toEqual([409, "error.people.hubOff"]);
  });

  it("makes an address that goes on guessing at links wait", async () => {
    const { web: bridge } = await invitedHome();
    for (let guess = 0; guess < 10; guess += 1) {
      const token = String(guess).repeat(43);
      expect((await (guess % 2 === 0 ? post(bridge, UI_LINK_PATH, { token }) : join(bridge, { token }))).status).toBe(404);
    }
    expect((await post(bridge, UI_LINK_PATH, { token: TOKEN })).status).toBe(429);
    expect((await join(bridge)).status).toBe(429);
  });

  const JOIN = {
    action: "join",
    token: TOKEN,
    name: "Sam",
    password: PASSWORD,
    keep: true,
    device: { label: "Safari on iPhone", via: "lan" },
  };

  it("sets a new password by a reset link, and signs its person in", async () => {
    const { web, terminal, bridge } = await invitedHome();
    const joined = (await bridge.ask("sign-in", JOIN)).result as SignInEnterResult;
    const { token } = (await terminal.ask("people", { action: "reset-link", personId: joined.signIn.personId })).result as {
      token: string;
    };
    const next = { token, password: "four wooden garden chairs", keep: false };
    expect((await post(web, UI_RESET_PATH, { ...next, name: "Sam" })).status).toBe(400);
    expect(await (await post(web, UI_LINK_PATH, { token })).json()).toMatchObject({ kind: "reset", name: "Sam" });
    const answer = await post(web, UI_RESET_PATH, next);
    expect(await answer.json()).toMatchObject({ person: { name: "Sam" } });
    // Not kept: it goes with the browser.
    expect(answer.headers.get("set-cookie")).not.toContain("Max-Age");
    expect(await saying(await post(web, UI_RESET_PATH, next))).toEqual([409, "error.people.linkUsed"]);
    expect((await post(web, UI_SIGN_IN_PATH, { name: "Sam", password: PASSWORD, keep: false })).status).toBe(401);
    for (let guess = 1; guess < 10; guess += 1)
      expect((await post(web, UI_RESET_PATH, { ...next, token: String(guess).repeat(43) })).status).toBe(404);
    // With the wrong password above, ten.
    expect((await post(web, UI_RESET_PATH, next)).status).toBe(429);
  });

  it("lets its person act in the home at once", async () => {
    const { bridge } = await invitedHome();
    const joined = await bridge.ask("sign-in", JOIN);
    expect(joined.ok).toBe(true);
    const { personId, signInId } = (joined.result as SignInEnterResult).signIn;
    const asked = await bridge.ask("reminders", { action: "list" }, { personId, signInId });
    expect(asked.error).toBeUndefined();
  });
});
