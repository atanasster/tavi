import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";

import { afterAll, describe, expect, it } from "vitest";

import { removeTemporaryDirectories, temporaryDirectory } from "@tavi/test-support";

import { packCost, readLedgers, sameSchemaTokens, tarballFacts, tarEntries } from "../scripts/pack-manifest.mjs";
import { withoutSourceMaps } from "../scripts/pack-release.mjs";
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

describe("withoutSourceMaps", () => {
  it("drops every source map with the long name that names it, and keeps every other entry whole", () => {
    const work = temporaryDirectory("tavi-tarball-maps-");
    const longMap = `package/dist/${"m".repeat(120)}.mjs.map`;
    const longKept = `package/dist/${"k".repeat(120)}.mjs`;
    const paxKept = `package/dist/${"p".repeat(120)}.mjs`;
    const tar = Buffer.concat([
      entry("package/package.json", Buffer.from(MANIFEST)),
      entry("package/dist/index.mjs.map", Buffer.from("{}")),
      // A GNU long name that is a map: both go.
      entry("././@LongLink", Buffer.from(`${longMap}\0`), "L"),
      entry(longMap.slice(0, 100), Buffer.from("{}")),
      // A GNU long name and a pax path that are not: each stays with its entry.
      entry("././@LongLink", Buffer.from(`${longKept}\0`), "L"),
      entry(longKept.slice(0, 100), Buffer.from("export {};\n")),
      entry("PaxHeader/kept", Buffer.from(paxRecord("path", paxKept)), "x"),
      entry("package/dist/truncated.mjs", Buffer.from("export {};\n")),
      // A pax path that is a map, under a header whose own name is not.
      entry("PaxHeader/map", Buffer.from(paxRecord("path", "package/dist/chunk.mjs.map")), "x"),
      entry("package/dist/chunk", Buffer.from("{}")),
      Buffer.alloc(1024),
    ]);
    const tarball = join(work, "fixture.tgz");
    writeFileSync(tarball, gzipSync(tar));
    withoutSourceMaps(tarball);
    const names = (file: string) => [...tarEntries(gunzipSync(readFileSync(file)))].map(({ name }) => name);
    expect(names(tarball)).toEqual(["package/package.json", longKept, paxKept]);
    expect(tarballFacts(tarball).name).toBe("@tavi/fixture");
  });

  it("leaves a tarball with no source map as it was", () => {
    const work = temporaryDirectory("tavi-tarball-maps-");
    const tarball = join(work, "fixture.tgz");
    const packed = gzipSync(Buffer.concat([entry("package/package.json", Buffer.from(MANIFEST)), Buffer.alloc(1024)]));
    writeFileSync(tarball, packed);
    withoutSourceMaps(tarball);
    expect(readFileSync(tarball)).toEqual(packed);
  });
});

describe("packCost", () => {
  /** One machine's ledger: the desktop control and the PDF engine measured, the PDF engine with its OCR add-on. */
  function ledger(machine: string, platform: string, noisy: boolean) {
    const capability = (id: string, plugins: string[], packages: string[], heapAfterGcMb: number) => ({
      id,
      plugins,
      packages,
      external: [],
      firstTurn: { full: { toolSchemaTokens: 100 }, compact: { toolSchemaTokens: 1 }, voice: { toolSchemaTokens: 0 } },
      memory: { heapAfterGcMb, rssAfterGcMb: 1.5, coldStartWarmMs: 10 },
      error: null,
    });
    return {
      schema: 1,
      method: "tier0-v2",
      recordedAt: "2026-12-05T12:00:00.000Z",
      platform,
      machine,
      node: "24.15.0",
      noisy,
      capabilities: [
        capability("desktop", ["tavi.desktop"], ["@tavi/plugin-desktop"], 0.2),
        capability("pdf", ["tavi.pdf"], ["@tavi/plugin-pdf"], 0.1),
        capability("pdf-ocr", [], ["@tavi/pdf-ocr"], 0.05),
      ],
    };
  }

  const desktop = { plugins: ["tavi.desktop"], packages: ["@tavi/plugin-desktop"], external: [], platforms: ["darwin"] };
  const pdf = { plugins: ["tavi.pdf"], packages: ["@tavi/plugin-pdf"], external: [], platforms: null };

  it("reads every ledger-<machine>.json by file name, and only those", () => {
    const work = temporaryDirectory("tavi-pack-cost-");
    mkdirSync(join(work, "reports", "tier0"), { recursive: true });
    for (const [file, value] of [
      ["ledger-mac.json", ledger("mac", "darwin-arm64", false)],
      ["ledger-docker-arm64.json", ledger("docker-arm64", "linux-arm64", true)],
      ["00-baseline-ledger-mac.json", ledger("darwin-arm64", "darwin-arm64", false)],
    ] as const)
      writeFileSync(join(work, "reports", "tier0", file), JSON.stringify(value));
    expect(readLedgers(work).map((read) => (read as { machine: string }).machine)).toEqual(["docker-arm64", "mac"]);
  });

  it("gives a pack one cost per machine, with the machine and its noise, but none where the pack does not run", () => {
    const ledgers = [ledger("docker-arm64", "linux-arm64", true), ledger("mac", "darwin-arm64", false)];
    const pdfCosts = ledgers.map((read) => packCost(pdf, read)).filter((cost) => cost !== undefined);
    expect(pdfCosts.map((cost) => [cost.machine, cost.platform, cost.noisy])).toEqual([
      ["docker-arm64", "linux-arm64", true],
      ["mac", "darwin-arm64", false],
    ]);
    // The PDF pack holds only the engine: the OCR add-on is a pack of its own, so its heap is not added.
    expect(pdfCosts[0]).toMatchObject({ heapMb: 0.1, rssMb: 1.5, coldStartMs: 10, toolSchemaTokens: { full: 100, compact: 1, voice: 0 } });
    // Desktop control runs only on macOS: the container's run is no cost of it.
    expect(packCost(desktop, ledgers[0])).toBeUndefined();
    expect(packCost(desktop, ledgers[1])).toMatchObject({ machine: "mac", heapMb: 0.2 });
  });

  it("judges noise by the pack's own measurements when the ledger judged each (SER8 INST-25)", () => {
    const busy = ledger("mac", "darwin-arm64", true);
    const judged = {
      ...busy,
      capabilities: busy.capabilities.map((capability) => ({ ...capability, noisy: capability.id === "desktop" })),
    };
    expect(packCost(pdf, judged)?.noisy).toBe(false);
    expect(packCost(desktop, judged)?.noisy).toBe(true);
    // A ledger from before: the machine's word for all.
    expect(packCost(pdf, busy)?.noisy).toBe(true);
  });

  it("gives every machine the tool schemas the most complete one counted: the same tools are the same tokens (SER8 INST-25)", () => {
    const bare = { machine: "docker-arm64", toolSchemaTokens: { full: 39, compact: 0, voice: 0 } };
    const full = { machine: "mac", toolSchemaTokens: { full: 5075, compact: 13, voice: 0 } };
    const none = { machine: "pi", toolSchemaTokens: null };
    expect(sameSchemaTokens([bare, full, none]).map((cost) => cost.toolSchemaTokens)).toEqual([
      { full: 5075, compact: 13, voice: 0 },
      { full: 5075, compact: 13, voice: 0 },
      { full: 5075, compact: 13, voice: 0 },
    ]);
    expect(sameSchemaTokens([none])).toEqual([none]);
  });
});
