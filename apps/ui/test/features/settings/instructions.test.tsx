// @vitest-environment jsdom
import type { SystemPromptAnswer, SystemPromptPreview } from "@tavi/contracts";
import { act } from "react";
import { describe, expect, it } from "vitest";

import { InstructionsSettings } from "../../../src/features/settings/InstructionsSettings.js";
import type { SettingsClient } from "../../../src/lib/ipc.js";
import { InWorkspace } from "../../support/workspace.js";
import { clickSettled as click, mountSettled as mount, settle } from "../../support/dom.js";
import { close, offeredWords, open, pick, selected } from "../../pick.js";

/**
 * Settings → Instructions, all of the page: the prompt's layers with the replaced shipped default struck through, and
 * the workspace prompt and an agent's persona, each saved against the version it was read at. The prompt editor's own
 * outcomes are `system-prompt-settings.test.tsx`'s.
 */

/** Types into a textarea as React sees it, or chooses in a select. */
async function type(element: Element | null | undefined, value: string): Promise<void> {
  if (element instanceof HTMLElement && element.classList.contains("select-trigger")) {
    await pick(element, value);
    return;
  }
  if (!(element instanceof HTMLTextAreaElement)) throw new Error("nothing to type into");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

const buttons = (container: ParentNode, text: string): HTMLButtonElement[] =>
  [...container.querySelectorAll("button")].filter((candidate) => candidate.textContent?.trim() === text);
const button = (container: ParentNode, text: string): HTMLButtonElement | undefined => buttons(container, text)[0];

const labelled = (container: ParentNode, text: string): HTMLElement | null => {
  const label = [...container.querySelectorAll("label")].find((candidate) => candidate.textContent?.trim() === text);
  return label === undefined ? null : container.querySelector<HTMLElement>(`#${CSS.escape(label.htmlFor)}`);
};

const SHIPPED = "Fixture shipped base.";

function promptAnswer(custom: { readonly text: string; readonly revision: number } | null): SystemPromptAnswer {
  return {
    workspaceId: "default",
    revision: custom === null ? 0 : custom.revision,
    custom:
      custom === null
        ? null
        : {
            text: custom.text,
            revision: custom.revision,
            updatedAt: "2026-09-26T10:00:00.000Z",
            lastOperation: "set",
            previousRevision: custom.revision - 1,
            actor: "operator:ui",
            hash: "a".repeat(64),
          },
    shipped: { text: SHIPPED, templateVersion: "tavi-default-v2" },
    effective:
      custom === null
        ? { text: SHIPPED, source: "builtin", revision: null, templateVersion: "tavi-default-v2" }
        : { text: custom.text, source: "workspace", revision: custom.revision, templateVersion: null },
    appliesTo: "next-message",
    explicitAdapterShadowing: false,
  };
}

function preview(agentId?: string): SystemPromptPreview {
  return {
    workspaceId: "default",
    ...(agentId === undefined ? {} : { agentId }),
    layers: [
      {
        kind: "base",
        source: "shipped",
        label: "Shipped default (tavi-default-v2)",
        length: 4812,
        generated: false,
        active: false,
        templateVersion: "tavi-default-v2",
        detail: "Replaced by the workspace prompt",
      },
      {
        kind: "base",
        source: "workspace",
        label: "Workspace prompt (revision 7)",
        length: 2340,
        generated: false,
        active: true,
        revision: 7,
      },
      ...(agentId === undefined
        ? []
        : [{ kind: "persona" as const, label: "Persona: Khan", length: 612, generated: false, active: true, agentId, name: "Khan" }]),
      { kind: "facts", label: "Runtime facts", generated: true, active: true, detail: "Step 1 of 40. Local time 14:02.", sample: true },
      { kind: "context", label: "Memory and skills context", generated: true, active: true, detail: "Chosen per call." },
    ],
    shippedLength: 4812,
    overridden: true,
    baseText: "Mine.",
  };
}

type Answer = { ok: true; result: unknown } | { ok: false; error: { code: string; message: string } };
const ok = (result: unknown): Answer => ({ ok: true, result });
const refused = (code: string, message: string): Answer => ({ ok: false, error: { code, message } });

/** An owner of a system prompt and some agents; it records what it was asked. */
function owner(state: {
  readonly agents?: readonly { agentId: string; name: string; pinnedBy?: { routineId: string; name: string }[] }[];
  readonly prompt?: { text: string; revision: number } | null;
  /** Answers one request by its command and action, before the defaults. */
  readonly answer?: (command: string, payload: Record<string, unknown>) => Answer | undefined;
}) {
  const sent: { command: string; payload: Record<string, unknown> }[] = [];
  const agents = (state.agents ?? []).map((agent) => ({
    ...agent,
    workspaceId: "default",
    enabled: true,
    createdAt: "2026-09-01T00:00:00.000Z",
    updatedAt: "2026-09-01T00:00:00.000Z",
    systemPromptLength: 12,
  }));
  const answered = (command: string, payload: Record<string, unknown>): Answer => {
    switch (`${command} ${String(payload["action"])}`) {
      case "agents list":
        return ok({ agents, truncated: false });
      case "agents show": {
        const agent = agents.find((candidate) => candidate.agentId === payload["agentId"]);
        return agent === undefined ? refused("NOT_FOUND", "no agent") : ok({ ...agent, systemPrompt: `You are ${agent.name}.` });
      }
      case "system-prompt get":
        return ok(promptAnswer(state.prompt ?? null));
      case "system-prompt preview":
        return ok(preview(payload["agentId"] as string | undefined));
      default:
        return refused("NOT_FOUND", `unscripted ${command}`);
    }
  };
  const client = {
    request: (command: string, payload: Record<string, unknown>) => {
      sent.push({ command, payload });
      return Promise.resolve(state.answer?.(command, payload) ?? answered(command, payload));
    },
  } as unknown as SettingsClient;
  return { client, sent };
}
const sentOf = (sent: { command: string; payload: Record<string, unknown> }[], command: string, action: string) =>
  sent.filter((item) => item.command === command && item.payload["action"] === action).map((item) => item.payload);

const page = (client: SettingsClient) => (
  <InWorkspace client={client} workspaceId="default">
    <InstructionsSettings />
  </InWorkspace>
);

describe("Settings → Instructions", () => {
  it("lists the layers with their lengths, the replaced shipped default struck through, and generated layers per response", async () => {
    const { client } = owner({});
    const view = await mount(page(client));
    const layers = [...view.querySelectorAll(".prompt-layer")];
    expect(layers.map((layer) => layer.querySelector(".prompt-layer-label")?.textContent)).toEqual([
      "Shipped default (tavi-default-v2)",
      "Workspace prompt (revision 7)",
      "Runtime facts",
      "Memory and skills context",
    ]);
    expect(layers[0]?.classList.contains("off")).toBe(true);
    expect(layers[0]?.textContent).toContain("(not sent)");
    expect(layers[0]?.textContent).toContain("Replaced by the workspace prompt");
    expect(layers[0]?.querySelector(".prompt-layer-len")?.textContent).toBe("4,812 characters");
    expect(layers[1]?.classList.contains("off")).toBe(false);
    expect(layers[2]?.textContent).toContain("Written per response");
    expect(layers[2]?.querySelector(".prompt-layer-len")?.textContent).toBe("per response");
    expect(layers[2]?.querySelector("details summary")?.textContent).toBe("Sample facts");
    expect(layers[2]?.querySelector("details pre")?.textContent).toBe("Step 1 of 40. Local time 14:02.");
    expect(view.textContent).toContain("Changes apply from the next message.");
    // No agents: no Persona tab.
    expect([...view.querySelectorAll('[role="tab"]')].map((tab) => tab.textContent)).toEqual(["Your prompt", "Shipped default"]);
  });

  it("saves the workspace prompt with the revision it read, keeps the draft on a conflict, and refreshes the preview after a save", async () => {
    let conflict = true;
    const { client, sent } = owner({
      prompt: { text: "Mine.", revision: 7 },
      answer: (command, payload) => {
        if (command !== "system-prompt" || payload["action"] !== "set") return undefined;
        if (conflict) return refused("CONFLICT", "The system prompt changed since it was read.");
        return ok(promptAnswer({ text: String(payload["text"]), revision: 8 }));
      },
    });
    const view = await mount(page(client));
    const area = view.querySelector<HTMLTextAreaElement>("#system-prompt-text");
    expect(area?.value).toBe("Mine.");
    expect(view.textContent).toContain("5 of 20,000 characters");
    await type(area, "Mine, edited.");
    await click(button(view, "Save"));
    expect(sentOf(sent, "system-prompt", "set").at(-1)).toEqual({
      action: "set",
      workspaceId: "default",
      text: "Mine, edited.",
      expectedRevision: 7,
    });
    expect(view.textContent).toContain("changed since it was read");
    expect(view.querySelector<HTMLTextAreaElement>("#system-prompt-text")?.value).toBe("Mine, edited.");
    expect(button(view, "Reload saved")).toBeDefined();
    expect(button(view, "Copy draft")).toBeDefined();
    expect(button(view, "Save")?.disabled).toBe(true);

    // Reload saved brings the saved text back; a save then goes through and the preview is read again.
    await click(button(view, "Reload saved"));
    expect(view.querySelector<HTMLTextAreaElement>("#system-prompt-text")?.value).toBe("Mine.");
    conflict = false;
    const previews = sentOf(sent, "system-prompt", "preview").length;
    await type(view.querySelector("#system-prompt-text"), "Mine, again.");
    await click(button(view, "Save"));
    expect(view.textContent).toContain("Saved. Changes apply from the next message in this workspace.");
    expect(sentOf(sent, "system-prompt", "preview").length).toBe(previews + 1);
  });

  it("stages the shipped default with Restore default, and Save sends a reset", async () => {
    const { client, sent } = owner({
      prompt: { text: "Mine.", revision: 7 },
      answer: (command, payload) => (command === "system-prompt" && payload["action"] === "reset" ? ok(promptAnswer(null)) : undefined),
    });
    const view = await mount(page(client));
    await click(button(view, "Restore default"));
    expect(view.querySelector<HTMLTextAreaElement>("#system-prompt-text")?.readOnly).toBe(true);
    await click(button(view, "Save (use the shipped default)"));
    expect(sentOf(sent, "system-prompt", "reset").at(-1)).toEqual({ action: "reset", workspaceId: "default", expectedRevision: 7 });
  });

  it("shows the shipped default read-only", async () => {
    const { client } = owner({});
    const view = await mount(page(client));
    await click(buttons(view, "Shipped default").find((candidate) => candidate.getAttribute("role") === "tab"));
    expect(view.querySelector('pre[aria-label="Shipped default system prompt"]')?.textContent).toBe(SHIPPED);
    expect(view.textContent).toContain("Read-only");
    expect(view.querySelector("#system-prompt-text")).toBeNull();
  });

  it("saves a persona with the version it read, and offers Reload saved and Copy draft on a conflict", async () => {
    let conflict = false;
    const { client, sent } = owner({
      agents: [{ agentId: "khan", name: "Khan" }],
      answer: (command, payload) => {
        if (command !== "agents" || payload["action"] !== "update") return undefined;
        if (conflict) return refused("CONFLICT", "The agent changed since it was read.");
        return ok({
          agentId: "khan",
          workspaceId: "default",
          name: "Khan",
          systemPrompt: String(payload["prompt"]),
          enabled: true,
          createdAt: "2026-09-01T00:00:00.000Z",
          updatedAt: "2026-09-29T12:00:00.000Z",
        });
      },
    });
    const view = await mount(page(client));
    // The preview is read for a plain task until an agent is picked for it.
    expect(sentOf(sent, "system-prompt", "preview").at(-1)).toEqual({ action: "preview", workspaceId: "default" });
    expect(view.textContent).not.toContain("Persona: Khan");
    const previewFor = labelled(view, "Layers for");
    await open(previewFor);
    expect(offeredWords()).toEqual(["None (plain tasks)", "Khan"]);
    await close();
    await type(previewFor, "khan");
    await settle();
    expect(sentOf(sent, "system-prompt", "preview").at(-1)).toEqual({ action: "preview", workspaceId: "default", agentId: "khan" });
    expect(view.textContent).toContain("Persona: Khan");
    await click(buttons(view, "Persona").find((candidate) => candidate.getAttribute("role") === "tab"));
    const area = view.querySelector<HTMLTextAreaElement>('textarea[aria-label="Persona of Khan"]');
    expect(area?.value).toBe("You are Khan.");
    await type(area, "You are Khan, the chief of staff.");
    await click(button(view, "Save persona"));
    expect(sentOf(sent, "agents", "update").at(-1)).toEqual({
      action: "update",
      workspaceId: "default",
      agentId: "khan",
      prompt: "You are Khan, the chief of staff.",
      expectedUpdatedAt: "2026-09-01T00:00:00.000Z",
    });
    expect(view.textContent).toContain("Saved. Chats with Khan use this persona from the next message.");

    // The next save asserts the version the acknowledgement carried, and a conflict keeps the draft.
    conflict = true;
    await type(view.querySelector('textarea[aria-label="Persona of Khan"]'), "Draft two.");
    await click(button(view, "Save persona"));
    expect(sentOf(sent, "agents", "update").at(-1)?.["expectedUpdatedAt"]).toBe("2026-09-29T12:00:00.000Z");
    expect(view.textContent).toContain("The agent changed since it was read.");
    expect(view.querySelector<HTMLTextAreaElement>('textarea[aria-label="Persona of Khan"]')?.value).toBe("Draft two.");
    expect(button(view, "Copy draft")).toBeDefined();
    const shows = sentOf(sent, "agents", "show").length;
    await click(button(view, "Reload saved"));
    expect(sentOf(sent, "agents", "show").length).toBe(shows + 1);
    expect(view.querySelector<HTMLTextAreaElement>('textarea[aria-label="Persona of Khan"]')?.value).toBe("You are Khan.");
  });

  it("keeps a persona draft across a tab switch, and guards a reload while it is unsaved", async () => {
    const { client } = owner({ agents: [{ agentId: "khan", name: "Khan" }] });
    const view = await mount(page(client));
    const tab = (label: string) => buttons(view, label).find((candidate) => candidate.getAttribute("role") === "tab");
    await click(tab("Persona"));
    await type(view.querySelector('textarea[aria-label="Persona of Khan"]'), "Unsaved persona.");
    const fire = (): boolean => {
      const event = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(fire()).toBe(true);
    await click(tab("Your prompt"));
    await click(tab("Persona"));
    expect(view.querySelector<HTMLTextAreaElement>('textarea[aria-label="Persona of Khan"]')?.value).toBe("Unsaved persona.");
    await click(button(view, "Discard changes"));
    expect(fire()).toBe(false);
  });

  it("asks before another agent replaces an unsaved persona, and drops the first agent's notices on the switch", async () => {
    const { client, sent } = owner({
      agents: [
        { agentId: "khan", name: "Khan" },
        { agentId: "ada", name: "Ada" },
      ],
      answer: (command, payload) =>
        command === "agents" && payload["action"] === "update" ? refused("CONFLICT", "The agent changed since it was read.") : undefined,
    });
    const view = await mount(page(client));
    await click(buttons(view, "Persona").find((candidate) => candidate.getAttribute("role") === "tab"));
    await type(view.querySelector('textarea[aria-label="Persona of Khan"]'), "Draft for Khan.");
    await click(button(view, "Save persona"));
    expect(view.textContent).toContain("The agent changed since it was read.");

    await type(labelled(view, "Agent"), "ada");
    expect(view.textContent).toContain("Your changes to Khan are not saved. Discard them and open Ada?");
    expect(document.activeElement?.textContent).toBe("Keep editing");
    await click(button(view, "Keep editing"));
    expect(selected(labelled(view, "Agent"))).toBe("khan");
    expect(view.querySelector<HTMLTextAreaElement>('textarea[aria-label="Persona of Khan"]')?.value).toBe("Draft for Khan.");

    await type(labelled(view, "Agent"), "ada");
    await click(button(view, "Discard"));
    expect(sentOf(sent, "agents", "show").at(-1)).toEqual({ action: "show", workspaceId: "default", agentId: "ada" });
    expect(view.querySelector<HTMLTextAreaElement>('textarea[aria-label="Persona of Ada"]')?.value).toBe("You are Ada.");
    expect(view.textContent).not.toContain("The agent changed since it was read.");
    expect(button(view, "Copy draft")).toBeUndefined();
  });
  it("says a routine runs its own pinned instructions, links to the routine, and says so when the persona is saved", async () => {
    const opened: string[] = [];
    const { client } = owner({
      agents: [
        {
          agentId: "khan",
          name: "Khan",
          pinnedBy: [
            { routineId: "r-news", name: "Morning news" },
            { routineId: "r-digest", name: "Evening digest" },
          ],
        },
      ],
      answer: (command, payload) =>
        command === "agents" && payload["action"] === "update"
          ? ok({
              agentId: "khan",
              workspaceId: "default",
              name: "Khan",
              systemPrompt: String(payload["prompt"]),
              enabled: true,
              createdAt: "2026-09-01T00:00:00.000Z",
              updatedAt: "2026-09-29T12:00:00.000Z",
            })
          : undefined,
    });
    const view = await mount(
      <InWorkspace client={client} workspaceId="default">
        <InstructionsSettings onOpenRoutine={(routineId) => void opened.push(routineId)} />
      </InWorkspace>,
    );
    await click(buttons(view, "Persona").find((candidate) => candidate.getAttribute("role") === "tab"));
    const notices = [...view.querySelectorAll(".instructions-form .notice")].map((notice) => notice.textContent);
    expect(notices).toEqual([
      "Routine Morning news runs its own pinned instructions; edit them on the routine’s page.",
      "Routine Evening digest runs its own pinned instructions; edit them on the routine’s page.",
    ]);
    const link = view.querySelector<HTMLAnchorElement>(".instructions-form .notice a");
    expect(link?.getAttribute("href")).toBe("/center/schedule/routines/r-news");
    await click(link);
    expect(opened).toEqual(["r-news"]);

    await type(view.querySelector('textarea[aria-label="Persona of Khan"]'), "You are Khan, briefer.");
    await click(button(view, "Save persona"));
    expect(view.textContent).toContain(
      "Saved. Chats with Khan use this persona from the next message; routines Morning news and Evening digest keep their own pinned instructions.",
    );
  });

  it("shows no pinned notice for an agent no routine pins", async () => {
    const { client } = owner({ agents: [{ agentId: "khan", name: "Khan" }] });
    const view = await mount(page(client));
    await click(buttons(view, "Persona").find((candidate) => candidate.getAttribute("role") === "tab"));
    expect(view.querySelector(".instructions-form .notice")).toBeNull();
  });
});
