import type { BrowserRuntime, OpenProfile } from "./session-types.js";

/** Runs `work` once what closes profiles of the workspace before it has ended; none of its profiles opens meanwhile. */
export async function whileClosing<T>(ctx: BrowserRuntime, workspaceId: string, work: () => Promise<T>): Promise<T> {
  const { promise: closed, resolve: done } = Promise.withResolvers<void>();
  const previous = ctx.closing.get(workspaceId);
  ctx.closing.set(workspaceId, closed);
  try {
    await previous;
    return await work();
  } finally {
    done();
    if (ctx.closing.get(workspaceId) === closed) ctx.closing.delete(workspaceId);
  }
}

/** The workspace's open profiles nobody browses in, but the one used last. */
function idleProfiles(ctx: BrowserRuntime, workspaceId: string): readonly (readonly [string, OpenProfile])[] {
  const inUse = new Set([...ctx.sessions.values()].filter((one) => one.shared && one.state === "open").map((one) => one.profileKey));
  return [...ctx.profiles]
    .filter(([, profile]) => profile.workspaceId === workspaceId)
    .slice(0, -1)
    .filter(([key, profile]) => profile.opening === 0 && !inUse.has(key));
}

/**
 * Closes the profiles of a workspace nobody browses in, but the one used last, which stays warm for the next session.
 * Each is a Chromium of its own: one for everybody who ever browsed would fill a small computer's memory. What sites
 * stored in a closed one is kept in its directory.
 */
export async function closeIdleProfiles(ctx: BrowserRuntime, workspaceId: string): Promise<void> {
  if (ctx.disposed || idleProfiles(ctx, workspaceId).length === 0) return;
  await whileClosing(ctx, workspaceId, async () => {
    for (const [key, profile] of idleProfiles(ctx, workspaceId)) {
      ctx.profiles.delete(key);
      // Best effort: cleanup of something that may already be closed or gone; nothing waits on it.
      await (await profile.context.catch(() => undefined))?.close().catch(() => undefined);
    }
  });
}
