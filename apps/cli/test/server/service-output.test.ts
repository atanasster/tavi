import { closeSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { temporaryDirectories } from "@tavi/test-support";
import { afterEach, describe, expect, it } from "vitest";

import {
  REAL_SERVICE_OUTPUT,
  SERVICE_OUTPUT_CHECK_MS,
  SERVICE_OUTPUT_MAX_BYTES,
  startServiceOutputTrim,
  trimServiceOutput,
  type ServiceOutputDependencies,
} from "../../src/server/service-output.js";

const directories = temporaryDirectories({ prefix: "tavi-service-output-" });
afterEach(() => directories.cleanup());

const NOW = new Date("2026-12-07T03:00:00.000Z");

/** Output descriptors of `sizes` bytes (undefined: not a file), and what each was emptied with. */
function outputs(sizes: Record<number, number | undefined>) {
  const emptied: { fd: number; note: string }[] = [];
  const deps: ServiceOutputDependencies = {
    size: (fd) => sizes[fd],
    empty: (fd, note) => {
      emptied.push({ fd, note });
      sizes[fd] = note.length;
    },
    now: () => NOW,
  };
  return { deps, emptied };
}

describe("the service's output files", () => {
  it("are emptied past their limit, with a line that says so, and a terminal or a small file is left", () => {
    const { deps, emptied } = outputs({ 1: SERVICE_OUTPUT_MAX_BYTES + 1, 2: SERVICE_OUTPUT_MAX_BYTES });
    expect(trimServiceOutput(deps)).toEqual([1]);
    expect(emptied).toEqual([{ fd: 1, note: expect.stringContaining("2026-12-07T03:00:00.000Z: this file had passed 16 MiB") }]);
    expect(trimServiceOutput(outputs({ 1: undefined, 2: undefined }).deps)).toEqual([]);
  });

  it("are looked at only under a service, at start and every hour until the owner stops", () => {
    const sizes = { 1: SERVICE_OUTPUT_MAX_BYTES * 2, 2: 0 };
    const { deps, emptied } = outputs(sizes);
    const ticks: { tick: () => void; ms: number }[] = [];
    let stopped = false;
    const every = (tick: () => void, ms: number) => {
      ticks.push({ tick, ms });
      return () => {
        stopped = true;
      };
    };
    const said: string[] = [];
    startServiceOutputTrim({ env: {}, every, deps }, new AbortController().signal);
    expect(emptied).toEqual([]);
    expect(ticks).toEqual([]);

    const stop = new AbortController();
    startServiceOutputTrim({ env: { TAVI_SERVICE: "1" }, every, deps, onDiagnostic: (message) => said.push(message) }, stop.signal);
    expect(emptied.map(({ fd }) => fd)).toEqual([1]);
    expect(said).toEqual(["the service's output file passed its limit and was emptied"]);
    expect(ticks.map(({ ms }) => ms)).toEqual([SERVICE_OUTPUT_CHECK_MS]);
    sizes[2] = SERVICE_OUTPUT_MAX_BYTES + 5;
    ticks[0]?.tick();
    expect(emptied.map(({ fd }) => fd)).toEqual([1, 2]);
    stop.abort();
    expect(stopped).toBe(true);
  });

  it("empties a real file opened to append, so what is written next starts it again", () => {
    const path = join(directories.create(), "tavi-serve.log");
    writeFileSync(path, "x".repeat(2048));
    const fd = openSync(path, "a");
    try {
      expect(REAL_SERVICE_OUTPUT.size(fd)).toBe(2048);
      REAL_SERVICE_OUTPUT.empty(fd, "[tavi] emptied\n");
      writeFileSync(fd, "next line\n");
    } finally {
      closeSync(fd);
    }
    expect(readFileSync(path, "utf8")).toBe("[tavi] emptied\nnext line\n");
  });

  it("says a file it could not trim, and goes on to the next", () => {
    const said: string[] = [];
    const deps: ServiceOutputDependencies = {
      size: (fd) => {
        if (fd === 1) throw new Error("EBADF");
        return SERVICE_OUTPUT_MAX_BYTES + 1;
      },
      empty: () => {},
      now: () => NOW,
    };
    expect(trimServiceOutput(deps, SERVICE_OUTPUT_MAX_BYTES, (message) => said.push(message))).toEqual([2]);
    expect(said).toEqual(["the service's output file could not be trimmed"]);
  });
});
