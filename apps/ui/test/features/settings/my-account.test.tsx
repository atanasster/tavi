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

afterEach(async () => {
  window.localStorage.clear();
  await setLocale("en");
});

/** As the app shows it: drawn anew in each language. */
function Page({ onChanged }: { readonly onChanged: () => void }) {
  return <MyAccount key={useLocale()} onChanged={onChanged} />;
}

async function account(refusal?: { readonly code: string; readonly message: string }) {
  let person: object = SAM;
  let changed = 0;
  const asked: PeoplePayload[] = [];
  const request = async (command: string, given?: unknown) => {
    if (command === "workspace-settings") {
      const effective = { timezone: "Europe/Sofia", locale: "en" };
      return { ok: true, result: { workspaceId: "default", revision: 1, settings: {}, effective, hostTimezone: "UTC" } };
    }
    if (command === "browser") return { ok: true, result: { closed: 1 } };
    const payload = given as PeoplePayload;
    if (payload.action !== "me") asked.push(payload);
    if (payload.action !== "me" && refusal !== undefined) return { ok: false, error: refusal };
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
    await clickSettled(button(view, "Clear browser profile…"));
    await clickSettled(button(document.body, "Clear profile"));
    expect(view.textContent).toContain("Browser profile cleared; 1 browser session closed.");
  });

  it("calls the person what they say, and keeps their tile under the new name", async () => {
    rememberPerson({ id: "p-sam", name: "Sam" });
    const { view, asked, changed } = await account();
    const name = view.querySelector<HTMLInputElement>('input[name="person"]');
    expect([name?.value, button(view, "Save")?.disabled]).toEqual(["Sam", true]);
    await fill(name, " Samuel ");
    await clickSettled(button(view, "Save"));
    expect(asked).toEqual([{ action: "profile", name: "Samuel" }]);
    expect([namesSeen(), changed()]).toEqual([["Samuel"], 1]);
    expect(view.textContent).toContain("Saved.");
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
    expect(view.textContent).toContain(translateNow("settings.account.saved"));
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

  it("changes the password with the present one, and keeps neither on the page", async () => {
    const { view, asked } = await account();
    const fields = () => [...view.querySelectorAll<HTMLInputElement>('input[type="password"]')];
    expect(button(view, "Change password")?.disabled).toBe(true);
    await fill(fields()[0], "three small green boats");
    await fill(fields()[1], "four wooden garden chairs");
    await clickSettled(button(view, "Change password"));
    expect(asked).toEqual([{ action: "password", current: "three small green boats", next: "four wooden garden chairs" }]);
    expect(fields().map((field) => field.value)).toEqual(["", ""]);
    expect(view.textContent).toContain("Your password is changed");
  });

  it("keeps what was typed when the present password is wrong, and says so", async () => {
    const { view } = await account({ code: "NOT_AUTHORIZED", message: "That is not your password now" });
    const [current, next] = view.querySelectorAll<HTMLInputElement>('input[type="password"]');
    await fill(current, "three small red boats");
    await fill(next, "four wooden garden chairs");
    await clickSettled(button(view, "Change password"));
    expect(view.textContent).toContain("That is not your password now");
    expect(current?.value).toBe("three small red boats");
  });
});
