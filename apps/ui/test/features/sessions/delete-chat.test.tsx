// @vitest-environment jsdom
import type { MemoryItem, TaskListRow } from "@tavi/contracts";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { CanvasState, CanvasStore } from "../../../src/features/chat/store/types.js";
import { DeleteChat } from "../../../src/features/sessions/DeleteChat.js";
import { SessionDirectory } from "../../../src/features/sessions/SessionDirectory.js";
import { useChatDeletion } from "../../../src/features/sessions/use-chat-deletion.js";
import { ANNOUNCER_ID } from "../../../src/features/shell/a11y.js";
import { delay } from "../../../src/lib/delay.js";
import { button, clickSettled, mountSettled, unmountAll } from "../../support/dom.js";
import { taskRow as row } from "../../support/rows.js";
import { InWorkspace } from "../../support/workspace.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** Deleting a chat for good, from the chat list's button to what the page does once it is gone. */

const learned = (recordId: string, target = "personal"): MemoryItem => ({
  recordId,
  kind: "fact",
  scope: { kind: "personal", principalId: "operator" },
  scopeKey: "k",
  currentRevisionId: `${recordId}-rev`,
  status: "approved",
  sensitivity: "normal",
  revocationGeneration: 0,
  recordedAt: "2026-10-04T00:00:00.000Z",
  updatedAt: "2026-10-04T00:00:00.000Z",
  target,
  title: null,
  body: recordId,
  redacted: false,
  truncated: false,
  sourceCount: 0,
});

/** An owner that has `memories` the chat taught, or cannot say, and answers a delete as `answer`. */
function owner(memories?: readonly MemoryItem[] | "unread", answer: unknown = { ok: true, result: { taskId: "trip", memories: 0 } }) {
  const sent: Record<string, unknown>[] = [];
  const client = {
    request: async (command: string, payload: unknown) => {
      const asked = { command, ...(payload as object) } as Record<string, unknown>;
      sent.push(asked);
      if (asked["action"] === "delete") return answer as never;
      if (command === "memory" && memories !== "unread") return { ok: true, result: { records: memories ?? [], otherPeople: [] } } as never;
      return { ok: false, error: { code: "INVALID_INPUT", message: "not in this test" } } as never;
    },
  };
  return {
    client,
    deletes: () => sent.filter(({ action }) => action === "delete"),
    saved: () => sent.filter(({ command }) => command === "ui"),
  };
}

const dialog = () => document.querySelector('[role="dialog"], dialog') as HTMLElement;
const box = () => dialog().querySelector('input[type="checkbox"]') as HTMLInputElement | null;
const label = (title: string) => `[aria-label="Delete ${title}"]`;

/** The list with its delete, as the shell puts the two together. */
function Listed({
  rows,
  current,
  leave,
  store,
}: {
  rows: readonly TaskListRow[];
  current?: string;
  leave: (id: string) => void;
  store: CanvasStore;
}) {
  const [left, setLeft] = useState(rows);
  const state: CanvasState = {
    connection: "ready",
    runs: [],
    directory: { rows: left, needs: [], needsTruncated: false, loading: false },
  };
  const deletion = useChatDeletion(store, current, (taskId) => {
    setLeft((now) => now.filter((one) => one.taskId !== taskId));
    leave(taskId);
  });
  return (
    <>
      <main id="main" tabIndex={-1} />
      <SessionDirectory
        state={state}
        store={store}
        homeChat
        principal="operator"
        selected={current}
        onSelect={() => undefined}
        onDelete={deletion.ask}
        deleted={deletion.deleted}
      />
      {deletion.asked === undefined ? null : (
        <DeleteChat
          taskId={deletion.asked.taskId}
          title={deletion.asked.title ?? ""}
          shared={deletion.asked.members !== undefined}
          onDeleted={deletion.onDeleted}
          onClose={deletion.close}
        />
      )}
    </>
  );
}

async function listed(client: ReturnType<typeof owner>["client"], rows: readonly TaskListRow[], current?: string) {
  const store = { loadSessions: vi.fn(async () => undefined), openTask: async () => undefined, forget: vi.fn() };
  const leave = vi.fn();
  const page = await mountSettled(
    <InWorkspace client={client} workspaceId="default" timeZone="UTC">
      <Listed rows={rows} {...(current === undefined ? {} : { current })} leave={leave} store={store as unknown as CanvasStore} />
    </InWorkspace>,
  );
  return { page, store, leave };
}

