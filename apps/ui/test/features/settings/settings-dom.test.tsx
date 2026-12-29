// @vitest-environment jsdom
import { act } from "react";
import { describe, expect, it } from "vitest";

import type { ClientResponse } from "@tavi/client/browser";

import type { Outcome, SettingsClient } from "../../../src/lib/ipc.js";
import { CredentialsSettings } from "../../../src/features/settings/CredentialsSettings.js";
import { Modal } from "../../../src/ui/Modal.js";
import { useLoaded } from "../../../src/hooks/use-loaded.js";
import { WebSearchFormModal } from "../../../src/features/settings/WebSearchFormModal.js";
import type { WebSearchFormValues } from "../../../src/features/settings/search-api.js";
import { InWorkspace } from "../../support/workspace.js";
import { button, click, mount, unmountAll } from "../../support/dom.js";

/** The settings views' behaviour in a DOM: what a click, a key or a keystroke does. */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** Type into a React-controlled input, as a user does. */
async function type(input: HTMLInputElement, value: string): Promise<void> {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  await act(async () => {
    setter?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

const byLabel = (container: HTMLElement, text: string): HTMLInputElement => {
  const label = [...container.querySelectorAll("label")].find((candidate) => candidate.textContent?.startsWith(text));
  const input =
    label?.htmlFor === undefined || label.htmlFor === "" ? undefined : container.querySelector<HTMLInputElement>(`[id="${label.htmlFor}"]`);
  if (input === null || input === undefined) throw new Error(`no field labelled ${text}`);
  return input;
};

function Loaded({ load }: { readonly load: () => Promise<Outcome<string>> }) {
  const { data, error, reload } = useLoaded(load);
  return (
    <p>
      <span id="data">{data ?? "-"}</span>
      <span id="error">{error ?? "-"}</span>
      <button type="button" onClick={reload}>
        reload
      </button>
    </p>
  );
}

describe("useLoaded", () => {
  it("keeps a refusal beside the last good data, asks again on reload, and drops an answer that arrives after unmount", async () => {
    const answers: Outcome<string>[] = [
      { ok: true, value: "first" },
      { ok: false, message: "refused" },
      { ok: true, value: "second" },
    ];
    let calls = 0;
    const view = await mount(<Loaded load={() => Promise.resolve(answers[calls++] ?? { ok: true, value: "more" })} />);
    expect(view.querySelector("#data")?.textContent).toBe("first");
    await click(button(view, "reload"));
    expect(view.querySelector("#data")?.textContent).toBe("first");
    expect(view.querySelector("#error")?.textContent).toBe("refused");
    await click(button(view, "reload"));
    expect(view.querySelector("#data")?.textContent).toBe("second");
    expect(view.querySelector("#error")?.textContent).toBe("-");

    let late: (outcome: Outcome<string>) => void = () => undefined;
    const pending = await mount(<Loaded load={() => new Promise((resolve) => (late = resolve))} />);
    unmountAll();
    // No warning, no throw: the unmounted page takes nothing.
    await act(async () => late({ ok: true, value: "too late" }));
    expect(pending.querySelector("#data")).toBeNull();
  });
});

describe("Modal", () => {
  it("closes on Escape and its close button, not on the backdrop or a click inside, and not while busy", async () => {
    let closed = 0;
    const view = await mount(
      <Modal title="Title" onClose={() => (closed += 1)}>
        <input aria-label="inside" />
      </Modal>,
    );
    const dialog = view.querySelector("dialog");
    expect(dialog?.getAttribute("aria-labelledby")).toBe(view.querySelector("h2")?.id);
    // Focus moves in, past the header's close button.
    expect(document.activeElement).toBe(view.querySelector("input"));
    await click(view.querySelector("input"));
    expect(closed).toBe(0);
    // The backdrop: a stray click beside a half-filled form does not lose it.
    await click(dialog);
    expect(closed).toBe(0);
    await act(async () => dialog?.dispatchEvent(new Event("cancel", { cancelable: true })));
    expect(closed).toBe(1);
    await click(view.querySelector("button[aria-label='Close dialog']"));
    expect(closed).toBe(2);

    unmountAll();
    let busyClosed = 0;
    const busy = await mount(
      <Modal title="Busy" busy onClose={() => (busyClosed += 1)}>
        <p>saving</p>
      </Modal>,
    );
    await act(async () => busy.querySelector("dialog")?.dispatchEvent(new Event("cancel", { cancelable: true })));
    const close = busy.querySelector<HTMLButtonElement>("button[aria-label='Close dialog']");
    // Still focusable and named while busy, but a press does nothing.
    expect(close?.getAttribute("aria-disabled")).toBe("true");
    await click(close);
    expect(busyClosed).toBe(0);
  });
});

describe("WebSearchFormModal", () => {
  it("shows errors only once a save is tried, drops a hidden key on a kind that takes none, and keeps a typed name", async () => {
    const saved: WebSearchFormValues[] = [];
    const view = await mount(
      <WebSearchFormModal taken={[]} onClose={() => undefined} onSave={(values) => Promise.resolve(void saved.push(values))} />,
    );
    // Brave needs a key: nothing said until Save.
    await click(view.querySelector('input[value="brave"]'));
    expect(byLabel(view, "Name").value).toBe("brave");
    expect(view.querySelector(".failure")).toBeNull();
    await click(button(view, "Save"));
    expect(view.textContent).toContain("Brave Search needs an API key");
    expect(saved).toEqual([]);

    await type(byLabel(view, "Brave Search API key"), "bsk-hidden");
    await type(byLabel(view, "Name"), "mine");
    // SearXNG takes no key: the one typed for Brave is dropped, the typed name kept.
    await click(view.querySelector('input[value="searxng"]'));
    expect(byLabel(view, "Name").value).toBe("mine");
    await type(byLabel(view, "Instance address"), "http://127.0.0.1:8888");
    await click(button(view, "Save"));
    expect(saved).toEqual([{ kind: "searxng", providerId: "mine", baseUrl: "http://127.0.0.1:8888", apiKey: "" }]);
  });

  it("names a default after the kind, and says a taken name is taken", async () => {
    const view = await mount(
      <WebSearchFormModal taken={["tavily", "serper"]} onClose={() => undefined} onSave={() => Promise.resolve(undefined)} />,
    );
    expect(byLabel(view, "Name").value).toBe("tavily-2");
    await click(view.querySelector('input[value="serper"]'));
    expect(byLabel(view, "Name").value).toBe("serper-2");
    await type(byLabel(view, "Name"), "serper");
    await click(button(view, "Save"));
    expect(view.textContent).toContain("A service of this name exists");
  });
});

describe("CredentialsSettings", () => {
  it("says whether the store is encrypted and where its key is, and how to encrypt it when it is not", async () => {
    const answering = (encryption: Record<string, unknown> | undefined): SettingsClient => ({
      request: () =>
        Promise.resolve({ ok: true, result: { credentials: [], unusable: [], ...(encryption === undefined ? {} : { encryption }) } }),
    });
    const keychain = await mount(
      <InWorkspace client={answering({ kept: "keychain", keychain: "the macOS Keychain" })}>
        <CredentialsSettings />
      </InWorkspace>,
    );
    expect(keychain.querySelector(".credential-encryption")?.textContent).toBe("Encrypted; key in the macOS Keychain");
    unmountAll();
    const file = await mount(
      <InWorkspace client={answering({ kept: "file" })}>
        <CredentialsSettings />
      </InWorkspace>,
    );
    expect(file.querySelector(".credential-encryption")?.textContent).toBe("Encrypted; key in credentials.key in the data directory");
    unmountAll();
    const plain = await mount(
      <InWorkspace client={answering({ kept: "none" })}>
        <CredentialsSettings />
      </InWorkspace>,
    );
    expect(plain.querySelector(".credential-encryption")?.textContent).toBe("Not encrypted: run tavi credentials encrypt");
    expect(plain.querySelector(".credential-encryption code.command")?.textContent).toBe("tavi credentials encrypt");
    unmountAll();
    // An owner that does not say: no line, rather than a guess.
    const older = await mount(
      <InWorkspace client={answering(undefined)}>
        <CredentialsSettings />
      </InWorkspace>,
    );
    expect(older.querySelector(".credential-encryption")).toBeNull();
  });

  it("never prefills a value, keeps a replaced reference read-only, and asks before deleting", async () => {
    const sent: { command: string; payload: Record<string, unknown> }[] = [];
    const client: SettingsClient = {
      request: (command, payload) => {
        sent.push({ command, payload: payload as Record<string, unknown> });
        const action = (payload as { action: string }).action;
        const answer: ClientResponse =
          action === "list" ? { ok: true, result: { credentials: ["openai.apiKey"], unusable: [] } } : { ok: true, result: {} };
        return Promise.resolve(answer);
      },
    };
    const view = await mount(
      <InWorkspace client={client}>
        <CredentialsSettings />
      </InWorkspace>,
    );
    expect(view.textContent).toContain("openai.apiKey");

    await click(view.querySelector('[aria-label="Replace openai.apiKey"]'));
    const reference = byLabel(view, "Reference");
    expect(reference.readOnly).toBe(true);
    expect(reference.value).toBe("openai.apiKey");
    const value = byLabel(view, "Value");
    expect(value.value).toBe("");
    expect(value.className).toBe("secret");
    await type(value, " sk-new ");
    await click(button(view, "Store"));
    expect(sent.find((request) => request.payload["action"] === "set")?.payload).toEqual({
      action: "set",
      reference: "openai.apiKey",
      value: "sk-new",
    });
    expect(view.textContent).toContain("openai.apiKey stored.");

    // Delete: nothing is sent until it is confirmed.
    await click(view.querySelector('[aria-label="Delete openai.apiKey"]'));
    expect(sent.some((request) => request.payload["action"] === "delete")).toBe(false);
    expect(view.textContent).toContain("stops working until it is set again");
    await click([...view.querySelectorAll("dialog button")].find((candidate) => candidate.textContent === "Delete"));
    expect(sent.find((request) => request.payload["action"] === "delete")?.payload).toEqual({
      action: "delete",
      reference: "openai.apiKey",
    });
    expect(view.textContent).toContain("openai.apiKey deleted.");
  });

  it("says a new reference that is stored already would be replaced", async () => {
    const client: SettingsClient = {
      request: () => Promise.resolve({ ok: true, result: { credentials: ["openai.apiKey"], unusable: [] } }),
    };
    const view = await mount(
      <InWorkspace client={client}>
        <CredentialsSettings />
      </InWorkspace>,
    );
    await click(button(view, "Set a credential"));
    await type(byLabel(view, "Reference"), "openai.apiKey");
    expect(view.textContent).toContain("openai.apiKey is stored: this replaces its value.");
  });
});
