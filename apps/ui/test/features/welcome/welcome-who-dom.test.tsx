// @vitest-environment jsdom
import type { HubStatus } from "@tavi/contracts";
import axe from "axe-core";
import { act, useState } from "react";
import { describe, expect, it } from "vitest";

import { Welcome } from "../../../src/features/welcome/Welcome.js";
import type { SettingsClient } from "../../../src/lib/ipc.js";
import { button, clickSettled, mount, settle } from "../../support/dom.js";
import { WELCOME_FLOW } from "../../support/onboarding.js";

/** Welcome's first question, who will use Tavi here, and the household's first account. */

const PASSWORD = "three small green boats";
const HUB: HubStatus = {
  mode: "solo",
  chosen: false,
  port: 8790,
  listen: "auto",
  urls: [],
  open: [],
  followed: true,
  admin: { name: "Admin", hasPassword: false },
};
const ADDRESSES = ["http://192.168.1.20:8790", "http://study.local:8790"];

/** Welcome on a first run at `stepId`, over an owner whose hub is `hub`: undefined, and it refuses to say. */
async function welcome(
  hub: HubStatus | undefined,
  {
    stepId,
    all = false,
    firstRun = true,
    done = false,
    open = ADDRESSES,
    signedIn = false,
  }: { signedIn?: boolean; stepId?: string; all?: boolean; firstRun?: boolean; done?: boolean; open?: string[] } = {},
) {
  let now = hub;
  const sent: Record<string, unknown>[] = [];
  const steps: (string | undefined)[] = [];
  const loaded: string[] = [];
  let lost = false;
  const answer = (command: string, payload: Record<string, unknown>): unknown => {
    if (command === "onboarding" && payload["action"] === "flow") return WELCOME_FLOW;
    if (command === "onboarding" && payload["action"] === "status")
      return {
        workspaceId: "default",
        providerId: "tavi.onboarding",
        steps: [
          { kind: "model", state: done ? "done" : "todo", detail: "" },
          { kind: "about", state: done ? "done" : "todo", detail: "" },
        ],
        complete: false,
        firstRun,
        open: ["model", "about"],
      };
    if (command === "onboarding" && payload["action"] === "detect") return { env: [], local: [], existing: [] };
    return {};
  };
  const client: SettingsClient = {
    request: (async (command: string, payload: Record<string, unknown>) => {
      if (command !== "hub") return { ok: true, result: answer(command, payload) };
      if (now === undefined) return { ok: false, error: { code: "NOT_AUTHORIZED", message: "Only a terminal can do that" } };
      if (payload["action"] === "status") return { ok: true, result: now };
      sent.push(payload);
      if (payload["password"] === "password") return { ok: false, error: { code: "INVALID_INPUT", message: "Too common" } };
      const on = payload["action"] === "on";
      const name = (payload["name"] as string | undefined) ?? now.admin.name;
      now = {
        ...now,
        mode: on ? "hub" : "solo",
        chosen: true,
        urls: on ? ADDRESSES : [],
        open: on ? open : [],
        admin: { name, hasPassword: on || now.admin.hasPassword },
      };
      if (lost) {
        lost = false;
        return { ok: false, error: { code: "UNAVAILABLE", message: "The connection was lost" } };
      }
      return { ok: true, result: now };
    }) as SettingsClient["request"],
  };
  function Routed() {
    const [at, setAt] = useState(stepId);
    return (
      <Welcome
        client={client}
        workspaceId="default"
        signedIn={signedIn}
        stepId={at}
        all={all}
        onStep={(next) => {
          steps.push(next);
          setAt(next);
        }}
        onLeave={() => undefined}
        onSettings={() => undefined}
        reload={(path) => loaded.push(path)}
      />
    );
  }
  const view = await mount(<Routed />);
  await settle();
  const heading = (): string | undefined => view.querySelector("h1")?.textContent ?? undefined;
  const press = async (text: string): Promise<void> => {
    await clickSettled(button(view, text));
    await settle();
  };
  const type = async (name: string, text: string): Promise<void> =>
    await act(async () => {
      const input = view.querySelector<HTMLInputElement>(`input[name="${name}"]`);
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, text);
      input?.dispatchEvent(new Event("input", { bubbles: true }));
    });
  const card = (text: string) => [...view.querySelectorAll("button")].find((one) => one.textContent?.startsWith(text) === true);
  /** Somebody changes the hub in a terminal, while the page is open. */
  const atTerminal = (change: Partial<HubStatus>): void => {
    if (now !== undefined) now = { ...now, ...change };
  };
  /** The next change is made, and its answer never arrives. */
  const loseAnswer = (): void => {
    lost = true;
  };
  return { atTerminal, loseAnswer, view, sent, steps, loaded, heading, press, type, card };
}

