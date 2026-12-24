import { mkdir, rm } from "node:fs/promises";

import { TaviError, BROWSER_CLOSE_REASON_PROFILE_CLEARED, type BrowserProfileOwner } from "@tavi/contracts";
import { errorMessage } from "@tavi/contracts/util";
import type { LaunchOptions, Page, Browser, BrowserContextOptions, BrowserContext } from "playwright";

import { userAgentFor, signAgentRequest, contextOptionsFor } from "./identity.js";
import { startEgressProxy, egressProxyOption, egressLaunchArgs } from "./egress-proxy.js";
import type { BrowserRuntime, OpenProfile } from "./session-types.js";
import { closeSession } from "./sessions.js";
import { ACTION_TIMEOUT_MS, NAVIGATION_TIMEOUT_MS } from "./timing.js";

export async function unconfined<O extends LaunchOptions, T>(
  ctx: BrowserRuntime,
  start: (launchOptions: O) => Promise<T>,
  launchOptions: O,
): Promise<T> {
  if (launchOptions.chromiumSandbox !== true || process.platform !== "linux") return start(launchOptions);
  if (!ctx.ownSandbox) return start({ ...launchOptions, chromiumSandbox: false });
  try {
    return await start(launchOptions);
  } catch (error) {
    const started = await start({ ...launchOptions, chromiumSandbox: false });
    ctx.ownSandbox = false;
    ctx.options.onWarning?.(
      `the browser runs without Chromium's own sandbox, which this host refused (${error instanceof Error ? (error.message.split("\n")[0] ?? error.message) : String(error)}); it is not confined either`,
    );
    return started;
  }
}

/** The launch options, with the egress proxy (and its credentials) once it runs. */
async function launchOptionsNow(ctx: BrowserRuntime): Promise<LaunchOptions> {
  if (ctx.disposed) throw new TaviError("UNAVAILABLE", "The browser has been shut down");
  const check = ctx.options.egress;
  if (check === undefined) return ctx.baseLaunchOptions;
  ctx.egressProxy ??= startEgressProxy(check, (refusal) => ctx.options.onEgressRefused?.(refusal)).catch((error: unknown) => {
    ctx.egressProxy = undefined;
    throw error;
  });
  const proxy = await ctx.egressProxy;
  return {
    ...ctx.baseLaunchOptions,
    proxy: egressProxyOption(proxy),
    args: [...(ctx.baseLaunchOptions.args ?? []), ...egressLaunchArgs()],
  };
}

/**
 * A launched browser's traffic reaches the egress proxy: a page asks for the
 * proxy's canary, which only the proxy answers. A browser whose traffic goes
 * elsewhere (a managed policy that sets its own proxy) is refused.
 */
async function requireEgress(ctx: BrowserRuntime, open: () => Promise<Page>): Promise<void> {
  const proxy = await ctx.egressProxy;
  if (proxy === undefined) return;
  const canary = proxy.canaryUrl();
  const page = await open();
  try {
    // The canary page's own load is not the check: the probe below is.
    await page.goto(canary, { timeout: 15_000 }).catch(() => undefined);
  } finally {
    // Best effort: cleanup of something that may already be closed or gone; nothing waits on it.
    await page.close().catch(() => undefined);
  }
  if (!proxy.canarySeen(canary))
    throw new TaviError(
      "UNAVAILABLE",
      "The browser's traffic does not go through Tavi's egress proxy (a managed proxy policy may override it), so it is not run",
    );
}

function ensureBrowser(ctx: BrowserRuntime): Promise<Browser> {
  if (ctx.disposed) return Promise.reject(new TaviError("UNAVAILABLE", "The browser has been shut down"));
  if (ctx.browserPromise === undefined) {
    // A launch failure clears the cached promise so the next
    // `createSession()` retries, rather than wedging this adapter
    // permanently on one transient failure.
    ctx.browserPromise = launchOptionsNow(ctx)
      .then(async (chosen) => {
        const browser = await ctx.launch(chosen);
        try {
          await requireEgress(ctx, async () => {
            const context = await browser.newContext();
            const page = await context.newPage();
            // Best effort: cleanup of something that may already be closed or gone; nothing waits on it.
            page.once("close", () => void context.close().catch(() => undefined));
            return page;
          });
        } catch (error) {
          // Best effort: cleanup of something that may already be closed or gone; nothing waits on it.
          await browser.close().catch(() => undefined);
          throw error;
        }
        return browser;
      })
      .catch((error: unknown) => {
        ctx.browserPromise = undefined;
        throw error;
      });
  }
  return ctx.browserPromise;
}

