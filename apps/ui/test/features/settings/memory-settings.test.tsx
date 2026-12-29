// @vitest-environment jsdom
import { effectiveMemorySettings, type MemoryProviderAnswer, type MemorySettings, type WorkspaceSettingsAnswer } from "@tavi/contracts";
import axe from "axe-core";
import { act } from "react";
import { afterEach, describe, expect, it } from "vitest";

import { MemorySettings as MemoryPage } from "../../../src/features/settings/MemorySettings.js";
import { setLocale } from "../../../src/lib/i18n.js";
import type { SettingsClient } from "../../../src/lib/ipc.js";
import { button, click, fill, mountSettled as mount, settle, unmountAll } from "../../support/dom.js";
import { pick, selected } from "../../pick.js";
import { InWorkspace } from "../../support/workspace.js";

/**
 * Settings → Memory: each row saves the whole memory section against the revision read, one after another; what would
 * send memory elsewhere is asked in a dialog first, with what the owner says it sends.
 */

afterEach(() => unmountAll());

/** An owner holding the settings document: each write is a compare-and-set, refused when stale. */
function owner(
  initial: MemorySettings | undefined,
  options: {
    readonly moveUnder?: boolean;
    readonly disclosure?: string;
    readonly personalDisclosure?: string;
    readonly provider?: Partial<MemoryProviderAnswer>;
  } = {},
) {
  const answerOf = (memory: MemorySettings | undefined, revision: number): WorkspaceSettingsAnswer => ({
    workspaceId: "default",
    revision,
    settings: memory === undefined ? {} : { memory },
    effective: { timezone: "UTC", memory: effectiveMemorySettings(memory) },
    hostTimezone: "UTC",
  });
  let answer = answerOf(initial, 3);
  const writes: Record<string, unknown>[] = [];
  /** The embedding connection bound now: a disclosure names it, and a confirm accepts only it. */
  let bound = "cloud";
  // The memory provider: the built-in and one plugin, each change after its disclosure.
  let provider: MemoryProviderAnswer = {
    workspaceId: "default",
    revision: 3,
    selected: "tavi.memoryprovider",
    serving: "tavi.memoryprovider",
    egress: { records: false, conversation: false, includePersonal: false },
    personalDisclosure: "Personal memory is your own and shared by all your workspaces.",
    providers: [
      { id: "tavi.memoryprovider", kind: "builtin", index: "host", capabilities: ["recall", "capture"], receives: [] },
      {
        id: "acme.memory",
        kind: "plugin",
        name: "Acme memory",
        index: "own",
        capabilities: ["recall"],
        receives: ["records", "conversation"],
        disclosure: "Memory provider: ranks what memory recalls.",
      },
    ],
    pendingRemovals: 0,
    ...options.provider,
  };
  const providerWrites: Record<string, unknown>[] = [];
  const client: SettingsClient = {
    request: (command, payload) => {
      const body = payload as Record<string, unknown>;
      if (command === "memory") {
        if (body["action"] === "provider") return Promise.resolve({ ok: true, result: provider } as never);
        if (body["action"] === "reindex")
          return Promise.resolve({
            ok: true,
            result: {
              workspaceId: "default",
              retrieval: "hybrid",
              model: "cloud/embed",
              embedded: 3,
              failed: 0,
              limited: false,
              backingOff: true,
              indexed: 41,
              missing: 2,
              failedTotal: 1,
            },
          } as never);
        providerWrites.push(body);
        if (body["expectedRevision"] !== answer.revision)
          return Promise.resolve({ ok: false, error: { code: "CONFLICT", message: "The settings changed meanwhile" } } as never);
        const widens = body["action"] === "set-provider" ? body["providerId"] !== "tavi.memoryprovider" : body["on"] === true;
        if (widens && body["confirmed"] !== true)
          return Promise.resolve({
            ok: false,
            error: {
              code: "APPROVAL_REQUIRED",
              message: `Sends things to acme.memory (${String(body["field"] ?? "provider")}).`,
              details: { disclosure: "Изпраща неща на acme.memory." },
            },
          } as never);
        if (body["action"] === "set-provider")
          provider = {
            ...provider,
            selected: String(body["providerId"]),
            serving: String(body["providerId"]),
            egress: { records: false, conversation: false, includePersonal: false },
          };
        else {
          const field = String(body["field"]);
          const on = body["on"] === true;
          const egress =
            field === "personal"
              ? { ...provider.egress, includePersonal: on }
              : field === "records"
                ? { ...provider.egress, records: on, includePersonal: on && provider.egress.includePersonal }
                : { ...provider.egress, conversation: on };
          provider = { ...provider, egress };
        }
        // The provider is one of the settings: it moves their revision.
        answer = answerOf(answer.settings.memory, answer.revision + 1);
        provider = { ...provider, revision: answer.revision };
        return Promise.resolve({ ok: true, result: provider } as never);
      }
      if (command !== "workspace-settings")
        return Promise.resolve({ ok: false, error: { code: "NOT_FOUND", message: "unexpected" } } as never);
      if (body["action"] === "get") return Promise.resolve({ ok: true, result: answer } as never);
      writes.push(body);
      // Someone else changed the settings since the page read them.
      if (options.moveUnder === true && writes.length === 1) answer = answerOf(answer.settings.memory, answer.revision + 1);
      if (body["expectedRevision"] !== answer.revision)
        return Promise.resolve({
          ok: false,
          error: { code: "CONFLICT", message: "The settings changed meanwhile; read them again" },
        } as never);
      // Hybrid recall on a remote embedding connection: the owner's disclosure until it is accepted.
      const asked = JSON.parse(String(body["value"])) as MemorySettings;
      const accepted = body["confirmed"] === true && body["confirmedConnection"] === bound;
      if (options.disclosure !== undefined && asked.retrieval === "hybrid" && answer.settings.memory?.retrieval !== "hybrid" && !accepted) {
        return Promise.resolve({
          ok: false,
          error: { code: "APPROVAL_REQUIRED", message: `${options.disclosure} (${bound})`, details: { connectionId: bound } },
        } as never);
      }
      // Personal memory through the remote connection: its own disclosure, then stored by the owner for the accepted connection.
      if (body["retrievalPersonal"] === true && !accepted && options.personalDisclosure !== undefined) {
        return Promise.resolve({
          ok: false,
          error: { code: "APPROVAL_REQUIRED", message: `${options.personalDisclosure} (${bound})`, details: { connectionId: bound } },
        } as never);
      }
      const { retrievalPersonal: kept, ...written } = asked;
      const personal =
        body["retrievalPersonal"] === true ? written.retrievalConnection : body["retrievalPersonal"] === false ? undefined : kept;
      answer = answerOf(personal === undefined ? written : { ...written, retrievalPersonal: personal }, answer.revision + 1);
      return Promise.resolve({ ok: true, result: answer } as never);
    },
  };
  return {
    client,
    writes,
    answer: () => answer,
    providerWrites,
    provider: () => provider,
    rebind: (connectionId: string) => (bound = connectionId),
  };
}

