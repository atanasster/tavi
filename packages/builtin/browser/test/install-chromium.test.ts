import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { temporaryDirectories } from "@tavi/test-support";
import { afterAll, describe, expect, it } from "vitest";

import {
  chromiumComplete,
  chromiumInstalled,
  chromiumProgressIn,
  installChromium,
  installFailure,
  type ChromiumProgress,
} from "../src/chromium.js";

const directories = temporaryDirectories({ prefix: "tavi-chromium-" });
const folder = directories.create();
afterAll(() => directories.cleanup());

/** A stand-in for Playwright's `cli.js`. */
function cli(name: string, source: string): string {
  const path = join(folder, `${name}.cjs`);
  writeFileSync(path, source);
  return path;
}

describe("downloading Playwright's Chromium", () => {
  it("reads how far it is from Playwright's own line", () => {
    expect(chromiumProgressIn("|■■■■■■■■                      |  40% of 170.4 MiB")).toEqual({ percent: 40, megabytes: 179 });
    expect(chromiumProgressIn("Downloading Chrome for Testing 143.0 (playwright chromium v1200)")).toBeUndefined();
  });

  it("asks Playwright for Chromium and says how far it is", async () => {
    const seen: ChromiumProgress[] = [];
    await installChromium(
      (progress) => seen.push(progress),
      cli("good", 'if (process.argv.slice(2).join(" ") !== "install chromium") process.exit(9); console.log("|■■  |  20% of 100 MiB");'),
    );
    expect(seen).toEqual([{ percent: 20, megabytes: 105 }]);
  });

  it("takes no download that was cut off for a browser", async () => {
    const executable = join(folder, "browsers", "chromium-1260", "chrome-linux", "chrome");
    mkdirSync(join(executable, ".."), { recursive: true });
    writeFileSync(executable, "");
    const complete = async () => await chromiumComplete(async () => executable);
    expect(await chromiumInstalled(async () => ({ executablePath: () => executable }))).toBe(true);
    expect(await complete()).toBe(false);
    writeFileSync(join(folder, "browsers", "chromium-1260", "INSTALLATION_COMPLETE"), "");
    // Its headless shell, which prints the reports, is still to come.
    expect(await complete()).toBe(false);
    mkdirSync(join(folder, "browsers", "chromium_headless_shell-1260"));
    writeFileSync(join(folder, "browsers", "chromium_headless_shell-1260", "INSTALLATION_COMPLETE"), "");
    expect(await complete()).toBe(true);
    expect(await chromiumComplete(() => Promise.reject(new Error("no Playwright")))).toBe(false);
  });

  it("finds the network's own error in what Playwright prints", () => {
    const printed = `Downloading Chrome for Testing from https://cdn.example/chrome.zip
Error: getaddrinfo ENOTFOUND cdn.example
    at GetAddrInfoReqWrap.onlookupall [as oncomplete] (node:dns:122:26) {
  errno: -3008,
  code: 'ENOTFOUND'
}
Failed to install browsers
Error: Failed to download Chrome for Testing, caused by
Error: Download failure, code=1
    at ChildProcess.<anonymous> (/app/node_modules/playwright-core/lib/browserFetcher.js:47:16)
    at ChildProcess._handle.onexit (node:internal/child_process:324:12)
`;
    expect(installFailure(printed)).toBe("getaddrinfo ENOTFOUND cdn.example");
    expect(installFailure("Error: Download failure, code=1\n    at x (y:1:2)\n")).toBe("Download failure, code=1");
    expect(installFailure("it broke\n    at x (y:1:2)\n")).toBe("it broke");
    expect(installFailure("")).toBeUndefined();
  });

  it("rejects with the installer's error", async () => {
    await expect(
      installChromium(
        undefined,
        cli("bad", 'console.log("|■ | 10% of 100 MiB"); console.error("Error: no network"); process.exitCode = 1;'),
      ),
    ).rejects.toThrow("no network");
  });
});
