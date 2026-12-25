import { execFile } from "node:child_process";
import { win32 } from "node:path";

import { z } from "zod";

/**
 * Tailscale in front of the web UI: `tailscale serve` answers at this computer's name on its tailnet, over https with a
 * certificate it renews, and passes each request on to a port of the loopback address with the `Host` it was asked at.
 */

/** One try of the `tailscale` program. `missing`: there is none. */
export type TailscaleRun = (
  args: readonly string[],
) => Promise<
  { readonly missing: true } | { readonly missing?: false; readonly ok: boolean; readonly stdout: string; readonly stderr: string }
>;

/** Why Tavi cannot be served over Tailscale: what to do about each is said in its own words. */
export type TailscaleRefusal =
  | { readonly why: "missing" | "signedOut" | "noHttps" | "denied" }
  /** Something else is at the name's https address, or Funnel opens it to the internet: neither is Tavi's to change. */
  | { readonly why: "taken" | "funnel"; readonly url: string }
  | { readonly why: "failed"; readonly said: string };

export type TailscaleServed = { readonly url: string } | TailscaleRefusal;

export interface Tailscale {
  /**
   * Serves the web UI at the loopback `port`, under this computer's name; done already, it only says where. What it
   * serves at `before`, a port Tavi had there until now, is Tavi's too, and moves.
   */
  readonly serve: (port: number, before?: number) => Promise<TailscaleServed>;
  /** Takes down what `serve` put up at `port`, and nothing else. Answers why it could not. */
  readonly stop: (port: number) => Promise<TailscaleRefusal | undefined>;
}

/** One run of the program; three in a row end before a terminal gives up on the owner's answer. */
const RUN_MS = 8_000;
const RUN_OUTPUT_MAX = 8 * 1024 * 1024;
const HTTPS_PORT = 443;
/** The most of the program's own words that are passed on. */
const SAID_MAX = 300;

const StatusSchema = z.object({
  BackendState: z.string(),
  Self: z.object({ DNSName: z.string() }).nullish(),
  /** The names it gets certificates for: none until https is on for the tailnet. */
  CertDomains: z.array(z.string()).nullish(),
});
const ServingSchema = z.object({
  TCP: z.record(z.string(), z.unknown()).nullish(),
  Web: z.record(z.string(), z.object({ Handlers: z.record(z.string(), z.object({ Proxy: z.string().optional() })).nullish() })).nullish(),
  AllowFunnel: z.record(z.string(), z.boolean()).nullish(),
});
const ServeSchema = ServingSchema.extend({
  /** What a `tailscale serve` or `funnel` that is running in a terminal serves for as long as it does. */
  Foreground: z.record(z.string(), ServingSchema).nullish(),
});

/** Where the program is, when `PATH` does not say: the Mac app and the Windows installer put it on none a service has. */
function programs(platform: NodeJS.Platform, env: NodeJS.ProcessEnv): readonly string[] {
  if (platform === "darwin") return ["tailscale", "/usr/local/bin/tailscale", "/Applications/Tailscale.app/Contents/MacOS/Tailscale"];
  // The bare name last: Windows looks for one in the folder it is run from, ahead of `PATH`.
  if (platform === "win32") return [win32.join(env["ProgramFiles"] ?? "C:\\Program Files", "Tailscale", "tailscale.exe"), "tailscale.exe"];
  return ["tailscale", "/usr/bin/tailscale", "/usr/sbin/tailscale"];
}

const runOnce = (program: string, args: readonly string[]): ReturnType<TailscaleRun> =>
  new Promise((resolve) => {
    // The Mac app's own program is the app itself unless it is told that it is run as a command.
    const env = { ...process.env, TAILSCALE_BE_CLI: "1" };
    const options = { timeout: RUN_MS, maxBuffer: RUN_OUTPUT_MAX, encoding: "utf8", windowsHide: true, env } as const;
    execFile(program, [...args], options, (error, stdout, stderr) => {
      if (error?.code === "ENOENT") resolve({ missing: true });
      else if (error?.killed === true) resolve({ ok: false, stdout: "", stderr: `no answer in ${String(RUN_MS / 1000)} seconds` });
      else resolve({ ok: error === null, stdout, stderr: stderr.trim() === "" && error !== null ? error.message : stderr });
    });
  });