const show = (client: SettingsClient, props: { readonly admin?: boolean; readonly onOpen?: (view: string) => void } = {}) =>
  mount(
    <InWorkspace client={client} workspaceId="default" admin={props.admin ?? true}>
      <MemoryPage offered connected onOpen={props.onOpen ?? (() => undefined)} onMemory={() => undefined} />
    </InWorkspace>,
  );
const group = (page: HTMLElement, title: string): HTMLElement => {
  const found = [...page.querySelectorAll<HTMLElement>(".setting-group")].find((each) => each.querySelector("h2")?.textContent === title);
  if (found === undefined) throw new Error(`no group named ${title}`);
  return found;
};
const toggle = (page: HTMLElement, name: string): HTMLButtonElement => {
  const found = page.querySelector<HTMLButtonElement>(`[role="switch"][aria-label="${name}"]`);
  if (found === null) throw new Error(`no switch named ${name}`);
  return found;
};
const isOn = (page: HTMLElement, name: string): boolean => toggle(page, name).getAttribute("aria-checked") === "true";
const press = async (element: Element | null | undefined): Promise<void> => {
  await click(element);
  await settle();
};
const row = (element: Element): string => element.closest(".setting-row")?.textContent ?? "";
const choice = (page: HTMLElement, name: string) => page.querySelector(`.select-trigger[aria-label="${name}"]`);
const search = (page: HTMLElement) => choice(page, "Search quality");
const field = (page: HTMLElement, name: string): HTMLInputElement => {
  const label = [...page.querySelectorAll("label")].find((each) => each.textContent === name);
  return page.querySelector<HTMLInputElement>(`#${CSS.escape(label?.htmlFor ?? "")}`)!;
};
const written = (write: Record<string, unknown> | undefined): unknown => JSON.parse(String(write?.["value"]));
const violations = async (page: HTMLElement): Promise<readonly string[]> =>
  (
    await axe.run(page, {
      runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
      rules: { "color-contrast": { enabled: false } },
    })
  ).violations.map((violation) => `${violation.id}: ${violation.nodes.map((node) => node.target.join(" ")).join(", ")}`);

