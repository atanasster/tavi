import { describe, expect, it } from "vitest";

import { openTailscale, type TailscaleRun } from "../../src/features/hub/tailscale.js";

const NAME = "tavi.example-tailnet.ts.net";
const URL_THERE = `https://${NAME}`;
const RUNNING = { BackendState: "Running", Self: { DNSName: `${NAME}.` }, CertDomains: [NAME] };
const served = (proxy: string, path = "/") => ({
  TCP: { 443: { HTTPS: true } },
  Web: { [`${NAME}:443`]: { Handlers: { [path]: { Proxy: proxy } } } },
});

/** A `tailscale` that answers `status`, holds one `serve` configuration, and notes what it was asked to change. */
function program({ status = RUNNING, serving = {}, refuses }: { status?: unknown; serving?: unknown; refuses?: string } = {}) {
  const changes: string[] = [];
  let config = serving;
  const run: TailscaleRun = async (args) => {
    const typed = args.join(" ");
    const said = (value: unknown) => ({ ok: true, stdout: JSON.stringify(value), stderr: "" });
    if (typed === "status --json --peers=false") return said(status);
    if (typed === "serve status --json") return said(config);
    changes.push(typed);
    if (refuses !== undefined) return { ok: false, stdout: "", stderr: refuses };
    config = typed.endsWith(" off") ? {} : served(args.at(-1) ?? "");
    return { ok: true, stdout: "", stderr: "" };
  };
  return { changes, tailscale: openTailscale(run) };
}

describe("Tavi over Tailscale", () => {
  it("serves the loopback port at the tailnet's name for this computer, once, and takes it down again", async () => {
    const { changes, tailscale } = program();
    expect(await tailscale.serve(8790)).toEqual({ url: URL_THERE });
    expect(await tailscale.serve(8790)).toEqual({ url: URL_THERE });
    expect(changes).toEqual(["serve --bg --yes --https=443 http://127.0.0.1:8790"]);
    expect(await tailscale.stop(8790)).toBeUndefined();
    expect(await tailscale.stop(8790)).toBeUndefined();
    expect(changes.slice(1)).toEqual(["serve --https=443 off"]);
  });

  it("changes nothing where something else is served, or the internet is let in", async () => {
    for (const [serving, why] of [
      [served("http://127.0.0.1:3000"), "taken"],
      [served("http://127.0.0.1:8790", "/tavi"), "taken"],
      [{ TCP: { 443: { TCPForward: "127.0.0.1:22" } } }, "taken"],
      [{ Foreground: { "1f": served("http://127.0.0.1:8790") } }, "taken"],
      [{ ...served("http://127.0.0.1:8790"), AllowFunnel: { [`${NAME}:443`]: true } }, "funnel"],
      [{ Foreground: { "1f": { ...served("http://127.0.0.1:3000"), AllowFunnel: { [`${NAME}:443`]: true } } } }, "funnel"],
    ] as const) {
      const { changes, tailscale } = program({ serving });
      expect(await tailscale.serve(8790)).toEqual({ why, url: URL_THERE });
      if (why === "taken") expect(await tailscale.stop(8790)).toBeUndefined();
      expect(changes).toEqual([]);
    }
  });

  it("moves what is its own from the port it had, and takes down only that", async () => {
    const { changes, tailscale } = program({ serving: served("http://127.0.0.1:8790") });
    expect(await tailscale.serve(8800)).toEqual({ why: "taken", url: URL_THERE });
    expect(await tailscale.serve(8800, 8790)).toEqual({ url: URL_THERE });
    expect(changes).toEqual(["serve --bg --yes --https=443 http://127.0.0.1:8800"]);
  });

  it("says what is missing before it asks for anything", async () => {
    const none = openTailscale(async () => ({ missing: true }));
    expect(await none.serve(8790)).toEqual({ why: "missing" });
    for (const [status, why] of [
      [{ BackendState: "NeedsLogin" }, "signedOut"],
      [{ ...RUNNING, BackendState: "Stopped" }, "signedOut"],
      // A tailnet whose https was never turned on: `serve` would wait there for somebody to do it.
      [{ ...RUNNING, CertDomains: null }, "noHttps"],
    ] as const) {
      const { changes, tailscale } = program({ status });
      expect(await tailscale.serve(8790)).toEqual({ why });
      expect(changes).toEqual([]);
    }
  });

  it("tells a user who may not change it from a failure of its own", async () => {
    const denied = program({
      refuses:
        "Access denied: serve config denied\n\nUse 'sudo tailscale serve'.\nTo not require root, use 'sudo tailscale set --operator=$USER' once.",
    });
    expect(await denied.tailscale.serve(8790)).toEqual({ why: "denied" });
    const failed = program({ refuses: "error: listener already exists for port 443\nsee the log" });
    expect(await failed.tailscale.serve(8790)).toEqual({ why: "failed", said: "error: listener already exists for port 443" });
    const newer = program({ refuses: 'Warning: client version "1.104.7" != tailscaled server version "1.98.0"\n\nerror: no such flag' });
    expect(await newer.tailscale.serve(8790)).toEqual({ why: "failed", said: "error: no such flag" });
    const silent = openTailscale(async () => ({ ok: false, stdout: "", stderr: "failed to connect to local tailscaled" }));
    expect(await silent.serve(8790)).toEqual({ why: "failed", said: "failed to connect to local tailscaled" });
  });
});
