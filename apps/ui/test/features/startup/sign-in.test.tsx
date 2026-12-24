// @vitest-environment jsdom
import type { UiSignedInAnswer, UiSignInRequest } from "@tavi/contracts";
import { act } from "react";
import { beforeEach, describe, expect, it } from "vitest";

import {
  forgetPerson,
  leaveNotice,
  namesSeen,
  openedFor,
  personRenamed,
  rememberPerson,
  takeNotice,
} from "../../../src/features/startup/person.js";
import { SignIn } from "../../../src/features/startup/SignIn.js";
import { browserLocale, LOCALE_STORAGE_KEY, setLocale, storedLocale } from "../../../src/lib/i18n.js";
import type { Outcome } from "../../../src/lib/ipc.js";
import { button, clickSettled, mount, settle } from "../../support/dom.js";

const PASSWORD = "three small green boats";
const SIGNED_IN = { secret: "s3cret", person: { id: "p1", name: "Ana" } };

async function page(names: readonly string[], answer: Outcome<UiSignedInAnswer> = { ok: true, value: SIGNED_IN }, notice?: string) {
  const asked: UiSignInRequest[] = [];
  const entered: UiSignedInAnswer[] = [];
  const view = await mount(
    <SignIn
      names={names}
      notice={notice}
      accounts={{
        signIn: async (given) => {
          asked.push(given);
          return answer;
        },
        pair: () => Promise.reject(new Error("no code was given")),
        paired: () => Promise.reject(new Error("no code was given")),
      }}
      onSignedIn={(signedIn) => entered.push(signedIn)}
    />,
  );
  const field = (name: string): HTMLInputElement => {
    const input = view.querySelector<HTMLInputElement>(`input[name="${name}"]`);
    if (input === null) throw new Error(`no field ${name}`);
    return input;
  };
  const type = async (name: string, text: string): Promise<void> =>
    await act(async () => {
      const input = field(name);
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, text);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  const submit = async (): Promise<void> => {
    await clickSettled(view.querySelector('button[type="submit"]'));
    await settle();
  };
  return { view, asked, entered, field, type, submit };
}

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
});

describe("the sign-in page", () => {
  it("asks a browser it has not seen for a name, and shows nobody", async () => {
    const { view, asked, entered, field, type, submit } = await page([]);
    expect(view.querySelector("h1")?.textContent).toBe("Sign in");
    expect(view.querySelector("ul")).toBeNull();
    expect(document.activeElement).toBe(field("username"));
    await submit();
    expect(view.querySelector('[role="alert"]')?.textContent).toBe("Type your name.");
    await type("username", "  Ana ");
    await submit();
    expect(view.querySelector('[role="alert"]')?.textContent).toBe("Type your password.");
    expect(asked).toEqual([]);
    await type("password", PASSWORD);
    await submit();
    expect(asked).toEqual([{ name: "Ana", password: PASSWORD, keep: true }]);
    expect(entered).toEqual([SIGNED_IN]);
  });

  it("offers the people who signed in here before, and a typed name for anybody else", async () => {
    const { view, asked, field, type, submit } = await page(["Ana", "Sam"]);
    expect(view.querySelector("h1")?.textContent).toBe("Who's here?");
    const tile = (name: string) => [...view.querySelectorAll("button")].find((one) => one.textContent?.endsWith(name) === true);
    expect(tile("Ana")?.getAttribute("aria-pressed")).toBe("true");
    await clickSettled(tile("Someone else"));
    expect(field("username").value).toBe("");
    expect(document.activeElement).toBe(field("username"));
    await clickSettled(tile("Sam"));
    expect(tile("Ana")?.getAttribute("aria-pressed")).toBe("false");
    // Under the name a password manager keeps it by, with the cursor where the password goes.
    expect(field("username").value).toBe("Sam");
    expect(document.activeElement).toBe(field("password"));
    await type("password", PASSWORD);
    await act(async () => view.querySelector<HTMLInputElement>('input[type="checkbox"]')?.click());
    await submit();
    expect(asked).toEqual([{ name: "Sam", password: PASSWORD, keep: false }]);
  });

  it("says why it asks and why a try was refused, and lets the person try again", async () => {
    const { view, entered, field, type, submit } = await page(["Ana"], { ok: false, message: "Wait 8 seconds." }, "You were signed out.");
    /** What a screen reader says of the password's field, beside its name. */
    const described = (): string =>
      (field("password").getAttribute("aria-describedby") ?? "")
        .split(" ")
        .map((id) => document.getElementById(id)?.textContent)
        .join(" ");
    expect(described()).toBe("You were signed out.");
    expect(field("password").getAttribute("aria-invalid")).toBeNull();
    await type("password", "wrong");
    await submit();
    expect(view.querySelector('[role="alert"]')?.textContent).toBe("Wait 8 seconds.");
    expect(described()).toBe("You were signed out. Wait 8 seconds.");
    expect(field("password").getAttribute("aria-invalid")).toBe("true");
    expect(entered).toEqual([]);
    expect(button(view, "Sign in")?.disabled).toBe(false);
  });
});

