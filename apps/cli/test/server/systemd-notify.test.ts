import { afterEach, describe, expect, it, vi } from "vitest";

import { startSystemdNotify, watchdogPingMs } from "../../src/server/systemd-notify.js";

afterEach(() => {
  vi.useRealTimers();
});

describe("a device owner's word to systemd", () => {
  it("says it is ready, pings the watchdog at half its interval, and says it is stopping", async () => {
    vi.useFakeTimers();
    const sent: string[] = [];
    const sockets = new Set<string>();
    const stop = new AbortController();
    const env: NodeJS.ProcessEnv = {
      NOTIFY_SOCKET: "/run/systemd/notify",
      WATCHDOG_USEC: "30000000",
      WATCHDOG_PID: String(process.pid),
      PATH: "/usr/bin",
    };
    startSystemdNotify(
      {
        env,
        notify: async (args, socket) => {
          sent.push(args.join(" "));
          sockets.add(socket);
        },
      },
      stop.signal,
    );
    expect(sent).toEqual([`--ready MAINPID=${String(process.pid)}`]);
    // Taken out of the owner's environment, so no child it starts inherits them; each message names the socket.
    expect(env).toEqual({ PATH: "/usr/bin" });
    await vi.advanceTimersByTimeAsync(45_000);
    expect(sent.slice(1)).toEqual(["WATCHDOG=1", "WATCHDOG=1", "WATCHDOG=1"]);
    stop.abort();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sent.at(-1)).toBe("--stopping");
    expect(sent.filter((line) => line === "WATCHDOG=1")).toHaveLength(3);
    expect([...sockets]).toEqual(["/run/systemd/notify"]);
  });

  it("sends nothing outside a notify unit, and reports a failed send without throwing", async () => {
    const sent: string[] = [];
    startSystemdNotify({ env: {}, notify: async (args) => void sent.push(args.join(" ")) }, new AbortController().signal);
    expect(sent).toEqual([]);
    const diagnostics: string[] = [];
    startSystemdNotify(
      {
        env: { NOTIFY_SOCKET: "/run/systemd/notify" },
        notify: async () => {
          throw new Error("no systemd-notify");
        },
        onDiagnostic: (message) => void diagnostics.push(message),
      },
      new AbortController().signal,
    );
    await vi.waitFor(() => expect(diagnostics).toEqual(["systemd-notify failed"]));
  });

  it("pings only for the process the watchdog watches, at half its interval", () => {
    expect(watchdogPingMs({ WATCHDOG_USEC: "30000000" })).toBe(15_000);
    expect(watchdogPingMs({ WATCHDOG_USEC: "30000000", WATCHDOG_PID: "1" })).toBeUndefined();
    expect(watchdogPingMs({ WATCHDOG_USEC: "nope" })).toBeUndefined();
    expect(watchdogPingMs({})).toBeUndefined();
  });
});
