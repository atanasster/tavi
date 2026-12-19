// @vitest-environment jsdom
import { act } from "react";
import { describe, expect, it } from "vitest";

import { useChatModel } from "../../../src/features/chat/use-chat-model.js";
import type { SettingsClient } from "../../../src/lib/ipc.js";
import type { Session } from "../../../src/features/shell/shell.js";
import { flush, mountSettled } from "../../support/dom.js";

/** An owner that answers the default's and a chat's model reads, and records every models action asked of it. */
function owner() {
  const asked: string[] = [];
  const client: SettingsClient = {
    request: async (command, payload) => {
      const action = String((payload as { action?: unknown }).action);
      if (command === "models") asked.push(action);
      if (action === "roles")
        return {
          ok: true,
          result: { workspaceDefault: { target: { connectionId: "box", model: "gpt-oss-20b" } }, resolved: [], roles: [] },
        };
      if (action === "chat")
        return { ok: true, result: { taskId: "t1", target: { connectionId: "box", model: "gpt-oss-20b" }, source: "default" } };
      return { ok: true, result: { result: {}, restartRequired: false } };
    },
  };
  return { client, asked };
}

describe("a model picked in the composer", () => {
  it("is that chat's own, and never moves the workspace default or the roles that follow it (SER8 UI-38)", async () => {
    const { client, asked } = owner();
    let pick: ReturnType<typeof useChatModel>["pickModel"] | undefined;
    const current = { taskId: "t1", runs: [] } as unknown as Session;
    function Harness() {
      pick = useChatModel(client, "default", current, false).pickModel;
      return null;
    }
    await mountSettled(<Harness />, () => flush(4, 2));
    let note: Awaited<ReturnType<NonNullable<typeof pick>>> | undefined;
    await act(async () => {
      note = await pick?.("vision", "qwen3.5-2b");
    });
    expect(asked).toContain("set-chat");
    expect(asked).not.toContain("set-default");
    expect(note).toEqual({
      ok: true,
      value: "Only this chat runs qwen3.5-2b; new chats keep the default, which you set in Settings → Models.",
    });
  });

  /** The pick made where the composer is (`current`, `toHome`), and what the owner was asked for it. */
  async function pickWhere(current: Session | undefined, toHome: boolean) {
    const { client, asked } = owner();
    let hook: ReturnType<typeof useChatModel> | undefined;
    function Harness() {
      hook = useChatModel(client, "default", current, toHome);
      return null;
    }
    await mountSettled(<Harness />, () => flush(4, 2));
    let note: Awaited<ReturnType<ReturnType<typeof useChatModel>["pickModel"]>> | undefined;
    await act(async () => {
      note = await hook?.pickModel("vision", "qwen3.5-2b");
    });
    return { asked, note, held: hook?.newChatModel };
  }

  it("in a new chat, is held for its first message and sets no default", async () => {
    const { asked, note, held } = await pickWhere(undefined, false);
    expect(asked).not.toContain("set-default");
    expect(asked).not.toContain("set-chat");
    expect(held).toEqual({ connectionId: "vision", model: "qwen3.5-2b" });
    expect(note).toMatchObject({ ok: true, value: expect.stringContaining("once its first message is sent; new chats keep the default") });
  });

  it("in Home before its first message, sets the default, as there is no chat to hold it", async () => {
    const { asked } = await pickWhere(undefined, true);
    expect(asked).toContain("set-default");
    expect(asked).not.toContain("set-chat");
  });
});
