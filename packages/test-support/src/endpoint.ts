import { randomBytes } from "node:crypto";
import { join } from "node:path";

/**
 * Where a test's local server listens: the socket file `name` in `directory`, or on Windows a fresh named pipe.
 * Node on Windows cannot listen on a file path (EACCES); a pipe name is random, so no two tests share one.
 */
export function socketEndpoint(directory: string, name: string): string {
  return process.platform === "win32" ? `\\\\.\\pipe\\tavi-test-${randomBytes(16).toString("hex")}` : join(directory, name);
}