describe("what Tavi remembers", () => {
  it("is on, and learns from chats, until it is changed; a change writes the whole section and says so on its row", async () => {
    const { client, writes, answer } = owner({ limits: { evidence: 4 } });
    const page = await show(client);
    expect([isOn(page, "Use memory"), isOn(page, "Learn from chats")]).toEqual([true, true]);
    await press(toggle(page, "Use memory"));
    expect(writes).toEqual([
      {
        action: "set",
        workspaceId: "default",
        key: "memory",
        value: JSON.stringify({ limits: { evidence: 4 }, enabled: false }),
        expectedRevision: 3,
      },
    ]);
    expect(answer().effective.memory?.enabled).toBe(false);
    expect(row(toggle(page, "Use memory"))).toContain("Saved");
    expect(row(toggle(page, "Use memory"))).toContain("Paused: Tavi recalls and learns nothing");
    await press(toggle(page, "Learn from chats"));
    expect(written(writes[1])).toEqual({ limits: { evidence: 4 }, enabled: false, capture: "off" });
    expect(row(toggle(page, "Learn from chats"))).toContain("only what you write down yourself");
  });

  it("names the model that learns, and opens the page where it is chosen", async () => {
    const opened: string[] = [];
    const page = await show(owner(undefined).client, { onOpen: (view) => opened.push(view) });
    const link = [...page.querySelectorAll("a")].find((each) => each.textContent === "Settings → Models");
    expect(link?.getAttribute("href")).toBe("/settings/models");
    await click(link);
    expect(opened).toEqual(["models"]);
  });

  it("does not save sensitive topics until it is asked to suggest them, hidden", async () => {
    const { client, writes } = owner(undefined);
    const page = await show(client);
    expect(selected(choice(page, "Sensitive topics"))).toBe("skip");
    expect(page.textContent).toContain("not saved from chats, unless you ask");
    await pick(choice(page, "Sensitive topics")!, "suggest");
    await settle();
    expect(written(writes[0])).toEqual({ sensitive: "suggest" });
    expect(page.textContent).toContain("hidden until you look");
  });

  it("keeps a kind without asking once it is on, two pressed at once both", async () => {
    const { client, writes, answer } = owner(undefined);
    const page = await show(client);
    const kinds = ["Preferences", "Facts", "Lessons"];
    expect(kinds.map((kind) => isOn(page, kind))).toEqual([false, false, false]);
    await act(async () => {
      toggle(page, "Facts").click();
      toggle(page, "Preferences").click();
    });
    await settle();
    expect(writes.map(written)).toEqual([{ autoApprove: ["fact"] }, { autoApprove: ["preference", "fact"] }]);
    expect(answer().effective.memory?.autoApprove).toEqual(["preference", "fact"]);
    expect(row(toggle(page, "Facts"))).toContain("You still see each one, with Undo.");
    expect(row(toggle(page, "Lessons"))).not.toContain("Undo");
    // The last one off clears it: each suggestion waits again.
    await press(toggle(page, "Facts"));
    await press(toggle(page, "Preferences"));
    expect(answer().settings.memory).toEqual({});
  });

  it("sends a digest and suggests no tidying unless that is changed", async () => {
    const { client, writes } = owner({ capture: "off" });
    const page = await show(client);
    expect([isOn(page, "Weekly digest"), isOn(page, "Tidy-up suggestions")]).toEqual([true, false]);
    await press(toggle(page, "Weekly digest"));
    await press(toggle(page, "Tidy-up suggestions"));
    expect(writes.map(written)).toEqual([
      { capture: "off", digest: "off" },
      { capture: "off", digest: "off", consolidation: "weekly" },
    ]);
  });

  it("saves a limit beside its field, refuses one out of its bounds before the owner is asked, and never an empty one", async () => {
    const { client, writes } = owner(undefined);
    const page = await show(client);
    const records = field(page, "Records per person");
    expect(records.value).toBe("5000");
    await fill(records, "");
    expect(button(page, "Save")?.disabled).toBe(true);
    await fill(records, "9");
    await press(button(page, "Save"));
    expect(writes).toEqual([]);
    expect(page.querySelector('[role="alert"]')?.textContent).toBe("Type a whole number from 10 to 20,000.");
    expect(records.value).toBe("9");
    await fill(records, "100");
    await press(button(page, "Save"));
    expect(writes.map(written)).toEqual([{ limits: { maxRecords: 100 } }]);
    expect(row(records)).toContain("Saved");
  });

  it("says on the row that the settings moved meanwhile, and starts the next change from them", async () => {
    const { client, writes } = owner(undefined, { moveUnder: true });
    const page = await show(client);
    await press(toggle(page, "Use memory"));
    expect(row(toggle(page, "Use memory"))).toContain("changed meanwhile");
    expect(isOn(page, "Use memory")).toBe(true);
    await press(toggle(page, "Use memory"));
    expect(writes.at(-1)).toMatchObject({ expectedRevision: 4 });
    expect(isOn(page, "Use memory")).toBe(false);
  });

  it("is the way to the memories for a member, with nothing of the workspace's to set", async () => {
    const page = await show(owner(undefined).client, { admin: false });
    expect(page.querySelector('a[href="/center/identity"]')?.textContent).toContain("Open your memories");
    expect(page.querySelector('[role="switch"], .select-trigger, input')).toBeNull();
  });

  it("has a name on every control and nothing axe can find", async () => {
    const page = await show(owner({ enabled: false, autoApprove: ["fact"] }).client);
    const controls = [...page.querySelectorAll<HTMLElement>('[role="switch"], .select-trigger, input')];
    expect(controls).toHaveLength(14);
    for (const control of controls) expect(control.tabIndex, control.outerHTML).toBeGreaterThanOrEqual(0);
    expect(await violations(page)).toEqual([]);
  });
});