const runTailscale: TailscaleRun = async (args) => {
  for (const program of programs(process.platform, process.env)) {
    const ran = await runOnce(program, args);
    if (ran.missing !== true) return ran;
  }
  return { missing: true };
};

function parsed<T>(schema: z.ZodType<T>, text: string): T | undefined {
  try {
    return schema.safeParse(JSON.parse(text)).data;
  } catch {
    return undefined;
  }
}

/** Why the program failed, by its own words: a service's user may drive `serve` only once the tailnet's was told so. */
function failure({ stdout, stderr }: { readonly stdout: string; readonly stderr: string }): TailscaleRefusal {
  const said = `${stderr}\n${stdout}`.trim();
  if (/access denied|operator/iu.test(said)) return { why: "denied" };
  const lines = said.split("\n").map((line) => line.trim());
  // It warns of a daemon of another version ahead of anything it has to say.
  const line = lines.find((one) => one !== "" && !/^warning:/iu.test(one)) ?? lines[0] ?? "";
  return { why: "failed", said: line.slice(0, SAID_MAX) };
}

export function openTailscale(run: TailscaleRun = runTailscale): Tailscale {
  const target = (port: number): string => `http://127.0.0.1:${String(port)}`;
  /** This computer's name on its tailnet, and what is served at its https address now. */
  const look = async (): Promise<
    | TailscaleRefusal
    | { readonly url: string; readonly at: readonly (readonly [string, string])[]; readonly taken: boolean; readonly funnel: boolean }
  > => {
    const status = await run(["status", "--json", "--peers=false"]);
    if (status.missing === true) return { why: "missing" };
    const known = parsed(StatusSchema, status.stdout);
    if (known === undefined) return failure(status);
    const name = known.Self?.DNSName.replace(/\.$/u, "").toLowerCase() ?? "";
    if (known.BackendState !== "Running" || name === "") return { why: "signedOut" };
    if (known.CertDomains?.some((domain) => domain.toLowerCase() === name) !== true) return { why: "noHttps" };
    const serving = await run(["serve", "status", "--json"]);
    if (serving.missing === true) return { why: "missing" };
    const config = parsed(ServeSchema, serving.stdout);
    if (config === undefined) return failure(serving);
    const host = `${name}:${String(HTTPS_PORT)}`;
    const passing = Object.values(config.Foreground ?? {});
    const holdsPort = ({ TCP }: z.infer<typeof ServingSchema>): boolean => TCP?.[String(HTTPS_PORT)] !== undefined;
    const at = Object.entries(config.Web?.[host]?.Handlers ?? {}).map(([path, handler]) => [path, handler.Proxy ?? ""] as const);
    return {
      url: `https://${name}`,
      at,
      // The port is somebody's who serves no page of this name at it, or whose terminal is still open.
      taken: (at.length === 0 && holdsPort(config)) || passing.some(holdsPort),
      funnel: [config, ...passing].some(({ AllowFunnel }) => AllowFunnel?.[host] === true),
    };
  };
  const isOurs = (at: readonly (readonly [string, string])[], port: number): boolean =>
    at.length === 1 && at[0]?.[0] === "/" && at[0][1] === target(port);

  return {
    serve: async (port, before = port) => {
      const now = await look();
      if ("why" in now) return now;
      if (now.funnel) return { why: "funnel", url: now.url };
      if (now.taken) return { why: "taken", url: now.url };
      if (isOurs(now.at, port)) return { url: now.url };
      if (now.at.length > 0 && !isOurs(now.at, before)) return { why: "taken", url: now.url };
      const served = await run(["serve", "--bg", "--yes", `--https=${String(HTTPS_PORT)}`, target(port)]);
      if (served.missing === true) return { why: "missing" };
      return served.ok ? { url: now.url } : failure(served);
    },
    stop: async (port) => {
      const now = await look();
      if ("why" in now) return now;
      if (!isOurs(now.at, port)) return undefined;
      const stopped = await run(["serve", `--https=${String(HTTPS_PORT)}`, "off"]);
      if (stopped.missing === true) return { why: "missing" };
      return stopped.ok ? undefined : failure(stopped);
    },
  };
}
