// @vitest-environment jsdom
import type { ChatsAnswer, ChatsPayload, TaskListRow } from "@tavi/contracts";
import { describe, expect, it } from "vitest";

import { Reach } from "../../../src/features/chat-panel/Reach.js";
import { reachableFrom } from "../../../src/features/chat/ChatPermits.js";
import { chatReachOf } from "../../../src/features/chat/shared-chat.js";
import type { SettingsClient } from "../../../src/lib/ipc.js";
import { button, clickSettled, fill, mountSettled } from "../../support/dom.js";
import { InWorkspace } from "../../support/workspace.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const HOME = { taskId: "t-home", handle: "home" };
const TRIP = { taskId: "t-trip", handle: "trip", title: "Rome in May", of: "Sam" };

/** An owner that keeps what it is told, as the real one answers it. */
function owner(before: ChatsAnswer): SettingsClient & { readonly sent: ChatsPayload[] } {
  let now = before;
  const sent: ChatsPayload[] = [];
  return {
    sent,
    request: async (_command: string, payload: unknown) => {
      const asked = payload as ChatsPayload;
      if (asked.action !== "list") sent.push(asked);
      if (asked.action === "name") {
        if (asked.handle === "trip") return { ok: false, error: { code: "CONFLICT", message: "Another of your chats is called trip" } };
        const others = now.chats.filter(({ taskId }) => taskId !== asked.chat);
        now = { ...now, chats: [...others, ...(asked.handle === null ? [] : [{ taskId: asked.chat, handle: asked.handle }])] };
      }
      if (asked.action === "permit") {
        const [from, to] = [asked.from, asked.to].map((id) => ({
          kind: id.startsWith("d-") ? ("device" as const) : ("chat" as const),
          id,
        }));
        now = { ...now, permits: [{ from: from!, fromName: asked.from, to: to!, toName: asked.to, can: [...asked.can], inForce: true }] };
      }
      return { ok: true, result: now };
    },
  } as SettingsClient & { readonly sent: ChatsPayload[] };
}

const shown = async (client: SettingsClient, reach = { name: true, writes: true }) =>
  await mountSettled(
    <InWorkspace workspaceId="default">
      <Reach client={client} taskId="t1" reach={reach} />
    </InWorkspace>,
  );
const box = (page: HTMLElement, chat: string, what: string): HTMLInputElement =>
  [...page.querySelectorAll<HTMLInputElement>("table input")].find((one) => {
    const [who = "", does] = one.getAttribute("aria-label")?.split(": ") ?? [];
    return who.startsWith(chat) && does === what;
  }) as HTMLInputElement;

