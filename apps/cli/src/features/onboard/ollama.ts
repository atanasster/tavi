import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

import { killLadder } from "@tavi/child-kit";
import { TaviError, sizedModelName } from "@tavi/contracts";
import { errorMessage } from "@tavi/contracts/util";
import { readJsonBody } from "../../shared/json-body.js";

/**
 * Ollama, driven over its own HTTP interface: is it here, download a model, and give a model room for a chat. Tavi
 * bundles no copy of it; where it is missing, its own installer runs once the person has said yes.
 */

const OLLAMA_ORIGIN = "http://127.0.0.1:11434";
/** An answer from this computer; one from another at home may take a little longer. */
const ANSWER_MS = 1_500;
/** A copy with another context is a small file: seconds, on a busy computer too. */
const CREATE_MS = 120_000;

type Fetch = typeof globalThis.fetch;

/** The Ollama at a connection's address (`…/v1`), or at an address of its own. */
export const ollamaOriginOf = (baseUrl: string): string => new URL(baseUrl).origin;

/** Whether an Ollama answers at `origin`, and not some other server that speaks the same model protocol. */
export async function ollamaAnswers(fetch: Fetch, origin: string = OLLAMA_ORIGIN, timeoutMs: number = ANSWER_MS): Promise<boolean> {
  try {
    const response = await fetch(`${origin}/api/version`, { signal: AbortSignal.timeout(timeoutMs), redirect: "error" });
    if (!response.ok) return false;
    return typeof ((await readJsonBody(response)) as { readonly version?: unknown } | null)?.version === "string";
  } catch {
    return false;
  }
}

/** Whether Ollama at `origin` has `model`. */
export async function ollamaHas(fetch: Fetch, model: string, origin: string = OLLAMA_ORIGIN): Promise<boolean> {
  try {
    const response = await post(fetch, `${origin}/api/show`, { model }, AbortSignal.timeout(ANSWER_MS));
    await response.body?.cancel();
    return response.ok;
  } catch {
    return false;
  }
}

