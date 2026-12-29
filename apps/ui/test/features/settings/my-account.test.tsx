// @vitest-environment jsdom
import type { PeoplePayload } from "@tavi/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";

import { MyAccount } from "../../../src/features/settings/MyAccount.js";
import { namesSeen, rememberPerson } from "../../../src/features/startup/person.js";
import { setLocale, translateNow, useLocale } from "../../../src/lib/i18n.js";
import type { SettingsClient } from "../../../src/lib/ipc.js";
import { offeredWords, open, pick, selected } from "../../pick.js";
import { button, clickSettled, fill, mountSettled, settle } from "../../support/dom.js";
import { InWorkspace } from "../../support/workspace.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SAM = { principalId: "p-sam", name: "Sam", role: "member", state: "active", primary: false, language: null, timezone: null };

const signIn = (label: string) => ({
  id: label === "Chrome on macOS" ? "s1" : "s2",
  principalId: "p-sam",
  label,
  via: "lan",
  keep: true,
  createdAt: "2026-03-01T08:00:00.000Z",
  lastSeenAt: "2026-03-01T08:00:00.000Z",
  expiresAt: "2026-04-01T08:00:00.000Z",
  endedAt: null,
});

afterEach(async () => {
  window.localStorage.clear();
  await setLocale("en");
});

/** As the app shows it: drawn anew in each language. */
function Page({ onChanged }: { readonly onChanged: () => void }) {
  return <MyAccount key={useLocale()} account={{ signOut: async () => ({ ok: true, value: undefined }) }} onChanged={onChanged} />;
}

async function account(refusal?: { readonly code: string; readonly message: string }) {
  let person: object = SAM;
  let changed = 0;
  let labels = ["Safari on iPhone", "Chrome on macOS"];
  const asked: PeoplePayload[] = [];
  const request = async (command: string, given?: unknown) => {
    if (command === "workspace-settings") {
      const effective = { timezone: "Europe/Sofia", locale: "en" };
      return { ok: true, result: { workspaceId: "default", revision: 1, settings: {}, effective, hostTimezone: "UTC" } };
    }
    if (command === "browser") return { ok: true, result: { closed: 1 } };
    const payload = given as PeoplePayload;
    if (payload.action === "sign-ins") return { ok: true, result: { signIns: labels.map(signIn), current: "s1" } };
    if (payload.action !== "me") asked.push(payload);
    if (payload.action !== "me" && refusal !== undefined) return { ok: false, error: refusal };
    if (payload.action === "password") labels = labels.slice(1);
    if (payload.action === "profile") {
      const { action: _, ...change } = payload;
      person = { ...person, ...change };
    }
    return { ok: true, result: payload.action === "password" ? {} : { person, signInId: "s1" } };
  };
  const view = await mountSettled(
    <InWorkspace client={{ request } as unknown as SettingsClient} admin={false}>
      <Page onChanged={() => (changed += 1)} />
    </InWorkspace>,
  );
  const [language, timezone] = [...view.querySelectorAll("[data-value]")];
  return { view, asked, language, timezone, changed: () => changed };
}