describe("how a chat reaches the reader's others", () => {
  it("is given a short name, or none, and says why one was refused", async () => {
    const client = owner({ chats: [HOME, TRIP], devices: [], permits: [] });
    const page = await shown(client);
    const field = page.querySelector("input[type=text]") as HTMLInputElement;
    await fill(field, "My Garden");
    expect(field.value).toBe("my-garden");
    await clickSettled(button(page, "Save the name"));
    expect(client.sent).toEqual([{ action: "name", workspaceId: "default", chat: "t1", handle: "my-garden" }]);
    expect(page.textContent).toContain("Your other chats call it my-garden now.");
    // A word that is no name is not sent, and is said in the reader's words.
    await fill(field, "градина");
    await clickSettled(button(page, "Save the name"));
    expect(client.sent).toHaveLength(1);
    expect(page.textContent).toContain("Use small letters a–z");
    expect(field.getAttribute("aria-invalid")).toBe("true");
    await fill(field, "trip");
    expect(field.getAttribute("aria-invalid")).toBeNull();
    await clickSettled(button(page, "Save the name"));
    expect(page.textContent).toContain("Another of your chats is called trip");
    expect(field.value).toBe("trip");
    await clickSettled(button(page, "Take the name back"));
    expect(client.sent.at(-1)).toMatchObject({ handle: null });
    expect(field.value).toBe("");
  });

  it("lets it write to each of the others, one way, and a message that begins a turn is one it may leave", async () => {
    const client = owner({ chats: [HOME, TRIP], devices: [], permits: [] });
    const page = await shown(client);
    expect(page.textContent).toContain("trip (Sam)");
    await clickSettled(box(page, "trip", "Begins its turn at once"));
    expect(client.sent.at(-1)).toEqual({ action: "permit", workspaceId: "default", from: "t1", to: "t-trip", can: ["send", "wake"] });
    expect(box(page, "trip", "Leaves it a message").checked).toBe(true);
    await clickSettled(box(page, "trip", "Leaves it a message"));
    expect(client.sent.at(-1)).toMatchObject({ can: [] });
    expect(box(page, "home", "Asks it, and is answered").checked).toBe(false);
  });

  it("lets it tell and ask a device, which has no next turn to wait for", async () => {
    const devices = [{ id: "d-kitchen", handle: "kitchen", name: "Kitchen speaker" }];
    const client = owner({ chats: [HOME], devices, permits: [] });
    const page = await shown(client);
    expect(page.textContent).toContain("kitchen (a device) · Kitchen speaker");
    expect(page.textContent).toContain("A device says or shows its answers where it stands.");
    expect(box(page, "kitchen", "Begins its turn at once")).toBeUndefined();
    await clickSettled(box(page, "kitchen", "Tells it something"));
    expect(client.sent).toEqual([{ action: "permit", workspaceId: "default", from: "t1", to: "d-kitchen", can: ["send"] }]);
    expect(box(page, "kitchen", "Tells it something").checked).toBe(true);
  });

  it("offers a device that is everybody's others like it alone, and one person's what is theirs", () => {
    const [kitchen, hall, bedside] = [
      { id: "kitchen", handle: "kitchen", name: "Kitchen", household: true as const },
      { id: "hall", handle: "hall", name: "Hall", household: true as const },
      { id: "bedside", handle: "bedside", name: "Bedside" },
    ];
    const all = { chats: [HOME], devices: [kitchen, hall, bedside] };
    const from = (id: string) => reachableFrom(all, { kind: "device", id });
    expect(from("kitchen")).toEqual({ chats: [], devices: [hall] });
    expect(from("bedside")).toEqual({ chats: [HOME], devices: [] });
    expect(reachableFrom(all, { kind: "chat", id: HOME.taskId })).toEqual({ chats: [], devices: all.devices });
  });

  it("names no Home, and lets a chat others are in write to none", async () => {
    const home = await shown(owner({ chats: [HOME], devices: [], permits: [] }), { name: false, writes: true });
    expect(home.textContent).toContain("Your other chats call this one home.");
    expect(home.querySelector("input[type=text]")).toBeNull();
    const shared = await shown(owner({ chats: [HOME, TRIP], devices: [], permits: [] }), { name: true, writes: false });
    expect(shared.querySelector("table")).toBeNull();
    expect(shared.textContent).toContain("Others are in this chat too");
  });

  it("is for a chat the reader opened, and their Home", () => {
    const row = (over: Partial<TaskListRow>) => ({ principalId: "me", origin: "web", status: "completed", ...over }) as TaskListRow;
    expect(chatReachOf(row({}), "me")).toEqual({ name: true, writes: true });
    expect(chatReachOf(row({ members: ["sam"] }), "me")).toEqual({ name: true, writes: false });
    expect(chatReachOf(row({ chatKind: "home" }), "me")).toEqual({ name: false, writes: true });
    for (const none of [{ memoryMode: "private" }, { principalId: "sam", members: ["me"] }, { chatKind: "worker" }, { origin: "schedule" }])
      expect(chatReachOf(row(none as Partial<TaskListRow>), "me"), JSON.stringify(none)).toBeUndefined();
    expect(chatReachOf(undefined, "me")).toBeUndefined();
  });
});
