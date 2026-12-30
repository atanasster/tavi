import {
  TaviError,
  keyedError,
  type BrowserCreateSessionInput,
  type BrowserLiveSource,
  type BrowserPort,
  type RenderPort,
} from "@tavi/contracts";

import { BROWSER_ENGINE_PLUGIN_ID } from "../plugins/catalog.js";
import { optionalImport } from "../../shared/optional-import.js";

/**
 * The owner's built-in browser, loaded on first use. The engine (`features/browser/host.ts`, Playwright's wrapper
 * and the live view's producer) and the page renderer are hundreds of kilobytes an owner whose browser is off, or
 * never used, should not load at start: composition holds the stand-ins here, which take only the plugin's light
 * `chromium` module, and each loads the real one by `import()` at its first call. `@tavi/plugin-browser` is the
 * `browser` pack's, and an install may leave it out: every module of it is loaded through `optionalImport`.
 */

/** The browser engine's package, the `browser` pack's. */
export const BROWSER_PACKAGE = "@tavi/plugin-browser";

/** The browser's light module: whether Chromium is there to launch, and what the renderer over it can do. */
export type BrowserChromium = Pick<
  typeof import("@tavi/plugin-browser/chromium"),
  | "chromiumComplete"
  | "chromiumInstalled"
  | "chromiumExecutablePath"
  | "installChromium"
  | "missingLibrariesOf"
  | "missingLibrariesMessage"
  | "playwrightInstalled"
  | "playwrightRenderCapabilities"
  | "CHROMIUM_MISSING_MESSAGE"
  | "PLAYWRIGHT_MISSING_MESSAGE"
>;

/** How far the browser's download is. */
export type ChromiumProgress = import("@tavi/plugin-browser/chromium").ChromiumProgress;

/** The browser's light `chromium` module; undefined when the `browser` pack is not installed. */
export async function loadBrowserChromium(): Promise<BrowserChromium | undefined> {
  return await optionalImport<BrowserChromium>(
    "@tavi/plugin-browser/chromium",
    BROWSER_PACKAGE,
    () => import("@tavi/plugin-browser/chromium"),
  );
}

/** The error that says `tavi.browser` is not installed and how to install it. */
export function browserNotInstalled(): TaviError {
  return keyedError("UNAVAILABLE", "error.plugin.notInstalled", { pluginId: BROWSER_ENGINE_PLUGIN_ID });
}

/**
 * Whether the built-in browser has a Chromium to launch, read again at most every `ttlMs`: while Playwright's
 * Chromium is not installed, the browser's tools are not offered, so the agent goes to `web_search` and `web_fetch`
 * instead of asking approval for a browser that cannot open. Installed later, they are offered within `ttlMs`.
 */
export function ownerBrowserInstalled(ttlMs: number, check: () => Promise<boolean>): () => Promise<boolean> {
  let known: { readonly at: number; readonly installed: Promise<boolean> } | undefined;
  return async () => {
    const now = Date.now();
    if (known === undefined || now - known.at >= ttlMs) known = { at: now, installed: check().catch(() => false) };
    return await known.installed;
  };
}

/** `load`'s answer, kept once it resolves; a load that fails is tried again at the next call. */
function loadOnce<T>(load: () => Promise<T>): () => Promise<T> {
  let loading: Promise<T> | undefined;
  return () =>
    (loading ??= load().catch((error: unknown) => {
      loading = undefined;
      throw error;
    }));
}

/**
 * The renderer reports and routines print their pages with, over the browser's `chromium` module: what it can do is
 * answered without loading it, and Playwright's renderer loads at the first render, once `ready` has a browser there.
 */
export function createOwnerRenderer(chromium: BrowserChromium, ready: () => Promise<void> = async () => undefined): RenderPort {
  const renderer = loadOnce(async () => {
    const loaded = await optionalImport<typeof import("@tavi/plugin-browser/render")>(
      "@tavi/plugin-browser/render",
      BROWSER_PACKAGE,
      () => import("@tavi/plugin-browser/render"),
    );
    if (loaded === undefined) throw browserNotInstalled();
    return loaded.createPlaywrightRenderer();
  });
  return {
    capabilities: () => chromium.playwrightRenderCapabilities(),
    renderPdf: async (input) => {
      await ready();
      return await (await renderer()).renderPdf(input);
    },
  };
}

/**
 * The renderer without the `browser` pack: unavailable, saying how to install it, so a routine's run keeps its
 * in-app report and says why it has no PDF.
 */
export function browserMissingRenderer(): RenderPort {
  return {
    capabilities: () => ({
      available: false,
      provider: "none",
      detail: `a rendered PDF needs the browser: ${browserNotInstalled().message}`,
    }),
    renderPdf: () => Promise.reject(browserNotInstalled()),
  };
}

const missing = (member: string): TaviError => new TaviError("UNAVAILABLE", `the browser engine has no ${member}`);

/** `browser`, whose sessions open once `ready` has a browser for them. */
export function browserOnceReady(browser: BrowserPort, ready: (input: BrowserCreateSessionInput) => Promise<void>): BrowserPort {
  return {
    ...browser,
    createSession: async (input) => {
      await ready(input);
      return await browser.createSession(input);
    },
  };
}

/**
 * A `BrowserPort` that loads the engine `load` makes at the first call that needs it. Until then the engine has no
 * session, so what acts on its sessions answers as the engine would with none, without loading it: a task's end, a
 * recorded session's close, a pending action, a handoff target and a shutdown. Once shut down it never loads; an
 * engine whose load was under way is disposed as it arrives.
 */
