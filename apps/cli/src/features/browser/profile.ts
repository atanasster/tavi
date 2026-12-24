import { join } from "node:path";

import { sha256Hex } from "@tavi/node-kit";
import type { BrowserDisplay } from "@tavi/contracts";

/** An id as a folder's name: it may hold any character, so the readable part keeps only safe ones, and the hash of the whole keeps two that clean up alike apart. */
const folderName = (id: string): string => `${id.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 48)}-${sha256Hex(id).slice(0, 12)}`;

/** The folders that hold a workspace's browser profiles: its own person's, and everyone else's. */
export function browserProfileDirectories(dataDirectory: string, workspaceId: string): readonly [own: string, people: string] {
  const own = join(dataDirectory, "browser-profiles", folderName(workspaceId));
  return [own, `${own}-people`];
}

/**
 * Where a browser profile lives under the data directory: a workspace's own
 * person's in `browser-profiles/<workspace>`, and `principalId`'s, anyone else
 * who acts there, in `browser-profiles/<workspace>-people/<person>`.
 */
export function browserProfileDirectory(dataDirectory: string, workspaceId: string, principalId?: string): string {
  const [own, people] = browserProfileDirectories(dataDirectory, workspaceId);
  return principalId === undefined ? own : join(people, folderName(principalId));
}

/** The agent's browser display: headless, unless `TAVI_BROWSER_HEADED=1` asks for an off-screen window. */
export function browserDisplay(env: NodeJS.ProcessEnv = process.env): BrowserDisplay {
  return env["TAVI_BROWSER_HEADED"] === "1" ? "headed" : "headless";
}