describe("finding memories by meaning", () => {
  const disclosure = "Memory text will be sent to compute embeddings.";
  const dialog = (page: HTMLElement) => page.querySelector("dialog");

  it("asks first with what the owner says is sent, and turns on for the connection that was named alone", async () => {
    const { client, writes, answer, rebind } = owner({ capture: "suggest" }, { disclosure });
    const page = await show(client);
    expect(selected(search(page))).toBe("lexical");
    await pick(search(page)!, "hybrid");
    await settle();
    expect(writes.at(-1)).not.toHaveProperty("confirmed");
    expect(dialog(page)?.textContent).toContain(`${disclosure} (cloud)`);
    // Nothing went wrong and nothing changed: it is a question.
    expect(page.querySelector(".setting-error")).toBeNull();
    expect(selected(search(page))).toBe("lexical");
    // Another connection is set before the yes: the yes was for the first, so the owner's words for the other are asked.
    rebind("cloud-b");
    await press(button(dialog(page)!, "Turn on"));
    expect(writes.at(-1)).toMatchObject({ confirmed: true, confirmedConnection: "cloud" });
    expect(answer().settings.memory?.retrieval).toBeUndefined();
    expect(dialog(page)?.textContent).toContain(`${disclosure} (cloud-b)`);
    await press(button(dialog(page)!, "Turn on"));
    expect(writes.at(-1)).toMatchObject({ confirmed: true, confirmedConnection: "cloud-b" });
    expect(answer().settings.memory).toEqual({ capture: "suggest", retrieval: "hybrid" });
    expect(dialog(page)).toBeNull();
    expect(row(search(page)!)).toContain("Saved");
    // Back to words sends nothing, so nothing is asked.
    await pick(search(page)!, "lexical");
    await settle();
    expect(writes.at(-1)).not.toHaveProperty("confirmed");
    expect(answer().settings.memory).toEqual({ capture: "suggest", retrieval: "lexical" });
  });

  it("stays with words when the answer is no, and asks again the next time", async () => {
    const { client, writes } = owner(undefined, { disclosure });
    const page = await show(client);
    await pick(search(page)!, "hybrid");
    await settle();
    await press(button(dialog(page)!, "Cancel"));
    expect(dialog(page)).toBeNull();
    expect(writes).toHaveLength(1);
    expect(selected(search(page))).toBe("lexical");
    await pick(search(page)!, "hybrid");
    await settle();
    expect(writes.at(-1)).not.toHaveProperty("confirmed");
    expect(dialog(page)).not.toBeNull();
  });

  it("sends personal memory only after its own question, and only where a service elsewhere is used", async () => {
    // By words, or by a model on this computer: there is nothing to allow.
    for (const memory of [undefined, { retrieval: "hybrid" } as const]) {
      const page = await show(owner(memory).client);
      expect(page.querySelector('[aria-label="Personal memory too"]')).toBeNull();
      unmountAll();
    }
    const personalDisclosure = "Your personal memory is shared by all your workspaces.";
    const { client, writes, answer } = owner({ retrieval: "hybrid", retrievalConnection: "cloud" }, { personalDisclosure });
    const page = await show(client);
    expect(row(toggle(page, "Personal memory too"))).toContain("Turning this on sends them to cloud too.");
    await press(toggle(page, "Personal memory too"));
    expect(writes.at(-1)).toMatchObject({ retrievalPersonal: true });
    expect(writes.at(-1)).not.toHaveProperty("confirmed");
    expect(answer().settings.memory).not.toHaveProperty("retrievalPersonal");
    expect(dialog(page)?.textContent).toContain(personalDisclosure);
    expect(await violations(page)).toEqual([]);
    await press(button(dialog(page)!, "Turn on"));
    expect(writes.at(-1)).toMatchObject({ confirmed: true, confirmedConnection: "cloud", retrievalPersonal: true });
    expect(answer().settings.memory).toMatchObject({ retrievalPersonal: "cloud" });
    expect(isOn(page, "Personal memory too")).toBe(true);
    await press(toggle(page, "Personal memory too"));
    expect(writes.at(-1)).toMatchObject({ retrievalPersonal: false });
    expect(answer().settings.memory).not.toHaveProperty("retrievalPersonal");
  });

  it("indexes now when asked, and says how far it got", async () => {
    const page = await show(owner({ retrieval: "hybrid", retrievalConnection: "cloud" }).client);
    await press(button(page, "Index now"));
    const said = group(page, "Finding memories").querySelector('.setting-help [role="status"]')?.textContent;
    expect(said).toBe(
      "41 memories indexed for meaning search, 2 waiting, 1 failed. The embedding model failed, so indexing waits an hour before trying it again.",
    );
  });
});

