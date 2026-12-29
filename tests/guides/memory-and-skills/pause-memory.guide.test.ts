import { expect } from "vitest";

import { newChat, slash } from "../support/memory.js";
import { chats, openSetup, send } from "../support/steps.js";
import { walkGuide } from "../support/walk.js";

interface Config {
  readonly effective: { readonly enabled: boolean; readonly capture: string };
}

const config = (walk: { taviJson<T>(...args: string[]): T }) => walk.taviJson<Config>("memory", "config").effective;

walkGuide("memory-and-skills/pause-memory", {
  configured: true,
  model: true,
  steps: {
    "see-what-memory-is-doing": async (walk) => {
      const page = await walk.open("/");
      await newChat(page);
      await send(page, "Say hello in five words.");
      const answer = await slash(page, "/memory");
      await expect(answer.textContent()).resolves.toMatch(/Memory on/);
      await walk.shot(undefined, { mask: [page.locator(".run .markdown")] });
    },
    "turn-memory-off-in-one-chat": async (walk) => {
      const page = await walk.page();
      // The switch is at the top of the panel's Setup tab, under Memory.
      const memory = await openSetup(page, "Memory");
      await memory.getByRole("button", { name: /^Memory on: turn it off/ }).click();
      const off = memory.getByRole("button", { name: /^Memory off: turn it on/ });
      await off.waitFor();
      expect(chats(walk.tavi)[0]?.memoryMode).toBe("off");
      await walk.shot(undefined, { mask: [page.locator(".run .markdown")] });
    },
    "stop-tavi-suggesting-memories": async (walk) => {
      const page = await walk.open("/settings/memory");
      const rows = page.getByRole("region", { name: "Remembering", exact: true });
      await rows.getByRole("switch", { name: "Learn from chats" }).click();
      await rows.getByText("Tavi remembers only what you write down yourself.").waitFor();
      await expect.poll(() => config(walk).capture).toBe("off");
      await walk.shot();
    },
    "pause-memory-everywhere": async (walk) => {
      const page = await walk.page();
      const rows = page.getByRole("region", { name: "Remembering", exact: true });
      await rows.getByRole("switch", { name: "Use memory" }).click();
      await rows.getByText(/^Paused: Tavi recalls and learns nothing/).waitFor();
      await expect.poll(() => config(walk).enabled).toBe(false);
      await walk.shot();
    },
    "turn-it-back-on-from-the-terminal": async (walk) => {
      walk.tavi("memory", "config", "enabled", "on");
      await walk.terminal({ title: "tavi memory config", args: ["memory", "config"] });
      expect(config(walk)).toEqual(expect.objectContaining({ enabled: true, capture: "off" }));
      walk.tavi("memory", "config", "capture", "suggest");
      expect(config(walk).capture).toBe("suggest");
    },
  },
});