beforeEach(() => {
  localStorage.clear();
  const region = document.createElement("p");
  region.id = ANNOUNCER_ID;
  document.body.prepend(region);
});
afterEach(() => {
  unmountAll();
  document.getElementById(ANNOUNCER_ID)?.remove();
});

describe("deleting a chat", () => {
  it("is offered for every chat of the reader's but Home, and for none somebody else shared", async () => {
    const { page } = await listed(owner().client, [
      row("home", "Home", { chatKind: "home", principalId: "operator" }),
      row("trip", "Trip"),
      row("mine", "Mine", { principalId: "operator", members: ["p-sam"] }),
      row("sams", "Sam's", { principalId: "p-sam", members: ["operator"] }),
    ]);
    expect(["Home", "Trip", "Mine", "Sam's"].map((title) => page.querySelector(label(title)) !== null)).toEqual([false, true, true, false]);
    // One that was archived is offered it as well.
    await clickSettled(page.querySelector('[aria-label="Archive Trip"]'));
    expect(page.querySelector(label("Trip"))).toBeNull();
    await clickSettled(button(page, "Archived") ?? page.querySelector('[aria-label="Archived chats"]'));
    expect(page.querySelector(label("Trip"))).not.toBeNull();
  });

  it("says what goes and what stays, and forgets what the chat taught unless the box is cleared", async () => {
    const { client, deletes } = owner([learned("trains"), learned("note", "chat:trip")]);
    const { page, store, leave } = await listed(client, [row("trip", "Trip")]);
    await clickSettled(page.querySelector(label("Trip")));
    expect(dialog().textContent).toContain("Delete “Trip”?");
    expect(dialog().textContent).toContain("This can't be undone.");
    expect(dialog().textContent).toContain("Published reports, schedules and reminders stay");
    expect(dialog().textContent).not.toContain("shared with");
    expect(deletes()).toEqual([]);
    // Its own notes go whatever is chosen, so they are not counted.
    expect(box()?.labels?.[0]?.textContent).toContain("the 1 memory");
    expect(box()?.checked).toBe(true);
    await clickSettled(box());
    await clickSettled(button(dialog(), "Delete chat"));
    expect(deletes()).toEqual([expect.objectContaining({ command: "tasks", taskId: "trip", workspaceId: "default", keepMemory: true })]);
    expect(dialog()).toBeNull();
    // Not the open one: the page stays where it is.
    expect(leave).not.toHaveBeenCalled();
    expect(store.forget).toHaveBeenCalledWith("trip");
    expect(store.loadSessions).toHaveBeenLastCalledWith(undefined, false, true);
    expect(document.getElementById(ANNOUNCER_ID)?.textContent).toContain("Deleted Trip.");
  });

  it("leaves the open chat, and drops the list's own marks of it", async () => {
    const { client, deletes } = owner();
    const { page, leave } = await listed(client, [row("trip", "Trip", { principalId: "operator", members: ["p-sam"] })], "trip");
    await clickSettled(page.querySelector('[aria-label="Pin Trip"]'));
    const marks = () => Object.values({ ...localStorage }).join("");
    expect(marks()).toContain("trip");
    await clickSettled(page.querySelector(label("Trip")));
    expect(dialog().textContent).toContain("Everyone it is shared with loses it too.");
    expect(box()).toBeNull();
    await clickSettled(button(dialog(), "Delete chat"));
    expect(deletes()[0]).toMatchObject({ keepMemory: false });
    expect(leave).toHaveBeenCalledWith("trip");
    expect(marks()).not.toContain("trip");
    // The button that asked is gone with its row: the keyboard is not left nowhere.
    expect(document.activeElement?.id).toBe("main");
  });

  it("asks about what the chat taught when how much that is could not be read", async () => {
    const { client, deletes } = owner("unread");
    const { page } = await listed(client, [row("trip", "Trip")]);
    await clickSettled(page.querySelector(label("Trip")));
    expect(box()?.labels?.[0]?.textContent).toContain("Also forget what this chat taught");
    expect(box()?.checked).toBe(true);
    await clickSettled(box());
    await clickSettled(button(dialog(), "Delete chat"));
    expect(deletes()[0]).toMatchObject({ keepMemory: true });
  });

  it("says each of two chats of the same name, one of them gone already", async () => {
    const { client } = owner([], { ok: false, error: { code: "NOT_FOUND", message: "Task trip does not exist" } });
    const { page, store } = await listed(client, [row("trip", "Untitled"), row("other", "Untitled")]);
    const said: string[] = [];
    const region = document.getElementById(ANNOUNCER_ID) as HTMLElement;
    const watcher = new MutationObserver(() => {
      if (region.textContent !== "") said.push(region.textContent ?? "");
    });
    watcher.observe(region, { childList: true, characterData: true, subtree: true });
    for (const at of [0, 1]) {
      await clickSettled(page.querySelectorAll(label("Untitled"))[at]);
      await clickSettled(button(dialog(), "Delete chat"));
      expect(dialog()).toBeNull();
      await delay(40);
    }
    watcher.disconnect();
    expect(store.forget.mock.calls).toEqual([["trip"], ["other"]]);
    expect(said).toEqual(["Deleted Untitled.", "Deleted Untitled."]);
  });

  it("names a memory provider that has yet to remove what the chat taught", async () => {
    const { client } = owner([learned("trains")], { ok: true, result: { taskId: "trip", memories: 1, memoryWaitsFor: ["mem0"] } });
    const { page, store } = await listed(client, [row("trip", "Trip")]);
    await clickSettled(page.querySelector(label("Trip")));
    await clickSettled(button(dialog(), "Delete chat"));
    expect(store.forget).toHaveBeenCalledWith("trip");
    expect(dialog().textContent).toContain("Deleted Trip.");
    expect(dialog().textContent).toContain("mem0");
    await clickSettled(button(dialog(), "Close"));
    expect(dialog()).toBeNull();
  });

  it("leaves the owner's pins and archive as they are in a list drawn after a deletion", async () => {
    const saved: unknown[] = [];
    const marks = { pins: ["other"], archived: ["old"], seen: {} };
    const client = {
      request: async (command: string, payload: unknown) => {
        if (command !== "ui-preferences") return { ok: false, error: { code: "INVALID_INPUT", message: "not in this test" } } as never;
        const { action } = payload as { action: string };
        if (action !== "get") saved.push(payload);
        return { ok: true, result: { preferences: marks } } as never;
      },
    };
    const store = { loadSessions: async () => undefined } as unknown as CanvasStore;
    const directory = { rows: [row("other", "Other"), row("new", "New")], needs: [], needsTruncated: false, loading: false };
    const page = await mountSettled(
      <InWorkspace client={client} workspaceId="default" timeZone="UTC">
        <SessionDirectory
          state={{ connection: "ready", runs: [], directory }}
          store={store}
          homeChat
          principal="operator"
          selected={undefined}
          onSelect={() => undefined}
          deleted="trip"
        />
      </InWorkspace>,
    );
    await clickSettled(page.querySelector('[aria-label="Pin New"]'));
    expect(JSON.stringify(saved.at(-1))).toContain('"archived":["old"]');
    expect(JSON.stringify(saved.at(-1))).toContain('"other"');
  });

  it("stays open and says why when the owner refuses, and does nothing when it is cancelled", async () => {
    const refusal = { ok: false, error: { code: "CONFLICT", message: "still finishing", i18n: { key: "error.task.stillStopping" } } };
    const { client, deletes } = owner([], refusal);
    const { page, store, leave } = await listed(client, [row("trip", "Trip")], "trip");
    await clickSettled(page.querySelector(label("Trip")));
    await clickSettled(button(dialog(), "Delete chat"));
    expect(dialog().textContent).toContain("so nothing was deleted. Try again in a moment");
    expect(button(dialog(), "Delete chat")?.disabled).toBe(false);
    await clickSettled(button(dialog(), "Cancel"));
    expect(dialog()).toBeNull();
    expect(deletes()).toHaveLength(1);
    expect([leave.mock.calls.length, store.forget.mock.calls.length]).toEqual([0, 0]);
  });
});
