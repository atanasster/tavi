// @vitest-environment jsdom
import { describe, expect, it } from "vitest";

import type { ClientResponse } from "@tavi/client/browser";
import type { CredentialUses } from "@tavi/contracts";

import { CredentialsSettings } from "../../../src/features/settings/CredentialsSettings.js";
import type { SettingsClient } from "../../../src/lib/ipc.js";
import { announced, freshAnnouncer } from "../../announced.js";
import { button, clickSettled, fill, mountSettled, pageOf } from "../../support/dom.js";
import { choose, groupOf, rowIn, rowNames } from "../../support/setting-rows.js";
import { InWorkspace } from "../../support/workspace.js";

/** Settings → Advanced → Stored keys: each key named by what uses it, and never its value. */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const USES: CredentialUses = {
  openrouter: [{ by: "models", name: "OpenRouter" }],
  "channels.abc.token": [{ by: "app", name: "Telegram", health: "error" }],
  "channels.def.id": [{ by: "app", name: "Discord", health: "ready" }],
  "channels.def.token": [{ by: "app", name: "Discord", health: "ready" }],
  "plugins.mcp.todoist.oauth": [{ by: "app", name: "Todoist", health: "ready" }],
  serpapi: [{ by: "flights" }],
};

function owner(answer: Record<string, unknown> = {}) {
  const sent: Record<string, unknown>[] = [];
  const client: SettingsClient = {
    request: async (_command, payload) => {
      const body = payload as Record<string, unknown>;
      sent.push(body);
      return { ok: true, result: body["action"] === "list" ? { credentials: [], unusable: [], ...answer } : {} } as ClientResponse;
    },
  };
  return { client, sent };
}

const keysPage = (client: SettingsClient) => {
  freshAnnouncer();
  return mountSettled(
    <InWorkspace client={client}>
      <CredentialsSettings />
    </InWorkspace>,
  );
};
const helpOf = (row: HTMLElement) => row.querySelector(".setting-help")?.textContent;

