import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";

import { afterAll, describe, expect, it } from "vitest";

import { removeTemporaryDirectories, temporaryDirectory } from "@tavi/test-support";

import { tarballFacts } from "../scripts/pack-manifest.mjs";
import { run } from "./support/process.js";

/**
 * `tarballFacts` (`scripts/pack-manifest.mjs`), the tar reader behind each package's sizes in a release's
 * `packs.json`: long names however the tar spells them, empty files, and data padded to the 512-byte block.
 */

afterAll(() => {
  removeTemporaryDirectories();
});

const MANIFEST = `${JSON.stringify({ name: "@tavi/fixture", version: "1.2.3" })}\n`;

/** One 512-byte tar header: `name` (at most 100 bytes), `size`, and `type`. */
function header(name: string, size: number, type: string): Buffer {
  const block = Buffer.alloc(512);
  block.write(name, 0, 100, "utf8");
  block.write("0000644\0", 100, "ascii");
  block.write(`${size.toString(8).padStart(11, "0")}\0`, 124, "ascii");
  block.write(type, 156, "ascii");
  block.write("ustar\u000000", 257, "ascii");
  return block;
}

/** An entry: its header and its data padded to the block. */
function entry(name: string, data: Buffer, type = "0"): Buffer {
  return Buffer.concat([header(name, data.length, type), data, Buffer.alloc((512 - (data.length % 512)) % 512)]);
}

/** A pax extended header's record: `<length> <key>=<value>\n`, its length counting itself. */
function paxRecord(key: string, value: string): string {
  const body = ` ${key}=${value}\n`;
  let length = body.length + 1;
  while (`${length}${body}`.length !== length) length += 1;
  return `${length}${body}`;
}

describe("tarballFacts", () => {
  it("reads what the system tar packs: a long path, an empty file and a file one byte past a block", () => {
    const work = temporaryDirectory("tavi-tarball-facts-");
    // Over 100 characters in all, split across folders (a ustar prefix, or the tar's own long-name entry).
    const deep = join("package", "dist", "a".repeat(40), "b".repeat(40), "c".repeat(30), "module.mjs");
    // One name over 100 characters: no prefix can hold it, so the tar writes a GNU or pax long name.
    const long = join("package", "dist", `${"d".repeat(120)}.mjs`);
    const files: Record<string, Buffer> = {
      "package/package.json": Buffer.from(MANIFEST),
      [deep]: Buffer.from("export const deep = 1;\n"),
      [long]: Buffer.from("x".repeat(700)),
      "package/dist/empty.mjs": Buffer.alloc(0),
      "package/dist/block.bin": Buffer.alloc(513, 7),
    };
    for (const [path, data] of Object.entries(files)) {
      mkdirSync(join(work, path, ".."), { recursive: true });
      writeFileSync(join(work, path), data);
    }
    const tarball = join(work, "fixture.tgz");
    // macOS's tar would add `._` files for extended attributes, which are no package's.
    run("tar", ["-czf", tarball, "-C", work, "package"], { encoding: "utf8", cwd: work, env: { ...process.env, COPYFILE_DISABLE: "1" } });
    const facts = tarballFacts(tarball);
    expect(facts).toEqual({
      name: "@tavi/fixture",
      version: "1.2.3",
      bytes: statSync(tarball).size,
      unpackedBytes: Object.values(files).reduce((sum, data) => sum + data.length, 0),
      sha256: createHash("sha256").update(readFileSync(tarball)).digest("hex"),
    });
  });

  it("takes a long name from a GNU L entry and from a pax path record, and counts only regular files", () => {
    const work = temporaryDirectory("tavi-tarball-facts-");
    const longName = `package/${"e".repeat(150)}.json`;
    const pax = Buffer.from(paxRecord("path", "package/package.json"));
    const tar = Buffer.concat([
      // GNU: the next entry's name is this entry's data.
      entry("././@LongLink", Buffer.from(`${longName}\0`), "L"),
      entry(longName.slice(0, 100), Buffer.alloc(513, 1)),
      // pax: the next entry's name is this header's `path`, not the truncated one in its own header.
      entry("PaxHeader/package.json", pax, "x"),
      entry("package/truncated", Buffer.from(MANIFEST)),
      entry("package/empty", Buffer.alloc(0)),
      entry("package/folder/", Buffer.alloc(0), "5"),
      Buffer.alloc(1024),
    ]);
    const tarball = join(work, "fixture.tgz");
    writeFileSync(tarball, gzipSync(tar));
    const facts = tarballFacts(tarball);
    expect(facts.name).toBe("@tavi/fixture");
    expect(facts.version).toBe("1.2.3");
    expect(facts.unpackedBytes).toBe(513 + Buffer.byteLength(MANIFEST));
  });

  it("refuses a tarball with no package/package.json", () => {
    const work = temporaryDirectory("tavi-tarball-facts-");
    const tarball = join(work, "fixture.tgz");
    writeFileSync(tarball, gzipSync(Buffer.concat([entry("package/index.mjs", Buffer.from("1")), Buffer.alloc(1024)])));
    expect(() => tarballFacts(tarball)).toThrow("has no package/package.json");
  });
});
