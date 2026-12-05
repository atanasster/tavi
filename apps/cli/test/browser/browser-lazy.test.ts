import type { BrowserLiveMessage, BrowserPort, LiveTarget } from "@tavi/contracts";
import * as chromium from "@tavi/plugin-browser/chromium";
import { createBrowserLiveSource } from "@tavi/plugin-browser/live";
import { describe, expect, it, vi } from "vitest";

import { createFixtureBrowser } from "../../../../packages/builtin/browser/test/support/fixture.js";
import { browserMissingRenderer, createOwnerRenderer, lazyBrowser, lazyLiveSource } from "../../src/features/browser/lazy.js";

/** Playwright's renderer, counted: a stand-in whose first import may fail. */
const renderModule = vi.hoisted(() => ({ imports: 0, failNext: false }));
vi.mock("@tavi/plugin-browser/render", () => {
  renderModule.imports += 1;
  return {
    createPlaywrightRenderer: () => {
      if (renderModule.failNext) {
        renderModule.failNext = false;
        throw new Error("no renderer yet");
      }
      return { capabilities: () => ({ provider: "playwright" }), renderPdf: async () => ({ pdf: new Uint8Array([1]) }) };
    },
  };
});

/** The owner's browser stand-ins: nothing loads until it is used, and once loaded each forwards to the real one. */

const target: LiveTarget = {
  screencast: async () => ({ stop: async () => undefined }),
  sensitivity: async () => undefined,
  onNavigated: () => () => undefined,
};

/** A lazy browser over the fixture, counting its loads. */
function counted(engine: BrowserPort = createFixtureBrowser()) {
  let loads = 0;
  const browser = lazyBrowser(async () => {
    loads += 1;
    return engine;
  });
  return { browser, loads: () => loads };
}

describe("the lazy browser engine", () => {
  it("loads once, at the first call that needs a session, and forwards to the engine after", async () => {
    const { browser, loads } = counted();
    expect(loads()).toBe(0);
    const [first, second] = await Promise.all([
      browser.createSession({ workspaceId: "w", taskId: "t1" }),
      browser.createSession({ workspaceId: "w", taskId: "t2" }),
    ]);
    expect(loads()).toBe(1);
    expect(first.sessionId).not.toBe(second.sessionId);
    await browser.close(first.sessionId);
    await expect(browser.close("missing")).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(loads()).toBe(1);
  });

  it("answers as an engine with no session while it never loaded: a task's end, a recorded close, a handoff, a shutdown", async () => {
    const { browser, loads } = counted();
    await browser.taskEnded?.("t1");
    expect(await browser.closeRecorded?.("s1", "closed")).toBe(false);
    expect(browser.handoffTarget?.("s1")).toBeUndefined();
    await browser.pendingAction?.({ sessionId: "s1", ref: "e1", epoch: 0, kind: "click", callId: "c1" });
    await browser.dispose?.();
    expect(loads()).toBe(0);
  });

  it("never loads once shut down: a late call is refused", async () => {
    const { browser, loads } = counted();
    await browser.dispose?.();
    await expect(browser.createSession({ workspaceId: "w" })).rejects.toMatchObject({ code: "UNAVAILABLE" });
    await expect(browser.clearProfile?.("w")).rejects.toMatchObject({ code: "UNAVAILABLE" });
    expect(loads()).toBe(0);
  });

  it("disposes, once, an engine whose load was under way at the shutdown", async () => {
    let disposed = 0;
    let release: (engine: BrowserPort) => void = () => undefined;
    const engine = createFixtureBrowser();
    const browser = lazyBrowser(
      () =>
        new Promise<BrowserPort>((resolve) => {
          release = resolve;
        }),
    );
    const session = browser.createSession({ workspaceId: "w" });
    const shutdown = browser.dispose?.();
    release({
      ...engine,
      dispose: async () => {
        disposed += 1;
        await engine.dispose?.();
      },
    });
    await shutdown;
    await session.catch(() => undefined);
    expect(disposed).toBe(1);
  });

  it("tries a failed load again at the next use", async () => {
    let attempts = 0;
    const browser = lazyBrowser(async () => {
      attempts += 1;
      if (attempts === 1) throw new Error("not yet");
      return createFixtureBrowser();
    });
    await expect(browser.createSession({ workspaceId: "w" })).rejects.toThrow("not yet");
    await browser.taskEnded?.("t1");
    await expect(browser.createSession({ workspaceId: "w" })).resolves.toMatchObject({ state: "open" });
    expect(attempts).toBe(2);
  });
});