describe("who keeps the memory", () => {
  const confirm = async (page: HTMLElement, sends: string): Promise<void> => {
    expect(page.querySelector("dialog")?.textContent).toContain(`Sends things to acme.memory (${sends}).`);
    await press(button(page.querySelector("dialog")!, "Allow"));
  };

  it("is Tavi itself at first, which is sent nothing and so has nothing to allow", async () => {
    const page = await show(owner(undefined).client);
    expect(selected(choice(page, "Memory provider"))).toBe("tavi.memoryprovider");
    expect(group(page, "Who keeps it").textContent).toContain("Memory stays on this computer");
    expect(group(page, "Who keeps it").querySelector('[role="switch"]')).toBeNull();
  });

  it("is a plugin after a yes, which receives each thing after a yes of its own", async () => {
    const { client, providerWrites, provider } = owner(undefined);
    const page = await show(client);
    await pick(choice(page, "Memory provider")!, "acme.memory");
    await settle();
    expect(provider().selected).toBe("tavi.memoryprovider");
    await confirm(page, "provider");
    expect(provider().selected).toBe("acme.memory");
    expect(page.textContent).toContain("Memory provider: ranks what memory recalls.");
    // Personal memory goes only along with what is kept.
    expect(toggle(page, "Personal memory too").disabled).toBe(true);
    await press(toggle(page, "Send it what is kept"));
    await confirm(page, "records");
    expect(isOn(page, "Send it what is kept")).toBe(true);
    expect(toggle(page, "Personal memory too").disabled).toBe(false);
    await press(toggle(page, "Personal memory too"));
    await confirm(page, "personal");
    expect(provider().egress).toEqual({ records: true, conversation: false, includePersonal: true });
    expect(providerWrites.filter((write) => write["confirmed"] === true).map((write) => write["field"] ?? write["providerId"])).toEqual([
      "acme.memory",
      "records",
      "personal",
    ]);
    // Sending less needs no yes.
    await press(toggle(page, "Send it what is kept"));
    expect(provider().egress).toEqual({ records: false, conversation: false, includePersonal: false });
  });

  const plugin = { selected: "acme.memory", serving: "acme.memory" };

  it("is sent less at once: two switches turned off together, and a setting of memory with them", async () => {
    const { client, provider, writes, providerWrites } = owner(undefined, {
      provider: { ...plugin, egress: { records: true, conversation: true, includePersonal: false } },
    });
    const page = await show(client);
    await act(async () => {
      toggle(page, "Send it what is kept").click();
      toggle(page, "Send it parts of chats").click();
      toggle(page, "Weekly digest").click();
    });
    await settle();
    expect(provider().egress).toEqual({ records: false, conversation: false, includePersonal: false });
    expect(providerWrites.map((write) => write["expectedRevision"])).toEqual([3, 4]);
    expect(writes.map((write) => write["expectedRevision"])).toEqual([5]);
    expect(isOn(page, "Send it parts of chats")).toBe(false);
    expect(page.querySelector('[role="alert"]')).toBeNull();
  });

  it("stays as it is when the answer is no", async () => {
    const { client, provider, providerWrites } = owner(undefined);
    const page = await show(client);
    await pick(choice(page, "Memory provider")!, "acme.memory");
    await settle();
    await press(button(page.querySelector("dialog")!, "Cancel"));
    expect(page.querySelector("dialog")).toBeNull();
    expect(selected(choice(page, "Memory provider"))).toBe("tavi.memoryprovider");
    expect(provider().selected).toBe("tavi.memoryprovider");
    expect(providerWrites.some((write) => write["confirmed"] === true)).toBe(false);
  });

  it("is said not to be running when its plugin is not, with who keeps memory meanwhile and what is still to be removed there", async () => {
    const page = await show(
      owner(undefined, {
        provider: { selected: "gone.memory", fallback: "gone.memory is not running: the built-in serves.", pendingRemovals: 2 },
      }).client,
    );
    const keeps = group(page, "Who keeps it");
    expect(choice(page, "Memory provider")?.textContent).toContain("gone.memory");
    expect(keeps.textContent).toContain("gone.memory is not running: the built-in serves.");
    expect(keeps.textContent).toContain("2");
    // Nothing more can be allowed to one that cannot say what it takes.
    expect(toggle(page, "Send it what is kept").disabled).toBe(true);
    expect(toggle(page, "Send it parts of chats").disabled).toBe(true);
  });

  it("asks in the reader's own language, in the owner's words for it", async () => {
    await setLocale("bg");
    try {
      const page = await show(owner(undefined).client);
      await pick(page.querySelector('.select-trigger[aria-label="Доставчик на памет"]')!, "acme.memory");
      await settle();
      expect(page.querySelector("dialog")?.textContent).toContain("Изпраща неща на acme.memory.");
      expect(page.querySelector("dialog")?.textContent).not.toContain("Sends things");
    } finally {
      await setLocale("en");
    }
  });
});
