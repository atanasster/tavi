/**
 * Windows-only entry point for `@microsoft/mxc-sdk/v1`.
 *
 * Kept in an `"os": ["win32"]` workspace package so macOS and Linux installs
 * never pull `@microsoft/mxc-sdk` (~124 MB unpacked).
 */

export async function loadWindowsMxcSdk(): Promise<unknown> {
  if (process.platform !== "win32") {
    throw new Error("@tavi/sandbox-windows is only available on Windows");
  }
  return await import("@microsoft/mxc-sdk/v1");
}
