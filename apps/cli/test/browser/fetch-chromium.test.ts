import { describe, expect, it } from "vitest";

import { isRefusedEarly } from "@tavi/contracts";
import type { ChromiumProgress } from "@tavi/plugin-browser/chromium";

import { createChromiumFetcher, mayDownloadChromium, type ChromiumFetcherOptions } from "../../src/features/browser/fetch-chromium.js";
import { isRaspberryPi } from "../../src/shared/raspberry-pi.js";

const HOUR = 60 * 60_000;
const waiter = { taskId: "task", workspaceId: "home" };

function setUp(overrides: Partial<ChromiumFetcherOptions> = {}) {
  const state = { installed: false, installs: 0, now: 0, lines: [] as (string | undefined)[] };
  let settle: { readonly done: () => void; readonly fail: (error: Error) => void; readonly progress: (at: ChromiumProgress) => void };
  const fetcher = createChromiumFetcher({
    installed: async () => state.installed,
    possible: () => true,
    install: async (progress) => {
      state.installs += 1;
      await new Promise<void>((done, fail) => {
        settle = {
          progress,
          fail,
          done: () => {
            state.installed = true;
            done();
          },
        };
      });
    },
    lineOf: async () => (progress) =>
      state.lines.push(progress === undefined ? undefined : `${progress.percent}% of ${progress.megabytes}`),
    log: { info: () => undefined, warn: () => undefined },
    freeBytes: async () => 50_000_000_000,
    now: () => state.now,
    ...overrides,
  });
  const begun = async () => {
    while (state.installs === 0) await new Promise((next) => setImmediate(next));
    return settle;
  };
  return { fetcher, state, begun };
}

describe("where the browser may be downloaded", () => {
  const computer = { device: false, raspberryPi: false, setting: undefined };

  it("is any computer, until its operator says not to; a Raspberry Pi once they say so; never a small device", () => {
    expect(mayDownloadChromium(computer)).toBe(true);
    expect(mayDownloadChromium({ ...computer, setting: "0" })).toBe(false);
    expect(mayDownloadChromium({ ...computer, raspberryPi: true })).toBe(false);
    expect(mayDownloadChromium({ ...computer, raspberryPi: true, setting: "1" })).toBe(true);
    expect(mayDownloadChromium({ ...computer, device: true, setting: "1" })).toBe(false);
  });

  it("knows a Raspberry Pi by the name its firmware gives it", () => {
    expect(isRaspberryPi("linux", () => "Raspberry Pi 5 Model B Rev 1.0\0")).toBe(true);
    expect(isRaspberryPi("linux", () => "Some Other Board")).toBe(false);
    expect(isRaspberryPi("linux", () => undefined)).toBe(false);
    expect(isRaspberryPi("darwin", () => "Raspberry Pi 5")).toBe(false);
  });
});

describe("the browser, downloaded when a chat first needs it", () => {
  it("is offered while it is missing, downloaded once for all who wait, and never again", async () => {
    const { fetcher, state, begun } = setUp();
    expect(await fetcher.offered()).toBe(true);
    expect(fetcher.downloads()).toBe(true);
    const both = Promise.all([fetcher.ensure(waiter), fetcher.ensure({ ...waiter, taskId: "other" })]);
    const download = await begun();
    state.now = 5_000;
    download.progress({ percent: 40, megabytes: 179 });
    download.progress({ percent: 41, megabytes: 179 });
    download.done();
    await both;
    expect(state.installs).toBe(1);
    // Each chat: begun, one line of the two that came within a second, then cleared.
    expect(state.lines.filter((line) => line === "40% of 179")).toHaveLength(2);
    expect(state.lines).not.toContain("41% of 179");
    expect(state.lines.slice(-2)).toEqual([undefined, undefined]);
    expect(fetcher.downloads()).toBe(false);
    await fetcher.ensure(waiter);
    expect(state.installs).toBe(1);
  });

  it("says that it goes on when a call has waited long enough, and the next call finds it", async () => {
    const { fetcher, state, begun } = setUp({ waitMs: 5 });
    const late = fetcher.ensure(waiter);
    const download = await begun();
    await expect(late).rejects.toMatchObject({ code: "UNAVAILABLE", message: expect.stringContaining("still being downloaded") });
    // Tavi's own words, of a call that did nothing: it may be made again, and the chat has read nothing.
    const error: unknown = await late.catch((reason: unknown) => reason);
    expect(isRefusedEarly(error) && error.details).toEqual({ refused: true });
    expect(state.lines.at(-1)).toBeUndefined();
    download.done();
    await fetcher.ensure(waiter);
    expect(state.installs).toBe(1);
  });

  it("says why it could not be downloaded, and is not offered again for a while", async () => {
    const { fetcher, state, begun } = setUp();
    const failing = fetcher.ensure(waiter);
    (await begun()).fail(new Error("getaddrinfo ENOTFOUND"));
    await expect(failing).rejects.toMatchObject({
      code: "CAPABILITY_MISSING",
      message: "The browser could not be downloaded: getaddrinfo ENOTFOUND. Tavi tries again in 10 minutes.",
    });
    expect(await fetcher.offered()).toBe(false);
    // A call that was offered them just before is told the same, and begins no other download.
    await expect(fetcher.ensure(waiter)).rejects.toThrow("getaddrinfo ENOTFOUND");
    expect(state.installs).toBe(1);
    state.now = HOUR;
    expect(await fetcher.offered()).toBe(true);
  });

  it("is not begun on a disk without room for it", async () => {
    const { fetcher, state } = setUp({ freeBytes: async () => 900_000_000 });
    await expect(fetcher.ensure(waiter)).rejects.toMatchObject({ message: expect.stringContaining("1500 MB of free disk") });
    expect(state.installs).toBe(0);
  });

  it("is neither offered nor downloaded where the owner may not", async () => {
    const { fetcher, state } = setUp({ possible: () => false });
    expect(await fetcher.offered()).toBe(false);
    expect(fetcher.downloads()).toBe(false);
    await fetcher.ensure(waiter);
    expect(state.installs).toBe(0);
  });
});