/** The most context `model` can be given, as Ollama read it from the model's file; undefined when it does not say. */
export async function ollamaMostContext(fetch: Fetch, model: string, origin: string = OLLAMA_ORIGIN): Promise<number | undefined> {
  try {
    const response = await post(fetch, `${origin}/api/show`, { model }, AbortSignal.timeout(ANSWER_MS));
    const info = ((await readJsonBody(response)) as { readonly model_info?: unknown } | null)?.model_info;
    if (info === null || typeof info !== "object") return undefined;
    const most = Object.entries(info).find(([key]) => key.endsWith(".context_length"))?.[1];
    return typeof most === "number" && most > 0 ? most : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Tavi's copy of `model` with a context of `context` tokens: the way to give a model room, since a request on the
 * route every client shares cannot say it. It shares the model's file, so it takes no space, and the model stays as it is.
 */
export async function sizedCopy(
  fetch: Fetch,
  model: string,
  context: number,
  { origin = OLLAMA_ORIGIN, signal }: { readonly origin?: string; readonly signal?: AbortSignal } = {},
): Promise<string> {
  const name = sizedModelName(model, context);
  const response = await post(
    fetch,
    `${origin}/api/create`,
    { model: name, from: model, parameters: { num_ctx: context }, stream: false },
    AbortSignal.any([AbortSignal.timeout(CREATE_MS), ...(signal === undefined ? [] : [signal])]),
  );
  const body = (await readJsonBody(response).catch(() => undefined)) as { readonly status?: unknown; readonly error?: unknown } | undefined;
  if (!response.ok || body?.status !== "success")
    throw new TaviError(
      "UNAVAILABLE",
      `Ollama could not give ${model} more room: ${typeof body?.error === "string" ? body.error.slice(0, 200) : `HTTP ${String(response.status)}`}`,
    );
  return name;
}

export interface PullProgress {
  readonly received: number;
  readonly total: number;
  /** Of `received`, what this pull brought: the rest was here before it. */
  readonly came: number;
}

/** What Ollama says when asking again changes nothing: it is too old for the model, the disk is full, or there is no such model. */
const LASTING = /newer version|no space left|not enough space|not found|does not exist|invalid model name/iu;

/** A refusal of a pull: `UNSUPPORTED` when it will not pass by itself, else `UNAVAILABLE`. */
const refusal = (said: string, status?: number): TaviError =>
  new TaviError(
    LASTING.test(said) || (status !== undefined && status >= 400 && status < 500 && status !== 408 && status !== 429)
      ? "UNSUPPORTED"
      : "UNAVAILABLE",
    said.slice(0, 200),
  );

/**
 * Downloads `model`. Ollama keeps the parts it has, so a pull that was cut goes on where it stopped when it is asked
 * again. Rejects when Ollama reports an error (`UNSUPPORTED` for one that lasts), ends early, or sends nothing new for `stallMs`.
 */
export async function pullModel(options: {
  readonly fetch: Fetch;
  readonly model: string;
  readonly origin?: string;
  readonly signal: AbortSignal;
  readonly onProgress: (progress: PullProgress) => void;
  readonly stallMs?: number;
}): Promise<void> {
  const stalled = new AbortController();
  const stallMs = options.stallMs ?? 90_000;
  let timer = setTimeout(() => stalled.abort(), stallMs);
  const moved = (): void => {
    clearTimeout(timer);
    timer = setTimeout(() => stalled.abort(), stallMs);
  };
  const signal = AbortSignal.any([options.signal, stalled.signal]);
  const parts = new Map<string, { readonly total: number; readonly received?: number }>();
  let came = 0;
  let received = -1;
  let done = false;
  const take = (line: string): void => {
    if (line.trim() === "") return;
    const said = JSON.parse(line) as {
      readonly status?: unknown;
      readonly error?: unknown;
      readonly digest?: unknown;
      readonly total?: unknown;
      readonly completed?: unknown;
    };
    if (typeof said.error === "string") throw refusal(said.error);
    if (typeof said.digest === "string" && typeof said.total === "number") {
      const before = parts.get(said.digest)?.received;
      // How much of a part is here is first said with what an earlier pull brought in it.
      if (typeof said.completed === "number") came += before === undefined ? 0 : Math.max(0, said.completed - before);
      parts.set(said.digest, { total: said.total, ...(typeof said.completed === "number" ? { received: said.completed } : {}) });
    }
    // Checking what came takes a while on a large model, and moves no bytes.
    else moved();
    if (said.status === "success") done = true;
    // Until it says what is here, there is nothing to show and nothing to reckon a speed from.
    if (![...parts.values()].some((part) => part.received !== undefined)) return;
    const sum = { received: 0, total: 0 };
    for (const part of parts.values()) {
      sum.received += part.received ?? 0;
      sum.total += part.total;
    }
    if (sum.received !== received) {
      received = sum.received;
      moved();
      options.onProgress({ ...sum, came });
    }
  };
  try {
    const response = await post(
      options.fetch,
      `${options.origin ?? OLLAMA_ORIGIN}/api/pull`,
      { model: options.model, stream: true },
      signal,
    );
    if (!response.ok || response.body === null) {
      const body = (await readJsonBody(response).catch(() => undefined)) as { readonly error?: unknown } | undefined;
      throw refusal(typeof body?.error === "string" ? body.error : `Ollama answered HTTP ${String(response.status)}`, response.status);
    }
    const decoder = new TextDecoder();
    let rest = "";
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
      const lines = `${rest}${decoder.decode(chunk, { stream: true })}`.split("\n");
      rest = lines.pop() ?? "";
      for (const line of lines) take(line);
    }
    take(rest);
    if (!done) throw new TaviError("UNAVAILABLE", "the download stopped before it was whole");
  } catch (error) {
    if (stalled.signal.aborted && !options.signal.aborted) throw new TaviError("UNAVAILABLE", "nothing more of the download came");
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

const post = async (fetch: Fetch, url: string, body: unknown, signal: AbortSignal): Promise<Response> =>
  await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal,
    redirect: "error",
  });

// ------------------------------------------------------------------ installing and starting it

/** Where Ollama's own installer puts it, and how it is started from there. */
const PLACES = {
  // The last two are Homebrew's, which has the command alone.
  darwin: () => [
    "/Applications/Ollama.app",
    join(process.env["HOME"] ?? "", "Applications", "Ollama.app"),
    "/opt/homebrew/bin/ollama",
    "/usr/local/bin/ollama",
  ],
  win32: () => [join(process.env["LOCALAPPDATA"] ?? "", "Programs", "Ollama", "ollama app.exe")],
  linux: () => ["/usr/local/bin/ollama", "/usr/bin/ollama"],
} as const;

export interface OllamaProgram {
  /** Where it is installed, or undefined. */
  readonly installedAt: () => string | undefined;
  /** What installs it: the line on Ollama's own site for this system. Absent where Ollama has none. */
  readonly command: string | undefined;
  /** Tavi may run that line itself: on Linux it asks for the administrator's password, which only a terminal can. */
  readonly automatic: boolean;
  /** About how much it downloads. */
  readonly downloadBytes: number;
  /** Runs the line; resolves with its exit code and the end of what it said. `onShare`: how much of its download came, 0 to 1. */
  readonly install: (signal: AbortSignal, onShare?: (share: number) => void) => Promise<{ readonly code: number; readonly output: string }>;
  /** Starts an installed one that is not running; false where only its owner can (a system service). */
  readonly start: () => Promise<boolean>;
}

const INSTALL_MS = 60 * 60_000;

/** How much of its download an installer last said it has, 0 to 1: curl's bar ends in a percentage, drawn over and over. */
export function shareSaid(output: string): number | undefined {
  const percent = [...output.matchAll(/(\d{1,3}(?:\.\d)?)%/gu)].at(-1)?.[1];
  return percent === undefined ? undefined : Math.min(1, Number(percent) / 100);
}

/**
 * Runs a program with nothing to type into, and keeps the end of what it says. Aborted, it ends with all that it started;
 * once it ended by itself, what it left running (Ollama) goes on.
 */
export function run(
  command: string,
  args: readonly string[],
  signal: AbortSignal,
  onShare?: (share: number) => void,
): Promise<{ readonly code: number; readonly output: string }> {
  const ends = AbortSignal.any([signal, AbortSignal.timeout(INSTALL_MS)]);
  return new Promise((resolve) => {
    const child = spawn(command, [...args], {
      // No terminal of its own: a password question fails at once and is not asked in the terminal Tavi runs in.
      detached: process.platform !== "win32",
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const end = (): void => {
      if (process.platform !== "win32") void killLadder(child);
      else if (child.pid !== undefined) spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
    };
    if (ends.aborted) end();
    else ends.addEventListener("abort", end, { once: true });
    let output = "";
    const keep = (chunk: Buffer): void => {
      output = `${output}${chunk.toString("utf8")}`.slice(-2_000);
      const share = onShare === undefined ? undefined : shareSaid(output);
      if (share !== undefined) onShare?.(share);
    };
    child.stdout.on("data", keep);
    child.stderr.on("data", keep);
    child.on("error", (error) => {
      ends.removeEventListener("abort", end);
      keep(Buffer.from(errorMessage(error)));
      resolve({ code: 1, output });
    });
    child.on("exit", () => ends.removeEventListener("abort", end));
    child.on("close", (code) => resolve({ code: code ?? 1, output }));
  });
}

function startDetached(command: string, args: readonly string[]): Promise<boolean> {
  return new Promise((resolve) => {
    const child = spawn(command, [...args], { detached: true, stdio: "ignore", windowsHide: true });
    child.on("error", () => resolve(false));
    child.on("spawn", () => {
      child.unref();
      resolve(true);
    });
  });
}

const UNIX_LINE = "curl -fsSL https://ollama.com/install.sh | sh";
const WINDOWS_LINE = "irm https://ollama.com/install.ps1 | iex";

export function ollamaProgram(platform: NodeJS.Platform = process.platform, exists: (path: string) => boolean = existsSync): OllamaProgram {
  const places = platform === "darwin" || platform === "win32" || platform === "linux" ? PLACES[platform]() : [];
  const installedAt = (): string | undefined => places.find((path) => exists(path));
  const command = platform === "win32" ? WINDOWS_LINE : platform === "darwin" || platform === "linux" ? UNIX_LINE : undefined;
  return {
    installedAt,
    command,
    automatic: platform === "darwin" || platform === "win32",
    downloadBytes: platform === "darwin" ? 243_000_000 : platform === "win32" ? 2_110_000_000 : 1_760_000_000,
    install: async (signal, onShare) =>
      platform === "win32"
        ? await run(
            "powershell.exe",
            ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", WINDOWS_LINE],
            signal,
            onShare,
          )
        : await run("/bin/sh", ["-c", UNIX_LINE], signal, onShare),
    start: async () => {
      const at = installedAt();
      if (at === undefined) return false;
      if (platform === "darwin")
        return at.endsWith(".app") ? await startDetached("/usr/bin/open", ["-g", "-j", at]) : await startDetached(at, ["serve"]);
      if (platform === "win32") return await startDetached(at, []);
      return false;
    },
  };
}
