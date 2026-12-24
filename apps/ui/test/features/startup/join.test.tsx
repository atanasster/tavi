// @vitest-environment jsdom
import { linkPath, type LinkLook, type UiSignedInAnswer } from "@tavi/contracts";
import { beforeAll, describe, expect, it } from "vitest";

import type { Accounts } from "../../../src/features/startup/accounts.js";
import { Join } from "../../../src/features/startup/Join.js";
import { browserLocale, setLocale } from "../../../src/lib/i18n.js";
import type { Outcome } from "../../../src/lib/ipc.js";
import { button, clickSettled, fill, mountSettled } from "../../support/dom.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const TOKEN = "t".repeat(43);
const PASSWORD = "three small green boats";
const IN: UiSignedInAnswer = { secret: "s3cret", person: { id: "p2", name: "Sam" } };
const LOOK: LinkLook = { kind: "invite", name: "Sam", invitedBy: "Maya", expiresAt: "2026-12-30T10:00:00.000Z" };

async function opened(
  look: Outcome<LinkLook> | readonly Outcome<LinkLook>[],
  answer: Outcome<UiSignedInAnswer> = { ok: true, value: IN },
  { kind = LOOK.kind, token }: { kind?: LinkLook["kind"]; token: string | undefined } = { token: TOKEN },
) {
  const looks = Array.isArray(look) ? [...look] : [look];
  const asked: unknown[] = [];
  const done: unknown[] = [];
  const answering = (what: string) => async (given: unknown) => {
    asked.push([what, given]);
    return answer;
  };
  const accounts: Pick<Accounts, "look" | "join" | "reset"> = {
    look: async (token) => {
      asked.push(["look", token]);
      return looks.length > 1 ? looks.shift() : looks[0];
    },
    join: answering("join"),
    reset: answering("reset"),
  };
  const view = await mountSettled(
    <Join
      kind={kind}
      token={token}
      home="The Hill"
      accounts={accounts}
      onSignedIn={(signedIn) => done.push(signedIn)}
      onLeave={() => done.push("left")}
    />,
  );
  const submit = async () => await clickSettled(view.querySelector('button[type="submit"]'));
  return { view, asked, done, submit };
}

describe("the page of a link", () => {
  beforeAll(async () => await setLocale("en", { keep: false }));

  it("says who invites and what stays private, and makes the account", async () => {
    const { view, asked, done, submit } = await opened({ ok: true, value: LOOK });
    expect(view.querySelector("h1")?.textContent).toBe("Join The Hill on Tavi");
    expect(view.textContent).toContain("Maya invited you");
    expect(view.textContent).toContain("Tavi shows it to nobody else, admins included.");
    expect(view.textContent).toMatch(/works once and ends on .*30 Dec/u);
    // The name is the invite's to start with, and their own to change.
    expect(view.querySelector<HTMLInputElement>('input[name="username"]')?.value).toBe("Sam");
    await fill(view.querySelector('input[name="username"]'), " Sammy ");
    await submit();
    expect(view.textContent).toContain("Type your password.");
    expect(asked).toEqual([["look", TOKEN]]);
    await fill(view.querySelector('input[name="new-password"]'), PASSWORD);
    await submit();
    expect(asked.at(-1)).toEqual(["join", { token: TOKEN, name: "Sammy", password: PASSWORD, keep: true }]);
    expect(done).toEqual([IN]);
  });

  it("stays, with why, when the answer will not do", async () => {
    const { view, done, submit } = await opened({ ok: true, value: LOOK }, { ok: false, message: "There is already a Sam here" });
    await fill(view.querySelector('input[name="new-password"]'), PASSWORD);
    await submit();
    expect(view.querySelector('[role="alert"]')?.textContent).toBe("There is already a Sam here");
    expect(done).toEqual([]);
    expect(view.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(false);
  });

  it("asks somebody who forgot their password for a new one only", async () => {
    const { view, asked, submit } = await opened({ ok: true, value: { ...LOOK, kind: "reset" } }, undefined, {
      kind: "reset",
      token: TOKEN,
    });
    expect(view.querySelector("h1")?.textContent).toBe("Choose a new password, Sam");
    expect(view.textContent).toContain("Maya sent you this link");
    expect(view.querySelector('input[name="username"]:not([readonly])')).toBeNull();
    await fill(view.querySelector('input[name="new-password"]'), PASSWORD);
    await submit();
    expect(asked.at(-1)).toEqual(["reset", { token: TOKEN, password: PASSWORD, keep: true }]);
  });

  it("says why a link is over, and leads to the sign-in page", async () => {
    const { view, done } = await opened({ ok: false, code: "CONFLICT", message: "This link has run out: ask for a new one" });
    expect(view.querySelector("form")).toBeNull();
    expect(view.querySelector("h1")?.textContent).toBe("This link does not work any more");
    expect(view.querySelector('[role="alert"]')?.textContent).toContain("run out");
    expect(button(view, "Try again")).toBeUndefined();
    await clickSettled(button(view, "I have an account: sign in"));
    expect(done).toEqual(["left"]);
  });

  it("calls no link over that it could not look up, and looks again", async () => {
    const { view, asked } = await opened([
      { ok: false, message: "Too many wrong passwords: try again in 540 s" },
      { ok: true, value: LOOK },
    ]);
    expect(view.querySelector("h1")?.textContent).toBe("Your link could not be checked");
    expect(view.textContent).toContain("540 s");
    await clickSettled(button(view, "Try again"));
    expect(asked).toEqual([
      ["look", TOKEN],
      ["look", TOKEN],
    ]);
    expect(view.querySelector("h1")?.textContent).toBe("Join The Hill on Tavi");
  });

  it("says that part of the link is missing, and asks the owner nothing", async () => {
    const { view, asked } = await opened({ ok: true, value: LOOK }, undefined, { token: undefined });
    expect(view.querySelector("h1")?.textContent).toBe("Part of this link is missing");
    expect(view.textContent).toContain("ask for a new one");
    expect(button(view, "Try again")).toBeUndefined();
    expect(asked).toEqual([]);
  });

  it("speaks Bulgarian to a browser that does", async () => {
    expect(browserLocale(["bg-BG"])).toBe("bg");
    await setLocale("bg", { keep: false });
    const { view } = await opened({ ok: true, value: LOOK });
    expect(view.textContent).toContain("Maya те кани");
    await setLocale("en", { keep: false });
  });

  it("is what an admin's link leads to", () => {
    expect(linkPath({ kind: "invite", token: TOKEN })).toBe(`/#join=${TOKEN}`);
  });
});