const versionOf = (browser: Browser): string | undefined => (typeof browser.version === "function" ? browser.version() : undefined);

/**
 * The user agent sessions present: a desktop Chrome's for the browser's own
 * version. A headed window already says so; headless Chromium says
 * `HeadlessChrome`, which sites answer differently. With profiles the shared
 * browser is not otherwise needed, so the version is read from one launched
 * for it and closed. Read once; a failed launch is retried by the next session.
 */
function userAgent(ctx: BrowserRuntime, useSharedBrowser = false): Promise<string | undefined> {
  if (ctx.display === "headed") return Promise.resolve(undefined);
  ctx.userAgentPromise ??= (async () => {
    if (ctx.options.profileDirectory === undefined || useSharedBrowser || ctx.browserPromise !== undefined) {
      const version = versionOf(await ensureBrowser(ctx));
      return version === undefined ? undefined : userAgentFor(version);
    }
    const probe = await ctx.launch(await launchOptionsNow(ctx));
    try {
      const version = versionOf(probe);
      return version === undefined ? undefined : userAgentFor(version);
    } finally {
      // Best effort: cleanup of something that may already be closed or gone; nothing waits on it.
      await (probe as { readonly close?: () => Promise<void> }).close?.().catch(() => undefined);
    }
  })().catch((error: unknown) => {
    ctx.userAgentPromise = undefined;
    throw error;
  });
  return ctx.userAgentPromise;
}

/** Which profile is a person's in a workspace: its directory, where profiles are kept. */
export const profileKey = (ctx: BrowserRuntime, workspaceId: string, principalId: string | undefined): string =>
  ctx.options.profileDirectory?.(workspaceId, principalId) ?? `${workspaceId}\u0000${principalId ?? ""}`;

/** The profile kept in `directory`, opened once, for a session being opened on it; a failure is not cached. */
function openProfile(ctx: BrowserRuntime, workspaceId: string, directory: string, contextOptions: BrowserContextOptions): OpenProfile {
  const kept = ctx.profiles.get(directory);
  if (kept !== undefined) {
    kept.opening += 1;
    ctx.profiles.delete(directory);
    ctx.profiles.set(directory, kept);
    return kept;
  }
  const opened: OpenProfile = {
    workspaceId,
    opening: 1,
    context: (async () => {
      await mkdir(directory, { recursive: true });
      const context = await ctx.launchPersistent(directory, { ...(await launchOptionsNow(ctx)), ...contextOptions });
      context.setDefaultTimeout?.(ACTION_TIMEOUT_MS);
      context.setDefaultNavigationTimeout?.(NAVIGATION_TIMEOUT_MS);
      try {
        await requireEgress(ctx, () => context.newPage());
      } catch (error) {
        // Best effort: cleanup of something that may already be closed or gone; nothing waits on it.
        await context.close().catch(() => undefined);
        throw error;
      }
      context.on("close", gone);
      return context;
    })(),
  };
  function gone(): void {
    if (ctx.profiles.get(directory) === opened) ctx.profiles.delete(directory);
  }
  ctx.profiles.set(directory, opened);
  opened.context.catch(gone);
  return opened;
}

/**
 * A route over every request of `context`, when one is needed: the operator's signature on a page's own documents,
 * and, behind the egress proxy, every request passed on as it is. Playwright pauses each request to answer the proxy's
 * credentials, and never resumes one Chromium restarts with the client hints a `Critical-CH` header asks for (every
 * Google page): the page never loads, and nothing on it answers. A request a route of its own continued is resumed
 * on its restart.
 */
async function attachRequestRoute(ctx: BrowserRuntime, context: BrowserContext): Promise<void> {
  const signature = ctx.identity.signature;
  if ((signature === undefined && ctx.options.egress === undefined) || ctx.routedContexts.has(context)) return;
  if (typeof (context as { readonly route?: unknown }).route !== "function") return;
  ctx.routedContexts.add(context);
  await context.route("**/*", async (route, request) => {
    // A page's own document is what a site checks an agent by; its images and scripts go unsigned, unslowed.
    if (signature === undefined || !request.url().startsWith("https://") || request.resourceType() !== "document") {
      await route.continue();
      return;
    }
    try {
      await route.continue({ headers: { ...request.headers(), ...signAgentRequest(request.url(), signature) } });
    } catch {
      await route.continue();
    }
  });
}

