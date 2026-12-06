import { chmodSync, lstatSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { needsPosix, temporaryDirectories } from "@tavi/test-support";
import { afterEach, describe, expect, it } from "vitest";

import { darwinEgressBase, egressDepthLimit, egressFits, privateFolderProblem, privateFolderRemedy } from "../src/egress-directory.js";

const directories = temporaryDirectories();
afterEach(() => directories.cleanup());

describe("a network run's proxy folder", () => {
  it("leaves room for the longest socket srt puts in it: the mux's on macOS (104 bytes), a bridge's on Linux (108)", () => {
    expect(egressDepthLimit("darwin")).toBe(80);
    expect(egressDepthLimit("linux")).toBe(72);
    // The longest names, appended to a folder at the limit, fill the socket path and no more.
    const darwin = `/${"d".repeat(79)}`;
    expect(Buffer.byteLength(join(darwin, "srt-mux-99999-zzzz.sock"))).toBe(104);
    const linux = `/${"d".repeat(71)}`;
    expect(Buffer.byteLength(join(linux, `claude-socks-${"f".repeat(16)}.sock`))).toBe(107);
  });

  it("fits at the limit and not a byte past it, counted in bytes", () => {
    for (const platform of ["darwin", "linux"] as const) {
      const limit = egressDepthLimit(platform);
      expect(egressFits(`/${"d".repeat(limit - 1)}`, platform)).toBe(true);
      expect(egressFits(`/${"d".repeat(limit)}`, platform)).toBe(false);
    }
    // Two bytes a letter: a name that looks short enough is not.
    expect(egressFits(`/${"é".repeat(40)}`, "darwin")).toBe(false);
  });

  it("is by default on macOS in the user's own folder in /private/tmp, spelled as the kernel opens it, deep enough room to spare", () => {
    expect(darwinEgressBase(501)).toBe("/private/tmp/tavi-srt-501");
    // The deepest uid and a run number of six digits still fit.
    expect(egressFits(join(darwinEgressBase(4_294_967_294), "srt", "sandbox-run-999999-abcdef"), "darwin")).toBe(true);
  });
});

describe.skipIf(needsPosix(import.meta.url))("the default folder in a folder every user writes", () => {
  const uid = process.getuid?.() ?? -1;

  it("is made 0700 when missing, whatever the umask", () => {
    const path = join(directories.create("tavi-egress-base-"), "tavi-1");
    const umask = process.umask(0o277);
    try {
      expect(privateFolderProblem(path, uid)).toBeUndefined();
    } finally {
      process.umask(umask);
    }
    expect(lstatSync(path).mode & 0o777).toBe(0o700);
    // And taken as it is the next time.
    expect(privateFolderProblem(path, uid)).toBeUndefined();
  });

  it("is set to 0700, not refused, when another run made it under a umask that clears the owner's bits", () => {
    const path = join(directories.create("tavi-egress-base-"), "tavi-1");
    mkdirSync(path);
    chmodSync(path, 0o500);
    expect(privateFolderProblem(path, uid)).toBeUndefined();
    expect(lstatSync(path).mode & 0o777).toBe(0o700);
  });

  it("is refused when it is a link, not a folder, open to others, or another user's", () => {
    const root = directories.create("tavi-egress-base-");
    const target = join(root, "target");
    mkdirSync(target, { mode: 0o700 });
    const link = join(root, "link");
    symlinkSync(target, link);
    expect(privateFolderProblem(link, uid)).toBe("is a link");
    const file = join(root, "file");
    writeFileSync(file, "");
    expect(privateFolderProblem(file, uid)).toBe("is not a folder");
    const open = join(root, "open");
    mkdirSync(open);
    chmodSync(open, 0o755);
    expect(privateFolderProblem(open, uid)).toBe("has mode 755, not 700");
    expect(privateFolderProblem(target, uid + 1)).toBe("belongs to another user");
    expect(privateFolderRemedy("belongs to another user", target)).toContain(`sudo rm -r ${target}`);
    expect(privateFolderRemedy("is a link", link)).toMatch(/^remove it/);
    expect(privateFolderProblem(join(root, "missing", "deeper"), uid)).toMatch(/^cannot be made/);
  });
});
