import { execFile } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { statfs } from "node:fs/promises";
import { homedir, totalmem } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";

import type { Computer } from "@tavi/contracts";

/**
 * What a local model is chosen by: this computer's memory, its graphics chip, and the room where Ollama keeps its
 * models. It is read when the offer is opened, shown to the person, and sent nowhere.
 */

const GIB = 1024 ** 3;
const GB = 1_000_000_000;
/** How long a look at the graphics chip may take. */
const PROBE_MS = 5_000;

export interface ComputerReader {
  readonly platform: NodeJS.Platform;
  readonly arch: string;
  readonly totalMemory: () => number;
  /** A command's output; rejects when it is not there, fails or takes too long. */
  readonly run: (command: string, args: readonly string[]) => Promise<string>;
  /** A file's text, or undefined when it cannot be read. */
  readonly read: (path: string) => string | undefined;
  readonly list: (path: string) => readonly string[];
  /** The bytes free where `path` is, or its nearest folder that exists. */
  readonly free: (path: string) => Promise<number | undefined>;
  readonly env: Readonly<Record<string, string | undefined>>;
}

async function freeBytes(path: string): Promise<number | undefined> {
  let folder = path;
  while (!existsSync(folder) && dirname(folder) !== folder) folder = dirname(folder);
  try {
    const { bavail, bsize } = await statfs(folder);
    return bavail * bsize;
  } catch {
    return undefined;
  }
}

export const THIS_COMPUTER: ComputerReader = {
  platform: process.platform,
  arch: process.arch,
  totalMemory: totalmem,
  run: async (command, args) =>
    (await promisify(execFile)(command, [...args], { timeout: PROBE_MS, windowsHide: true, encoding: "utf8" })).stdout,
  read: (path) => {
    try {
      return readFileSync(path, "utf8");
    } catch {
      return undefined;
    }
  },
  list: (path) => {
    try {
      return readdirSync(path);
    } catch {
      return [];
    }
  },
  free: freeBytes,
  env: process.env,
};

type Graphics = NonNullable<Computer["graphics"]>;

/** NVIDIA's own tool, on Linux, Windows and WSL alike: the largest card's name and memory. */
async function nvidia(reader: ComputerReader): Promise<Graphics | undefined> {
  const out = await reader.run("nvidia-smi", ["--query-gpu=name,memory.total", "--format=csv,noheader,nounits"]).catch(() => "");
  const cards = out.split("\n").flatMap((line) => {
    const at = line.lastIndexOf(",");
    const mib = Number.parseInt(line.slice(at + 1), 10);
    return at < 0 || !Number.isFinite(mib)
      ? []
      : [{ kind: "card" as const, name: line.slice(0, at).trim().slice(0, 120), memoryGb: mib / 1_024 }];
  });
  return cards.toSorted((a, b) => b.memoryGb - a.memoryGb)[0];
}

/** What a chip says is its own, in bytes: this much and it is a card, less and it shares the computer's memory. */
const OWN_MEMORY_BYTES = 5 * GIB;

/** AMD on Linux says what is its own. A chip in the processor has little or none, and uses the computer's memory. */
function amdOnLinux(reader: ComputerReader, memoryGb: number): Graphics | undefined {
  const own = reader
    .list("/sys/class/drm")
    .filter((name) => /^card\d+$/u.test(name))
    .flatMap((name) => {
      const bytes = Number(reader.read(`/sys/class/drm/${name}/device/mem_info_vram_total`)?.trim() ?? Number.NaN);
      return Number.isFinite(bytes) ? [bytes] : [];
    });
  if (own.length === 0) return undefined;
  const most = Math.max(...own);
  if (most >= OWN_MEMORY_BYTES) return { kind: "card", memoryGb: most / GIB };
  // The processor names the chip it has: without one this is a small card, or a chip too small to run a model on.
  return /radeon/iu.test(reader.read("/proc/cpuinfo") ?? "") ? { kind: "shared", memoryGb } : undefined;
}

/** Each display adapter Windows knows, with the memory its driver recorded (`qwMemorySize`: WMI's own figure stops at 4 GB). */
const WINDOWS_ADAPTERS =
  "Get-ItemProperty 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}\\0*' " +
  "-ErrorAction SilentlyContinue | ForEach-Object { '{0}|{1}' -f $_.DriverDesc, $_.'HardwareInformation.qwMemorySize' }";

/** A Radeon in the processor: Ollama runs models on these, and on Intel's it is slower than the processor. */
const SHARED_RADEON = /radeon(?:\(tm\))?\s+(?:graphics|[678]\d0m|8\d{3}s)\b/iu;

async function amdOnWindows(reader: ComputerReader, memoryGb: number): Promise<Graphics | undefined> {
  const out = await reader
    .run("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", WINDOWS_ADAPTERS])
    .catch(() => "");
  const chips = out.split(/\r?\n/u).flatMap((line): Graphics[] => {
    const [name = "", bytes = ""] = line.split("|");
    if (!/radeon/iu.test(name)) return [];
    const own = Number(bytes.trim());
    if (SHARED_RADEON.test(name)) return [{ kind: "shared", name: name.trim().slice(0, 120), memoryGb }];
    return own >= OWN_MEMORY_BYTES ? [{ kind: "card", name: name.trim().slice(0, 120), memoryGb: own / GIB }] : [];
  });
  return chips.toSorted((a, b) => Number(b.kind === "card") - Number(a.kind === "card"))[0];
}

/** Where Ollama's own installer has it run as a service on Linux, under an account of its own. */
const LINUX_SERVICE_HOME = "/usr/share/ollama";

/** Where Ollama keeps its models: the person's own setting, else its service's place, else its place for a program run as the person. */
export const ollamaModelsFolder = (
  { env, platform, list }: Pick<ComputerReader, "env" | "platform" | "list">,
  home: string = homedir(),
): string =>
  env["OLLAMA_MODELS"] ??
  join(platform === "linux" && list(dirname(LINUX_SERVICE_HOME)).includes("ollama") ? LINUX_SERVICE_HOME : home, ".ollama", "models");

export async function readComputer(reader: ComputerReader = THIS_COMPUTER): Promise<Computer> {
  const memoryGb = reader.totalMemory() / GIB;
  const raspberryPi = reader.platform === "linux" && /raspberry pi/iu.test(reader.read("/proc/device-tree/model") ?? "");
  const [free, graphics] = await Promise.all([
    reader.free(ollamaModelsFolder(reader)),
    raspberryPi
      ? undefined
      : reader.platform === "darwin"
        ? // An Intel Mac runs a model on its processor alone.
          reader.arch === "arm64"
          ? ({ kind: "shared", memoryGb } satisfies Graphics)
          : undefined
        : nvidia(reader).then(
            async (card) => card ?? (reader.platform === "win32" ? await amdOnWindows(reader, memoryGb) : amdOnLinux(reader, memoryGb)),
          ),
  ]);
  return {
    memoryGb: round(memoryGb),
    ...(free === undefined ? {} : { freeDiskGb: round(free / GB) }),
    ...(graphics === undefined ? {} : { graphics: { ...graphics, memoryGb: round(graphics.memoryGb) } }),
    ...(raspberryPi ? { raspberryPi: true as const } : {}),
  };
}

const round = (value: number): number => Math.round(value * 10) / 10;
