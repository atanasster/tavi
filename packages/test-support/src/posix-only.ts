import { sep } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * The test files with cases that need POSIX, skipped on Windows, each with
 * why. A file asks through `needsPosix(import.meta.url)`, never its own
 * `process.platform` check, and `tests/posix-only.test.ts` holds the list's
 * length: once the first Windows run has named every file that needs POSIX,
 * it only shrinks, as the Windows work brings each case over.
 */
export const POSIX_ONLY: readonly { readonly file: string; readonly reason: string }[] = [
  { file: "apps/cli/test/mcp/mcp-supervisor.test.ts", reason: "per-server networks run under srt, which has no Windows sandbox yet" },
  { file: "apps/cli/test/folders/fs-tools.test.ts", reason: "a FIFO (mkfifo) has no Windows equivalent" },
  { file: "apps/cli/test/run/acceptance.test.ts", reason: "POSIX mode-bit and SIGHUP cases have no Windows equivalent" },
  { file: "packages/runtime/test/temporary-files.test.ts", reason: "the staging directory is named by uid and held private by its mode" },
  { file: "packages/runtime/test/memory-upgrade.test.ts", reason: "an unreadable file is made by its mode" },
  {
    file: "packages/client/test/node.test.ts",
    reason: "a cookie's privacy is refused by its mode, and a symlink planted by an ordinary account",
  },
  { file: "packages/builtin/browser/test/playwright.real.test.ts", reason: "a browser's process tree is ended by its process group" },
  { file: "tests/release.test.ts", reason: "the clean install runs npm, which Windows has only as a .cmd shim" },
  { file: "tests/terminal.test.ts", reason: "a pseudo-terminal is driven through script(1)" },
  {
    file: "apps/cli/test/server/device-endpoint.test.ts",
    reason: "a folder shared with the sidecar's group by its mode, and one a mode makes unreadable, have no Windows equivalent",
  },
  {
    file: "apps/cli/test/server/two-owners.test.ts",
    reason: "a socket file a killed owner leaves, or whose path is too long to bind: a Windows owner's pipes have no file",
  },
  {
    file: "apps/cli/test/features/device/serial-line.test.ts",
    reason: "a serial controller is a POSIX terminal device, made here as a pseudo-terminal; Windows reaches one by socket",
  },
  {
    file: "apps/cli/test/door/door-command.test.ts",
    reason: "a board on a cable is one on a pseudo-terminal; the door reads no port on Windows",
  },
  {
    file: "apps/cli/test/door/speech.test.ts",
    reason: "speech for the home's boards runs on macOS and Linux only",
  },
  {
    file: "apps/cli/test/speech/owner-voice.test.ts",
    reason: "the owner's voice runs the speech engine, on macOS and Linux only",
  },
  {
    file: "apps/cli/test/door/motion-tunnel.test.ts",
    reason: "a motion controller at the door is served on a unix socket; on Windows the door serves none",
  },
  {
    file: "apps/cli/test/onboard/local-model.test.ts",
    reason: "Ollama's installer is a shell's pipe on macOS and Linux, stopped as a process group; on Windows it is one program",
  },
  {
    file: "packages/speech/test/speech.test.ts",
    reason: "speech for the home's boards runs on macOS and Linux only; its stand-in phonemiser is a shell script",
  },
  { file: "apps/cli/test/server/matter.real.test.ts", reason: "the owner's Matter server, which runs on macOS and Linux only" },
  {
    file: "packages/matter/test/matter.real.test.ts",
    reason: "the Matter server that Tavi runs answers on a unix socket, which it opens on macOS and Linux only",
  },
  { file: "tests/profile-serve.test.ts", reason: "the profiler asks its preload by SIGUSR2, a signal Windows does not deliver" },
  {
    file: "apps/cli/test/plugins/plugins-authoring-missing.test.ts",
    reason: "a plugin's code is checked only on macOS and Linux, so off them the bundler is never asked for",
  },
  {
    file: "packages/builtin/sandbox/test/egress-directory.test.ts",
    reason: "the proxy's folder is held private by its mode and its owner's uid",
  },
  {
    file: "tests/docs-session-data-dir.test.ts",
    reason: "a guide walk's stand-ins for launchctl and systemctl are shell scripts, and Windows has neither",
  },
];

/**
 * Whether the test file `module` (its `import.meta.url`) skips its POSIX
 * cases here: on Windows. Throws for a file `POSIX_ONLY` does not list, so
 * every skip is named there with its reason.
 */
export function needsPosix(module: string): boolean {
  // By the end of its path, which is the listed path from the repository's root.
  const file = fileURLToPath(module).split(sep).join("/");
  if (!POSIX_ONLY.some((entry) => file.endsWith(`/${entry.file}`)))
    throw new Error(`${file} is not in POSIX_ONLY: add it there, with its reason`);
  return process.platform === "win32";
}