describe("Stored keys", () => {
  it("names each key by what uses it, with how that is now, and those that nothing uses last", async () => {
    const { client, sent } = owner({ credentials: ["left-over", ...Object.keys(USES)], uses: USES });
    const view = await keysPage(client);
    expect(sent).toEqual([{ action: "list", uses: true }]);
    const keys = groupOf(view, "Keys");
    expect(rowNames(keys)).toEqual(["Discord: id", "Discord: token", "OpenRouter", "SerpApi key", "Telegram", "Todoist", "left-over"]);
    expect(helpOf(rowIn(keys, "OpenRouter"))).toBe("Used by Models");
    expect(helpOf(rowIn(keys, "SerpApi key"))).toBe("Used by Flights");
    expect(helpOf(rowIn(keys, "left-over"))).toBe("No known use");
    // What is well says nothing; what is not says how it is.
    expect(rowIn(keys, "Telegram").querySelector(".badge")).not.toBeNull();
    expect(keys.querySelectorAll(".badge")).toHaveLength(1);
    // The reference is folded away.
    expect(rowIn(keys, "Telegram").querySelector(".setting-details code")?.textContent).toBe("channels.abc.token");
    // A sign-in has no value to paste.
    expect(button(rowIn(keys, "Todoist"), "Replace…")).toBeUndefined();
    expect(rowIn(keys, "Todoist").textContent).toContain("sign in again in Apps");
  });

  it("lists them by their references when the owner cannot say what uses them, and claims nothing", async () => {
    const { client } = owner({ credentials: ["ollama.apiKey.1", "serpapi"] });
    const view = await keysPage(client);
    const keys = groupOf(view, "Keys");
    expect(rowNames(keys)).toEqual(["ollama API key", "serpapi"]);
    expect(keys.textContent).not.toContain("No known use");
    await choose(keys, "serpapi", "Delete…");
    expect(pageOf(view).dialog().textContent).toContain("Tavi could not say what that is.");
  });

  it("tells apart two keys of one thing: by which each is, and two accounts of one app by whose they are", async () => {
    const telegram = [{ by: "app", name: "Telegram", health: "ready" }] as const;
    const mail = (account: string) => [{ by: "app", name: "Mail", account, health: "ready" }] as const;
    const pdf = `pdf.${"a".repeat(64)}`;
    const uses: CredentialUses = {
      ...{
        "channels.one.token": telegram,
        "channels.two.token": telegram,
        "channels.home.token": mail("me@example.com"),
        "channels.work.token": mail("work@example.com"),
        "search.brave": [{ by: "search", name: "brave", search: "brave" }],
      },
      [pdf]: [{ by: "pdf" }],
    };
    const view = await keysPage(owner({ credentials: Object.keys(uses), uses }).client);
    expect(rowNames(groupOf(view, "Keys"))).toEqual([
      "Brave Search",
      "Mail: me@example.com",
      "Mail: work@example.com",
      "PDF password",
      "Telegram: channels.one.token",
      "Telegram: channels.two.token",
    ]);
  });

  it("offers no value to paste for a sign-in with ChatGPT, and says where to sign in again", async () => {
    const uses: CredentialUses = { chatgpt: [{ by: "models", name: "ChatGPT", signIn: true }] };
    const row = rowIn(await keysPage(owner({ credentials: ["chatgpt"], uses }).client), "ChatGPT");
    expect(button(row, "Replace…")).toBeUndefined();
    expect(row.textContent).toContain("sign in again in Models");
  });

  it("replaces a key's value, which it never shows", async () => {
    const { client, sent } = owner({ credentials: ["openrouter"], uses: USES });
    const view = await keysPage(client);
    await clickSettled(view.querySelector('[aria-label="Replace… the key “OpenRouter”"]'));
    const { dialog, inDialog } = pageOf(view);
    const field = dialog().querySelector("input");
    expect(field?.value).toBe("");
    expect(field?.className).toBe("secret");
    await fill(field, " sk-new ");
    await inDialog("Store key");
    expect(sent.find(({ action }) => action === "set")).toEqual({ action: "set", reference: "openrouter", value: "sk-new" });
    expect(announced()).toBe("Replaced the key “OpenRouter”.");
  });

  it("says what stops before it deletes a key", async () => {
    const { client, sent } = owner({ credentials: ["openrouter", "serpapi", "left-over"], uses: USES });
    const view = await keysPage(client);
    const { dialog, inDialog } = pageOf(view);
    const asked = async (name: string) => {
      await choose(view, name, "Delete…");
      const said = dialog().querySelector("p")?.textContent;
      expect(sent.some(({ action }) => action === "delete")).toBe(false);
      return said;
    };
    expect(await asked("SerpApi key")).toBe("Used by Flights. Flights are still searched, without SerpApi. The key is gone for good.");
    await inDialog("Cancel");
    expect(await asked("left-over")).toBe("Tavi knows of nothing that uses it. The key is gone for good.");
    await inDialog("Cancel");
    expect(await asked("OpenRouter")).toBe("Used by Models. OpenRouter stops working until it has a key again. The key is gone for good.");
    await inDialog("Delete");
    expect(sent.find(({ action }) => action === "delete")).toEqual({ action: "delete", reference: "openrouter" });
    expect(announced()).toBe("Deleted the key “OpenRouter”.");
  });

  it("says whether they are encrypted and where the key to them is, and how to encrypt them when they are not", async () => {
    const kept = async (encryption: Record<string, unknown>) => rowIn(await keysPage(owner({ encryption }).client), "Encryption");
    const keychain = await kept({ kept: "keychain", keychain: "the macOS Keychain" });
    expect(helpOf(keychain)).toBe("Encrypted; key in the macOS Keychain");
    expect(keychain.querySelector(".setting-value")?.textContent).toBe("On");
    expect(helpOf(await kept({ kept: "file" }))).toBe("Encrypted; the key is in Tavi's own folder");
    expect(helpOf(await kept({ kept: "systemd" }))).toBe("Encrypted; key kept by systemd");
    const plain = await kept({ kept: "none" });
    expect(plain.querySelector(".badge-warning")?.textContent).toBe("not encrypted");
    expect(plain.querySelector("code.command")?.textContent).toBe("tavi credentials encrypt");
    // An owner that does not say: no row, rather than a guess.
    const older = await keysPage(owner().client);
    expect(rowNames(older)).toEqual(["No keys yet", "Add a key by name"]);
  });

  it("adds a key under a name, and says when that would replace one", async () => {
    const { client, sent } = owner({ credentials: ["openai.apiKey"], uses: {} });
    const view = await keysPage(client);
    await clickSettled(view.querySelector('[aria-label="Add key… by name"]'));
    const { dialog, inDialog } = pageOf(view);
    const [reference, value] = [...dialog().querySelectorAll("input")];
    await fill(reference, "openai.apiKey");
    expect(dialog().textContent).toContain("openai.apiKey is stored: this replaces its value.");
    await fill(reference, "acme.key");
    expect(dialog().textContent).not.toContain("this replaces its value");
    await fill(value, "abc");
    await inDialog("Store key");
    expect(sent.find(({ action }) => action === "set")).toEqual({ action: "set", reference: "acme.key", value: "abc" });
    expect(announced()).toBe("Stored the key “acme.key”.");
  });

  it("names the files that lie among the keys and are none", async () => {
    const view = await keysPage(owner({ unusable: ["NOTES.txt"] }).client);
    const row = rowIn(view, "Files that are not keys");
    expect(row.querySelector(".setting-value")?.textContent).toBe("1");
    expect(row.querySelector(".setting-details code")?.textContent).toBe("NOTES.txt");
  });
});
