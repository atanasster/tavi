import type { BrowserPort, InvocationContext } from "@tavi/contracts";
import { ToolRegistry } from "@tavi/runtime";
import { describe, expect, it } from "vitest";

import { createFixtureBrowser } from "../../../../packages/builtin/browser/test/support/fixture.js";
import { browserOnceReady, createOwnerRenderer, type BrowserChromium } from "../../src/features/browser/lazy.js";
import { registerBrowserTools } from "../../src/features/sandbox/tools.js";

/** The first call that opens a page waits for the browser's download: what it asks, and what a call that ended meanwhile leaves. */

const context: InvocationContext = { workspaceId: "default", principalId: "operator", runId: "task", caller: "test" };

function createSession(options: { readonly downloads?: () => boolean; readonly ready?: () => Promise<void> }) {
  const fixture = createFixtureBrowser();
  const closed: string[] = [];
  const browser: BrowserPort = {
    ...fixture,
    close: async (sessionId) => {
      closed.push(sessionId);
      return await fixture.close(sessionId);
    },
  };
  const registry = new ToolRegistry();
  registerBrowserTools(registry, browserOnceReady(browser, options.ready ?? (async () => undefined)), {
    ...(options.downloads === undefined ? {} : { downloads: options.downloads }),
  });
  const tool = registry.get("browser.create_session");
  if (tool?.assess === undefined) throw new Error("browser.create_session is not registered");
  return { closed, tool, assess: tool.assess };
}

describe("a browser that is downloaded at its first use", () => {
  it("is in the question for that use, and in no later one", () => {
    let missing = true;
    const { assess } = createSession({ downloads: () => missing });
    const input = { url: "https://example.com/" };
    expect(assess(input, context).display.detail).toMatch(/The first time, Tavi downloads its browser: about 300 MB\.$/u);
    missing = false;
    expect(assess(input, context).display.detail ?? "").not.toContain("downloads its browser");
  });

  it("opens no page for a call that was stopped while it waited", async () => {
    const stop = new AbortController();
    const { closed, tool } = createSession({ ready: async () => stop.abort() });
    const call = tool.handler({ input: {}, context, signal: stop.signal, operatorApproved: true } as never);
    await expect(call).rejects.toMatchObject({ code: "CANCELLED" });
    expect(closed).toHaveLength(1);
  });

  it("prints no report, and opens no session, without one", async () => {
    const no = () => Promise.reject(new Error("no browser"));
    await expect(createOwnerRenderer({} as BrowserChromium, no).renderPdf({ html: "" } as never)).rejects.toThrow("no browser");
    await expect(browserOnceReady(createFixtureBrowser(), no).createSession({ workspaceId: "w" })).rejects.toThrow("no browser");
  });
});
