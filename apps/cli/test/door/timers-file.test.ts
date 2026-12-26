import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { temporaryDirectories } from "@tavi/test-support";
import { afterEach, describe, expect, it } from "vitest";

import { timersIn } from "../../src/features/door/timers-file.js";

const directories = temporaryDirectories();
afterEach(() => directories.cleanup());

describe("a device's timers over a restart", () => {
  it("are when they run out and nothing else, in a file that is there while one runs", () => {
    const folder = directories.create();
    const log: string[] = [];
    const timers = timersIn(folder, (line) => log.push(line));
    const file = join(folder, "timers.json");
    expect(timers.read()).toEqual([]);
    timers.write([1_767_225_600_000]);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual([1_767_225_600_000]);
    expect(timersIn(folder, expect.fail).read()).toEqual([1_767_225_600_000]);
    timers.write([]);
    timers.write([]);
    expect([existsSync(file), log]).toEqual([false, []]);
  });

  it("are none when the file is not one of the door's, and are said when they cannot be kept", () => {
    const folder = directories.create();
    const log: string[] = [];
    const timers = timersIn(folder, (line) => log.push(line));
    const file = join(folder, "timers.json");
    for (const text of ["not JSON", '{"at":1}', '["soon"]']) {
      writeFileSync(file, text);
      expect(timers.read()).toEqual([]);
    }
    expect(log).toHaveLength(3);
    timersIn(join(folder, "gone"), (line) => log.push(line)).write([1]);
    expect(log.at(-1)).toContain("was not brought up to date");
    mkdirSync(join(folder, "other", "timers.json"), { recursive: true });
    expect(timersIn(join(folder, "other"), (line) => log.push(line)).read()).toEqual([]);
    expect(log).toHaveLength(5);
  });
});