describe("My account", () => {
  it("clears what the agent's browser keeps for this person", async () => {
    const { view } = await account();
    // The command is a terminal's, which a member has none of.
    expect(view.textContent).not.toContain("tavi browser clear-profile");
    await clickSettled(view.querySelector('[aria-label="Clear browser profile…"]'));
    await clickSettled(button(document.body, "Clear profile"));
    expect(view.textContent).toContain("Browser profile cleared; 1 browser session closed.");
  });

  it("calls the person what they say, and keeps their tile under the new name", async () => {
    rememberPerson({ id: "p-sam", name: "Sam" });
    const { view, asked, changed } = await account();
    const name = view.querySelector<HTMLInputElement>('input[name="person"]');
    expect([name?.value, button(view, "Save")]).toEqual(["Sam", undefined]);
    await fill(name, " Samuel ");
    await clickSettled(button(view, "Save"));
    expect(asked).toEqual([{ action: "profile", name: "Samuel" }]);
    expect([namesSeen(), changed()]).toEqual([["Samuel"], 1]);
    expect(view.textContent).toContain("Saved");
  });

  it("says why a name was not taken, and changes nothing", async () => {
    rememberPerson({ id: "p-sam", name: "Sam" });
    const { view, changed } = await account({ code: "CONFLICT", message: "Somebody here is called Maya already" });
    await fill(view.querySelector('input[name="person"]'), "Maya");
    await clickSettled(button(view, "Save"));
    expect(view.textContent).toContain("Somebody here is called Maya already");
    expect([namesSeen(), changed()]).toEqual([["Sam"], 0]);
  });

  it("speaks the language the person picks at once, and the household's again when they pick none", async () => {
    const { view, asked } = await account();
    const language = () => view.querySelector("[data-value]");
    expect(selected(language())).toBe("");
    await open(language());
    expect(offeredWords()[0]).toBe("As the household: English");
    await pick(language(), "bg");
    await vi.waitFor(() => expect(translateNow("settings.account.title")).toBe("Моят профил"));
    await settle();
    // Said in the new language, though the page was drawn anew.
    expect(view.textContent).toContain(translateNow("ui.setting.saved"));
    await pick(language(), "");
    await vi.waitFor(() => expect(translateNow("settings.account.title")).toBe("My account"));
    await settle();
    expect(asked).toEqual([
      { action: "profile", language: "bg" },
      { action: "profile", language: null },
    ]);
  });

  it("goes by the zone the person picks, or the household's", async () => {
    const { asked, timezone, changed } = await account();
    await open(timezone);
    expect(offeredWords()[0]).toBe("As the household: Europe/Sofia");
    await pick(timezone, "Asia/Tokyo");
    await pick(timezone, "");
    expect(asked).toEqual([
      { action: "profile", timezone: "Asia/Tokyo" },
      { action: "profile", timezone: null },
    ]);
    expect(changed()).toBe(2);
  });

  /** The password's dialog, opened from its row. */
  const passwords = async (view: HTMLElement) => {
    await clickSettled(view.querySelector('[aria-label="Change password…"]'));
    const dialog = () => document.querySelector("dialog");
    return { dialog, fields: () => [...document.querySelectorAll<HTMLInputElement>('dialog input[type="password"]')] };
  };

  it("changes the password with the present one, in a dialog that then closes", async () => {
    const { view, asked } = await account();
    const { dialog, fields } = await passwords(view);
    expect(button(document.body, "Change password")?.disabled).toBe(true);
    await fill(fields()[0], "three small green boats");
    await fill(fields()[1], "four wooden garden chairs");
    await clickSettled(button(document.body, "Change password"));
    expect(asked).toEqual([{ action: "password", current: "three small green boats", next: "four wooden garden chairs" }]);
    expect(dialog()).toBeNull();
    expect(view.textContent).toContain("Your password is changed");
    // The other devices are signed out, and are listed no longer.
    expect(view.textContent).toContain("Chrome on macOS");
    expect(view.textContent).not.toContain("Safari on iPhone");
  });

  it("keeps what was typed when the present password is wrong, and says so", async () => {
    const { view } = await account({ code: "NOT_AUTHORIZED", message: "That is not your password now" });
    const { dialog, fields } = await passwords(view);
    await fill(fields()[0], "three small red boats");
    await fill(fields()[1], "four wooden garden chairs");
    await clickSettled(button(document.body, "Change password"));
    expect(dialog()?.textContent).toContain("That is not your password now");
    expect(fields()[0]?.value).toBe("three small red boats");
  });

  it("puts back the zone from before when the new one was not taken, and says why on its row", async () => {
    const { view, timezone } = await account({ code: "UNAVAILABLE", message: "Tavi is stopping" });
    await pick(timezone, "Asia/Tokyo");
    await settle();
    expect(selected([...view.querySelectorAll("[data-value]")][1])).toBe("");
    expect(view.querySelector('[role="alert"]')?.textContent).toBe("Tavi is stopping");
  });

  it("lists where the person is signed in", async () => {
    const { view } = await account();
    expect([...view.querySelectorAll("h2")].map((title) => title.textContent)).toEqual(["You", "Signed in on", "Tavi’s browser"]);
  });
});