describe("who will use Tavi here", () => {
  it("says what each device becomes before others are let in, and nothing of it to one person", async () => {
    const { view, card } = await welcome({ ...HUB, devices: [{ name: "Kitchen" }, { name: "Desk", of: "Maya" }, {}] });
    const lines = () => [...view.querySelectorAll(".notice li")].map((line) => line.textContent);
    expect(lines()).toEqual([]);
    await clickSettled(card("My household"));
    expect(lines()).toEqual([
      "Kitchen: shared by everyone at home, with nothing of your memory, reminders or private accounts",
      "Desk: Maya's",
      "This computer's speaker: shared by everyone at home, with nothing of your memory, reminders or private accounts",
    ]);
    expect((await axe.run(view, { rules: { "color-contrast": { enabled: false } } })).violations).toEqual([]);
  });

  it("is asked before the steps of a first run, and one person goes on to them", async () => {
    const { view, sent, steps, loaded, heading, press, card } = await welcome(HUB);
    expect(heading()).toBe("Who will use Tavi here?");
    expect(document.activeElement).toBe(view.querySelector("h1"));
    expect(steps).toEqual(["who"]);
    expect(card("Just me")?.getAttribute("aria-pressed")).toBe("true");
    expect((await axe.run(view, { rules: { "color-contrast": { enabled: false } } })).violations).toEqual([]);
    await press("Continue");
    expect(sent).toEqual([{ action: "off" }]);
    expect(steps).toEqual(["who", "model"]);
    // Nobody signs in, before or after: nothing around the page changed.
    expect(loaded).toEqual([]);
    // Asked again from the rail, and answered the same, it changes nothing.
    await press("Who uses Tavi here");
    await press("Continue");
    expect(sent).toHaveLength(1);
    expect(steps.slice(2)).toEqual(["who", "model"]);
  });

  it("makes the household's first account, shows where it is reached, and loads the page again", async () => {
    // The owner may name either first: the code is of the number.
    const { view, sent, loaded, heading, press, type, card } = await welcome(HUB, { open: ADDRESSES.toReversed() });
    await clickSettled(card("My household"));
    await press("Continue");
    expect(heading()).toBe("Create your account");
    expect((await axe.run(view, { rules: { "color-contrast": { enabled: false } } })).violations).toEqual([]);
    await type("username", " ");
    await press("Create account");
    expect(view.textContent).toContain("Type your name.");
    await type("username", " Ana ");
    await press("Create account");
    expect(view.textContent).toContain("Type your password.");
    expect(document.activeElement).toBe(view.querySelector('input[name="new-password"]'));
    expect(sent).toEqual([]);
    await type("new-password", "short");
    expect(view.textContent).toContain("5 of at least 8 characters");
    await type("new-password", "password");
    await press("Create account");
    expect(view.textContent).toContain("Too common");
    // Back where it is typed, with all of it selected.
    const field = view.querySelector<HTMLInputElement>('input[name="new-password"]');
    expect(document.activeElement).toBe(field);
    expect(field?.getAttribute("aria-invalid")).toBe("true");
    expect([field?.selectionStart, field?.selectionEnd]).toEqual([0, "password".length]);
    await type("new-password", PASSWORD);
    expect(view.textContent).toContain("23 characters: a good length");
    await press("Show");
    expect(view.querySelector('input[name="new-password"]')?.getAttribute("type")).toBe("text");
    await type("home", "The Hill");
    await press("Create account");
    expect(sent.at(-1)).toEqual({ action: "on", name: "Ana", password: PASSWORD, home: "The Hill" });
    expect(heading()).toBe("Your household can reach Tavi");
    expect(view.textContent).toContain("sign in as Ana");
    for (const address of ADDRESSES) expect(view.textContent).toContain(address);
    expect(view.textContent).not.toContain("do not answer yet");
    expect(view.querySelector(".qr-code")?.getAttribute("aria-label")).toBe("QR code of http://192.168.1.20:8790");
    expect(view.textContent).not.toContain(PASSWORD);
    await press("Continue");
    expect(loaded).toEqual(["/welcome/model"]);
  });

  it("leaves a home unnamed that was not named, and says when the addresses do not answer", async () => {
    const { view, sent, press, type, card } = await welcome(HUB, { open: [] });
    await clickSettled(card("My household"));
    await press("Continue");
    await type("new-password", PASSWORD);
    await press("Create account");
    expect(sent).toEqual([{ action: "on", name: "Admin", password: PASSWORD }]);
    expect(view.textContent).toContain("do not answer yet");
    // A code of what does not answer would only disappoint.
    expect(view.querySelector(".qr-code")).toBeNull();
    expect(view.textContent).not.toContain("scan this");
  });

  it("asks no second password of an admin who has one, and turns the hub off again", async () => {
    const known = { ...HUB, admin: { name: "Ana", hasPassword: true } };
    const on = await welcome(known);
    await clickSettled(on.card("My household"));
    expect(on.view.textContent).toContain("Ana has an account here already");
    await on.press("Continue");
    expect(on.sent).toEqual([{ action: "on" }]);
    const off = await welcome({ ...known, mode: "hub", chosen: true }, { stepId: "who" });
    await clickSettled(off.card("Just me"));
    expect(off.view.textContent).toContain("Everybody is signed out");
    await off.press("Continue");
    expect(off.sent).toEqual([{ action: "off" }]);
    expect(off.loaded).toEqual(["/welcome/model"]);
  });

  it("does not undo a hub that a terminal turned on while the question was open", async () => {
    const { view, sent, loaded, press, card, atTerminal } = await welcome(HUB);
    atTerminal({ mode: "hub", chosen: true, urls: ADDRESSES, open: ADDRESSES, admin: { name: "Ana", hasPassword: true } });
    await press("Continue");
    expect(sent).toEqual([]);
    expect(card("My household")?.getAttribute("aria-pressed")).toBe("true");
    await press("Continue");
    expect(sent).toEqual([]);
    // The page was loaded for one person: it loads again, for the household.
    expect(loaded).toEqual(["/welcome/model"]);
    expect(view.textContent).not.toContain("Create your account");
  });

  it("goes on when the account was made and its answer was lost", async () => {
    const { heading, press, type, card, loseAnswer } = await welcome(HUB);
    await clickSettled(card("My household"));
    await press("Continue");
    await type("new-password", PASSWORD);
    loseAnswer();
    await press("Create account");
    expect(heading()).toBe("Your household can reach Tavi");
  });

  it("moves to the closing words when every step is done", async () => {
    const { view, heading, press } = await welcome({ ...HUB, chosen: true }, { stepId: "who", done: true });
    await press("Continue");
    expect(heading()).toBe(WELCOME_FLOW.flow.done.title);
    expect(document.activeElement).toBe(view.querySelector("h1"));
  });

  it("is not asked where the owner does not answer it, once it is answered, or on a later visit", async () => {
    // Refused, or of an admin signed in, who may see the hub and not turn it on: the question's address leads to the steps.
    for (const page of [
      await welcome(undefined, { stepId: "who" }),
      await welcome({ ...HUB, mode: "hub" }, { stepId: "who", signedIn: true }),
    ]) {
      expect(page.steps).toEqual(["model"]);
      expect(button(page.view, "Who uses Tavi here")).toBeUndefined();
    }
    expect((await welcome({ ...HUB, chosen: true })).steps).toEqual(["model"]);
    expect((await welcome(HUB, { firstRun: false })).steps).toEqual(["model"]);
    // Setup walked again from the start asks it again, as the terminal does.
    expect((await welcome({ ...HUB, chosen: true }, { all: true })).steps).toEqual(["who"]);
  });
});