export function lazyBrowser(load: () => Promise<BrowserPort>): BrowserPort {
  let engine: BrowserPort | undefined;
  let disposed = false;
  const started = loadOnce(async () => (engine = await load()));
  let loading: Promise<BrowserPort> | undefined;
  // Shut down, the engine never loads: a late call is refused as the disposed engine would refuse it.
  const browser = (): Promise<BrowserPort> =>
    disposed ? Promise.reject(new TaviError("UNAVAILABLE", "the browser is shut down")) : (loading = started());
  /** The engine when it was loaded or is loading; `undefined` when it never was, or its load failed: no session either way. */
  const loadedEngine = async (): Promise<BrowserPort | undefined> => engine ?? (await loading?.catch(() => undefined));
  return {
    createSession: async (input) => await (await browser()).createSession(input),
    navigate: async (sessionId, url, options) => await (await browser()).navigate(sessionId, url, options),
    observe: async (sessionId, options) => await (await browser()).observe(sessionId, options),
    read: async (sessionId, offset) => await (await browser()).read(sessionId, offset),
    act: async (action) => await (await browser()).act(action),
    async content(sessionId, options) {
      const loaded = await browser();
      if (loaded.content === undefined) throw missing("content");
      return await loaded.content(sessionId, options);
    },
    async structured(sessionId) {
      const loaded = await browser();
      if (loaded.structured === undefined) throw missing("structured");
      return await loaded.structured(sessionId);
    },
    async currentUrl(sessionId) {
      const loaded = await browser();
      if (loaded.currentUrl === undefined) throw missing("currentUrl");
      return await loaded.currentUrl(sessionId);
    },
    capture: async (sessionId, options) => await (await browser()).capture(sessionId, options),
    async pointer(sessionId, action, options) {
      const loaded = await browser();
      if (loaded.pointer === undefined) throw missing("pointer");
      return await loaded.pointer(sessionId, action, options);
    },
    cancel: async (sessionId) => await (await browser()).cancel(sessionId),
    close: async (sessionId) => await (await browser()).close(sessionId),
    async taskEnded(taskId) {
      await (await loadedEngine())?.taskEnded?.(taskId);
    },
    closeRecorded: async (recordedSessionId, reason) => (await (await loadedEngine())?.closeRecorded?.(recordedSessionId, reason)) ?? false,
    handoffTarget: (sessionId, options) => engine?.handoffTarget?.(sessionId, options),
    async pendingAction(input) {
      await (await loadedEngine())?.pendingAction?.(input);
    },
    // The profile is on disk whether or not the engine ran: clearing it loads the engine.
    async clearProfile(workspaceId, whose) {
      const loaded = await browser();
      if (loaded.clearProfile === undefined) throw missing("clearProfile");
      return await loaded.clearProfile(workspaceId, whose);
    },
    async dispose() {
      disposed = true;
      await (await loadedEngine())?.dispose?.();
    },
  };
}

/**
 * The live view's producer, attached when the engine loads (the engine is its only producer): until then it is
 * one with no session, so a watch ends at once, and a listener is kept for the producer it is handed on attach.
 */
export function lazyLiveSource(): {
  readonly live: BrowserLiveSource;
  /** The producer attached, if one was. */
  attached(): BrowserLiveSource | undefined;
  /** Attaches the producer, once: a second would leave the listeners handed to the first. */
  attach(producer: BrowserLiveSource): BrowserLiveSource;
} {
  let producer: BrowserLiveSource | undefined;
  const waiting = new Set<(attached: BrowserLiveSource) => void>();
  const subscribe = (start: (attached: BrowserLiveSource) => () => void): (() => void) => {
    if (producer !== undefined) return start(producer);
    let stop: (() => void) | undefined;
    const begin = (attached: BrowserLiveSource): void => {
      stop = start(attached);
    };
    waiting.add(begin);
    return () => {
      waiting.delete(begin);
      stop?.();
    };
  };
  const live: BrowserLiveSource = {
    sessions: (scope) => producer?.sessions(scope) ?? [],
    watch(sessionId, options, sink) {
      if (producer !== undefined) return producer.watch(sessionId, options, sink);
      sink({ kind: "ended", sessionId, reason: "closed" });
      return { demand: () => undefined, close: () => undefined };
    },
    onSession: (listener) => subscribe((attached) => attached.onSession(listener)),
    onControl: (listener) => subscribe((attached) => attached.onControl?.(listener) ?? (() => undefined)),
    opened: (session) => producer?.opened(session),
    retarget: (sessionId, target) => producer?.retarget(sessionId, target),
    navigated: (sessionId, page) => producer?.navigated(sessionId, page),
    action: (sessionId, event) => producer?.action(sessionId, event),
    thumbnail: (sessionId, jpeg) => producer?.thumbnail(sessionId, jpeg),
    inactive: (sessionId) => producer?.inactive(sessionId),
    activated: (sessionId) => producer?.activated(sessionId),
    closed: (sessionId, reason) => producer?.closed(sessionId, reason),
    agentCall: (sessionId) => producer?.agentCall(sessionId) ?? (() => undefined),
    personOf: (sessionId) => producer?.personOf?.(sessionId),
    controlState: (sessionId) => producer?.controlState(sessionId),
    personTakes: (sessionId) => producer?.personTakes?.(sessionId) ?? 0,
    requestHandoff: (sessionId, deadlineAt) => producer?.requestHandoff(sessionId, deadlineAt),
    endControl: (sessionId, outcome) => producer?.endControl(sessionId, outcome),
  };
  return {
    live,
    attached: () => producer,
    attach(attached) {
      if (producer !== undefined) throw new TaviError("CONFLICT", "the live view's producer is already attached");
      producer = attached;
      for (const begin of waiting) begin(attached);
      waiting.clear();
      return attached;
    },
  };
}