/**
 * A new session's context and page: a page of its person's profile, or a
 * fresh context of the shared browser. A profile that will not open (another
 * process holds it) is reported and fallen back from; a browser that is not
 * installed is not, since the fallback would fail the same way. `listed` is
 * called once the session is among the runtime's own: until then its profile
 * is not taken for one nobody uses.
 */
export async function openSessionPage(
  ctx: BrowserRuntime,
  workspaceId: string,
  principalId: string | undefined,
  sessionProfile?: "persistent" | "ephemeral",
): Promise<{ readonly context: BrowserContext; readonly page: Page; readonly shared: boolean; readonly listed: () => void }> {
  const contextOptions = contextOptionsFor(ctx.identity, await userAgent(ctx, sessionProfile === "ephemeral"));
  const directory = sessionProfile === "ephemeral" ? undefined : ctx.options.profileDirectory?.(workspaceId, principalId);
  // A profile being cleared is gone before a session opens on it: never its old context, nor a launch on a directory being deleted.
  while (directory !== undefined && ctx.closing.has(workspaceId)) await ctx.closing.get(workspaceId);
  if (directory !== undefined) {
    if (ctx.disposed) throw new TaviError("UNAVAILABLE", "The browser has been shut down");
    const opening = openProfile(ctx, workspaceId, directory, contextOptions);
    const listed = (): void => {
      opening.opening -= 1;
    };
    let profile: BrowserContext | undefined;
    try {
      profile = await opening.context;
    } catch (error) {
      listed();
      if (error instanceof TaviError && error.code === "CAPABILITY_MISSING") throw error;
      ctx.options.onWarning?.(
        `a browser profile of workspace ${workspaceId} could not be opened, so this session starts without it: ${errorMessage(error)}`,
      );
    }
    if (profile !== undefined) {
      try {
        await attachRequestRoute(ctx, profile);
        // A profile opens with a blank page: the first session takes it rather than leaving it behind.
        const page =
          profile.pages().find((candidate) => !ctx.claimedPages.has(candidate) && candidate.url() === "about:blank") ??
          (await profile.newPage());
        ctx.claimedPages.add(page);
        page.once("close", () => ctx.claimedPages.delete(page));
        return { context: profile, page, shared: true, listed };
      } catch (error) {
        listed();
        throw error;
      }
    }
  }
  const browser = await ensureBrowser(ctx);
  const context = await browser.newContext(contextOptions);
  context.setDefaultTimeout?.(ACTION_TIMEOUT_MS);
  context.setDefaultNavigationTimeout?.(NAVIGATION_TIMEOUT_MS);
  await attachRequestRoute(ctx, context);
  return { context, page: await context.newPage(), shared: false, listed: () => undefined };
}

/** Closes a person's sessions and profile, or everyone's in the workspace, and removes what is kept of it; run `whileClosing`, so no session opens on it meanwhile. */
export async function clearNow(ctx: BrowserRuntime, workspaceId: string, whose: BrowserProfileOwner): Promise<{ readonly closed: number }> {
  const key = profileKey(ctx, workspaceId, whose.principalId);
  const cleared = (one: { readonly workspaceId: string }, itsKey: string): boolean =>
    whose.everyone === true ? one.workspaceId === workspaceId : itsKey === key;
  let closed = 0;
  for (const session of ctx.sessions.values()) {
    if (!cleared(session, session.profileKey) || session.state !== "open") continue;
    // Best effort: clearing the profile goes on; the session is dropped either way.
    await closeSession(ctx, session, BROWSER_CLOSE_REASON_PROFILE_CLEARED).catch(() => undefined);
    closed += 1;
  }
  for (const [itsKey, profile] of [...ctx.profiles]) {
    if (!cleared(profile, itsKey)) continue;
    ctx.profiles.delete(itsKey);
    // Best effort: cleanup of something that may already be closed or gone; nothing waits on it.
    await (await profile.context.catch(() => undefined))?.close().catch(() => undefined);
  }
  const own = ctx.options.profileDirectory?.(workspaceId, whose.principalId);
  const directories =
    (whose.everyone === true ? ctx.options.profileDirectories?.(workspaceId) : undefined) ?? (own === undefined ? [] : [own]);
  for (const directory of directories) await rm(directory, { recursive: true, force: true });
  return { closed };
}