describe("what a browser remembers of its people", () => {
  it("keeps their names, the latest first, and once however they are written", () => {
    rememberPerson({ id: "p1", name: "Ana" });
    rememberPerson({ id: "p2", name: "Sam" });
    rememberPerson({ id: "p1", name: "ANA" });
    expect(namesSeen()).toEqual(["ANA", "Sam"]);
    for (let one = 0; one < 12; one += 1) rememberPerson({ id: `q${String(one)}`, name: `Guest ${String(one)}` });
    expect(namesSeen()).toHaveLength(8);
    window.localStorage.setItem("tavi.people.names", "not json");
    expect(namesSeen()).toEqual([]);
  });

  it("forgets what one person left once another signs in, and keeps the language and a paired screen", () => {
    rememberPerson({ id: "p1", name: "Ana" });
    window.localStorage.setItem("tavi.chatpanel.seen", "{}");
    window.sessionStorage.setItem("tavi.task", "{}");
    rememberPerson({ id: "p1", name: "Ana" });
    expect(window.localStorage.getItem("tavi.chatpanel.seen")).toBe("{}");
    window.localStorage.setItem(LOCALE_STORAGE_KEY, "bg");
    window.localStorage.setItem("tavi.display.token", "screen");
    rememberPerson({ id: "p2", name: "Sam" });
    expect([window.localStorage.getItem("tavi.chatpanel.seen"), window.sessionStorage.getItem("tavi.task")]).toEqual([null, null]);
    forgetPerson();
    expect(window.localStorage.getItem(LOCALE_STORAGE_KEY)).toBe("bg");
    expect(window.localStorage.getItem("tavi.display.token")).toBe("screen");
    expect(namesSeen()).toEqual(["Sam", "Ana"]);
  });

  it("forgets what somebody else left in a tab, whichever tab the next person signed in on first", () => {
    const local = window.localStorage;
    const session = window.sessionStorage;
    rememberPerson({ id: "p1", name: "Ana" });
    // This tab is Ana's, with her chat open. Sam signed in on another tab, so the browser is his already.
    session.setItem("tavi.task", "anas");
    session.setItem("tavi.session", "just opened");
    local.setItem("tavi.people.last", "p2");
    local.setItem("tavi.chatpanel.seen", "sams");
    expect(rememberPerson({ id: "p2", name: "Sam" })).toBe(true);
    expect(session.getItem("tavi.task")).toBeNull();
    expect(session.getItem("tavi.session")).toBe("just opened");
    expect(local.getItem("tavi.chatpanel.seen")).toBe("sams");
    expect(rememberPerson({ id: "p2", name: "Sam" })).toBe(false);
    // A new tab was opened by whoever signs in now: its address is theirs.
    session.clear();
    expect(rememberPerson({ id: "p1", name: "Ana" })).toBe(false);
  });

  it("keeps what the main admin left before people signed in, for a page opened from a terminal link", () => {
    window.localStorage.setItem("tavi.chatpanel.seen", "{}");
    expect(openedFor("p0")).toBe(false);
    expect(window.localStorage.getItem("tavi.chatpanel.seen")).toBe("{}");
    expect(namesSeen()).toEqual([]);
    rememberPerson({ id: "p1", name: "Ana" });
    expect(window.localStorage.getItem("tavi.chatpanel.seen")).toBeNull();
    expect(openedFor("p0")).toBe(true);
  });

  it("shows somebody under their new name, in the same place", () => {
    rememberPerson({ id: "p1", name: "Ana" });
    rememberPerson({ id: "p2", name: "Sam" });
    personRenamed("Ana", "Anna");
    expect(namesSeen()).toEqual(["Sam", "Anna"]);
    personRenamed("Anna", "Sam");
    expect(namesSeen()).toEqual(["Sam"]);
    personRenamed("Nobody", "Leo");
    expect(namesSeen()).toEqual(["Sam"]);
  });

  it("says once what the page before it left to say", () => {
    leaveNotice("Still listed.");
    expect([takeNotice(), takeNotice()]).toEqual(["Still listed.", undefined]);
  });

  it("takes the browser's own language where Tavi speaks it, until one was shown", async () => {
    await setLocale("en", { keep: false });
    expect(storedLocale("bg")).toBe("bg");
    await setLocale("en");
    expect(storedLocale("bg")).toBe("en");
    expect(browserLocale(["de-DE", "bg-BG", "en-US"])).toBe("bg");
    expect(browserLocale(["de-DE"])).toBe("en");
    expect(browserLocale([])).toBe("en");
  });
});