describe("the lazy live view", () => {
  it("has no session before its producer is attached: a watch ends at once", () => {
    const { live } = lazyLiveSource();
    expect(live.sessions({ workspaceId: "w", taskIds: ["t1"] })).toEqual([]);
    const messages: BrowserLiveMessage[] = [];
    live.watch("s1", { maxWidth: 640, quality: 60 }, (message) => {
      messages.push(message);
      return true;
    });
    expect(messages).toEqual([{ kind: "ended", sessionId: "s1", reason: "closed" }]);
    expect(live.controlState("s1")).toBeUndefined();
  });

  it("hands a listener kept before the attach to the producer, unless it unsubscribed first", () => {
    const { live, attach } = lazyLiveSource();
    const heard: string[] = [];
    const dropped: string[] = [];
    live.onSession((_workspaceId, info) => heard.push(info.sessionId));
    const stop = live.onSession((_workspaceId, info) => dropped.push(info.sessionId));
    stop();
    attach(createBrowserLiveSource());
    live.opened({ sessionId: "s1", workspaceId: "w", taskId: "t1", target, blockedHosts: async () => [] });
    expect(heard).toEqual(["s1"]);
    expect(dropped).toEqual([]);
    expect(live.sessions({ workspaceId: "w", taskIds: ["t1"] }).map((info) => info.sessionId)).toEqual(["s1"]);
  });

  it("hands a control listener kept before the attach to the producer too", () => {
    const { live, attach } = lazyLiveSource();
    const heard: string[] = [];
    live.onControl?.((event) => heard.push(event.sessionId));
    attach(createBrowserLiveSource());
    live.opened({ sessionId: "s1", workspaceId: "w", taskId: "t1", target, blockedHosts: async () => [] });
    live.requestHandoff("s1", new Date(Date.now() + 60_000).toISOString());
    expect(heard).toContain("s1");
  });

  it("attaches one producer only", () => {
    const { attach, attached } = lazyLiveSource();
    const producer = attach(createBrowserLiveSource());
    expect(attached()).toBe(producer);
    expect(() => attach(createBrowserLiveSource())).toThrow(/already attached/);
  });
});

describe("the lazy renderer", () => {
  it("says what it can do without loading Playwright's renderer", () => {
    expect(createOwnerRenderer(chromium).capabilities().provider).toBe("playwright");
  });

  it("without the browser pack, is unavailable and says how to install it", async () => {
    const renderer = browserMissingRenderer();
    expect(renderer.capabilities()).toMatchObject({
      available: false,
      detail: expect.stringContaining("tavi plugins install tavi.browser"),
    });
    await expect(renderer.renderPdf({ html: "<p>hi</p>" })).rejects.toThrow("tavi.browser is not installed");
  });

  it("loads Playwright's renderer once, at the first render, and tries a failed one again", async () => {
    const renderer = createOwnerRenderer(chromium);
    renderModule.failNext = true;
    const input = { html: "<p>hi</p>" } as Parameters<typeof renderer.renderPdf>[0];
    await expect(renderer.renderPdf(input)).rejects.toThrow("no renderer yet");
    await expect(renderer.renderPdf(input)).resolves.toMatchObject({ pdf: expect.any(Uint8Array) });
    await renderer.renderPdf(input);
    expect(renderModule.imports).toBe(1);
  });
});
