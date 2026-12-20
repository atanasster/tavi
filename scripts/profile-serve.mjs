#!/usr/bin/env node
/**
 * Deterministic, offline profiling harness for `tavi serve`.
 *
 * Measures cold startup time, idle & peak RSS, OS thread count, per-turn
 * orchestration latency against a zero-delay local OpenAI-compatible stub,
 * turn-1 tool/prompt footprint, and SQLite/WAL disk size.
 *
 * `--workload voice` runs short spoken-style turns instead, against a stub that
 * streams a multi-sentence answer word by word. `--prefill-ms-per-token` and
 * `--decode-ms-per-token` slow the stub to a board's speed; prefill is charged
 * only for the tokens past the longest common prefix with the previous request,
 * as a local server's KV cache would. The voice workload records time to the
 * first sentence, how much of each prompt the cache would have reused, and the
 * model calls made inside and outside turns. `--heap-snapshot` writes one heap
 * snapshot of the idle owner and summarises it by constructor, its code (module sources, functions and
 * bytecode) by package, and its strings: module source by package with the excess of scripts stored two bytes a
 * character, and the rest by size class. On Linux each run also records CPU frequency and, on a Raspberry Pi, the throttle flags.
 *
 * `--model-url <url>` profiles against a real OpenAI-compatible server (a board's `llama-server`) in place of the
 * stub, with `--model <id>` or the server's first model; the figures only the stub can count (calls, prompt sizes,
 * cache reuse) are then null. `--warmup-minutes <n>` waits that long after start-up before the idle sample, so start-up
 * work (a voice warm-up, an idle fold) has settled. `--watch-pid <pid>`, repeatable, samples another process's RSS
 * beside the owner's, idle and peak: the model server, the sidecar.
 *
 * Usage:
 *   node scripts/profile-serve.mjs --label 00-baseline
 *   node scripts/profile-serve.mjs --label 01-tier1-low-memory --baseline 00-baseline --serve-arg=--low-memory
 *   node scripts/profile-serve.mjs --runtime bun --label 04-tier6-bun --baseline 00-baseline --serve-arg=--low-memory
 *   node scripts/profile-serve.mjs --workload voice --prefill-ms-per-token 8 --decode-ms-per-token 60 \
 *     --out-dir reports/physical-agent-profile --label 00-baseline-mac --serve-arg=--low-memory --tool-profile compact
 *   node scripts/profile-serve.mjs --workload voice --model-url http://127.0.0.1:8080/v1 --watch-pid "$(pgrep llama-server)" \
 *     --warmup-minutes 2 --out-dir reports/physical-agent-profile --label 10-board --serve-arg=--profile --serve-arg=device
 *   node scripts/profile-serve.mjs --slice reports/physical-agent-profile/slice.jsonl
 *
 * `--slice <file>` starts no owner: it reads the log `scripts/device-slice.mjs` writes on a board, one turn a line,
 * and prints each stage's p50 and p95 in ms (transcript, admitted, first delta, first sentence, first speech, done).
 *
 * What makes two runs comparable is recorded with them: the 1-minute load average and core count at the start (a run
 * whose load exceeds half the cores is flagged `noisy`), and the compile cache's state per iteration (the first gets a
 * fresh `NODE_COMPILE_CACHE`, `cold`; the rest reuse it, `warm`; `--compile-cache off` turns it off). `--unit-flags`
 * runs the owner with the `NODE_OPTIONS` and `UV_THREADPOOL_SIZE` a low-memory service unit sets. `--gc` has the owner
 * collect twice once idle (a preload, `scripts/profile/gc-preload.mjs`, answers `SIGUSR2`) and records RSS, the heap
 * and, on Linux, `/proc/<pid>/smaps_rollup` after it. `--executable` and `--client` profile an installed release
 * tree instead of this checkout's build. `--machine <label>` names what ran it in the report (`docker-arm64`, a board's
 * model; default the platform), as `scripts/profile-linux.sh` does. `--plugins-on <id,id>` and `--plugins-off <id,id>`
 * enable and disable those plugins before the owner starts, and `--turns <n>` runs only the first n turns of the workload: the capability ledger uses
 * both to see what one plugin adds.
 */
import { execFile, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { availableParallelism, homedir, loadavg, tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const gcPreload = join(root, "scripts", "profile", "gc-preload.mjs");

/**
 * What a low-memory service unit sets for the owner (`apps/cli/src/features/service/unit.ts`, which `--profile device`
 * implies): `--unit-flags` runs the profiled owner under the same, so its heap is capped as a device's is.
 */
export const UNIT_FLAGS = Object.freeze({
  nodeOptions: ["--max-old-space-size=192", "--max-semi-space-size=2"],
  env: { UV_THREADPOOL_SIZE: "2", MALLOC_ARENA_MAX: "2" },
});

/** The method a report's figures were taken by; a report under another method is not compared with it. */
export const PROFILE_METHOD = "tier0-v2";

const WORKLOAD_PROMPTS = [
  "Say hello in one word.",
  "What is two plus two?",
  "[tool:reminders.list] List my reminders.",
  "Confirm you can hear me.",
  "[tool:todos.list] List my to-dos.",
  "Summarize our chat in one sentence.",
  "[tool:search:schedules] Find schedule tools.",
  "[tool:reminders.list] Check reminders again.",
  "[tool:search:pdf] Find PDF tools.",
  "Final check: reply ok.",
];

/** Short spoken requests: what a voice turn sends. */
const VOICE_PROMPTS = [
  "Hi, are you there?",
  "What time is it?",
  "[tool:reminders.list] Do I have any reminders?",
  "Tell me a short fact about the moon.",
  "[tool:todos.list] What's on my to-do list?",
  "Thanks. How are you today?",
  "Say that again, shorter.",
  "What should I cook tonight?",
];

/** The stub's spoken answer: three sentences, streamed a word at a time. */
const VOICE_REPLY = "Sure, I can help with that. Here is a short answer for you. Let me know if you want more.";

function parseArgs(argv) {
  const options = {
    label: "run",
    baseline: undefined,
    runtime: "node",
    iterations: 5,
    serveArgs: [],
    env: {},
    toolProfile: undefined,
    promptPreset: undefined,
    outDir: join(root, "reports", "low-memory-profile"),
    workload: "default",
    prefillMsPerToken: 0,
    decodeMsPerToken: 0,
    heapSnapshot: false,
    slice: undefined,
    modelUrl: undefined,
    model: undefined,
    warmupMinutes: 0,
    watchPids: [],
    unitFlags: false,
    gc: false,
    compileCache: "on",
    machine: undefined,
    turns: undefined,
    pluginsOff: [],
    pluginsOn: [],
    executable: join(root, "apps", "cli", "dist", "executable.mjs"),
    client: join(root, "packages", "client", "dist", "node.mjs"),
  };
  const number = (value) => Math.max(0, Number.parseFloat(value ?? "0") || 0);
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--label") options.label = argv[++i] ?? options.label;
    else if (arg === "--baseline") options.baseline = argv[++i];
    else if (arg === "--runtime") options.runtime = argv[++i] ?? "node";
    else if (arg === "--iterations") options.iterations = Math.max(1, Number.parseInt(argv[++i] ?? "5", 10) || 5);
    else if (arg === "--tool-profile") options.toolProfile = argv[++i];
    else if (arg === "--prompt-preset") options.promptPreset = argv[++i];
    else if (arg === "--out-dir") options.outDir = resolve(argv[++i] ?? options.outDir);
    else if (arg === "--workload") options.workload = argv[++i] === "voice" ? "voice" : "default";
    else if (arg === "--prefill-ms-per-token") options.prefillMsPerToken = number(argv[++i]);
    else if (arg === "--decode-ms-per-token") options.decodeMsPerToken = number(argv[++i]);
    else if (arg === "--heap-snapshot") options.heapSnapshot = true;
    else if (arg === "--unit-flags") options.unitFlags = true;
    else if (arg === "--gc") options.gc = true;
    else if (arg === "--compile-cache") {
      const value = argv[++i];
      if (value !== "on" && value !== "off") throw new Error("--compile-cache takes on or off");
      options.compileCache = value;
    } else if (arg === "--machine") options.machine = argv[++i];
    else if (arg === "--turns") options.turns = Math.max(1, Number.parseInt(argv[++i] ?? "", 10) || 1);
    else if (arg === "--plugins-on")
      options.pluginsOn.push(
        ...(argv[++i] ?? "")
          .split(",")
          .map((id) => id.trim())
          .filter(Boolean),
      );
    else if (arg === "--plugins-off")
      options.pluginsOff.push(
        ...(argv[++i] ?? "")
          .split(",")
          .map((id) => id.trim())
          .filter(Boolean),
      );
    else if (arg === "--executable") options.executable = resolve(argv[++i] ?? "");
    else if (arg === "--client") options.client = resolve(argv[++i] ?? "");
    else if (arg === "--slice") options.slice = resolve(argv[++i] ?? "");
    else if (arg === "--model-url") options.modelUrl = argv[++i];
    else if (arg === "--model") options.model = argv[++i];
    else if (arg === "--warmup-minutes") options.warmupMinutes = number(argv[++i]);
    else if (arg === "--watch-pid") {
      const pid = Number.parseInt(argv[++i] ?? "", 10);
      if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error("--watch-pid takes a process id");
      options.watchPids.push(pid);
    } else if (arg === "--serve-arg") options.serveArgs.push(argv[++i] ?? "");
    else if (arg.startsWith("--serve-arg=")) options.serveArgs.push(arg.slice("--serve-arg=".length));
    else if (arg === "--env") {
      const pair = argv[++i] ?? "";
      const eq = pair.indexOf("=");
      if (eq > 0) options.env[pair.slice(0, eq)] = pair.slice(eq + 1);
    } else if (arg.startsWith("--env=")) {
      const pair = arg.slice("--env=".length);
      const eq = pair.indexOf("=");
      if (eq > 0) options.env[pair.slice(0, eq)] = pair.slice(eq + 1);
    }
  }
  if (options.modelUrl !== undefined && (options.prefillMsPerToken > 0 || options.decodeMsPerToken > 0)) {
    throw new Error("--prefill-ms-per-token and --decode-ms-per-token slow the stub: with --model-url the server sets the pace");
  }
  if ((options.heapSnapshot || options.gc) && options.runtime !== "node") {
    throw new Error("--heap-snapshot and --gc need --runtime node: they preload a Node module into the owner");
  }
  return options;
}

function sse(chunks) {
  return `${chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("")}data: [DONE]\n\n`;
}

function textReplyChunks(content, promptTokens) {
  return sse([
    {
      id: "chatcmpl-profile",
      object: "chat.completion.chunk",
      created: 1,
      model: "stub-edge",
      choices: [{ index: 0, delta: { role: "assistant", content }, finish_reason: null }],
    },
    {
      id: "chatcmpl-profile",
      object: "chat.completion.chunk",
      created: 1,
      model: "stub-edge",
      choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
      usage: { prompt_tokens: promptTokens, completion_tokens: 4, total_tokens: promptTokens + 4 },
    },
  ]);
}

function toolCallReplyChunks(callId, name, args, promptTokens) {
  return sse([
    {
      id: "chatcmpl-profile",
      object: "chat.completion.chunk",
      created: 1,
      model: "stub-edge",
      choices: [
        {
          index: 0,
          delta: {
            role: "assistant",
            tool_calls: [{ index: 0, id: callId, type: "function", function: { name, arguments: JSON.stringify(args) } }],
          },
          finish_reason: null,
        },
      ],
    },
    {
      id: "chatcmpl-profile",
      object: "chat.completion.chunk",
      created: 1,
      model: "stub-edge",
      choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }],
      usage: { prompt_tokens: promptTokens, completion_tokens: 12, total_tokens: promptTokens + 12 },
    },
  ]);
}

function lastMessageText(messages) {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i];
    if (msg?.role === "user") {
      if (typeof msg.content === "string") return msg.content;
      if (Array.isArray(msg.content)) {
        return msg.content.map((p) => (typeof p?.text === "string" ? p.text : "")).join(" ");
      }
    }
  }
  return "";
}

/** Words of `text` as stream chunks, keeping each word's trailing space. */
function wordChunks(text) {
  return text.match(/\S+\s*/g) ?? [text];
}

function commonPrefixLength(a, b) {
  const max = Math.min(a.length, b.length);
  let i = 0;
  while (i < max && a.charCodeAt(i) === b.charCodeAt(i)) i += 1;
  return i;
}

const sleep = (ms) => (ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve());

async function startStubServer(options) {
  const stats = {
    requests: 0,
    /** One entry per completion request: when, how big, and how much a prefix cache would have reused. */
    calls: [],
    firstTurnTools: undefined,
    firstTurnToolSchemaBytes: undefined,
    firstTurnPromptBytes: undefined,
    firstTurnEstimatedTokens: undefined,
  };
  let callCounter = 0;
  /** The previous request's tools + messages, serialised: what a single-slot KV cache holds. */
  let cachedPrompt = "";

  const server = createServer(async (req, res) => {
    try {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const raw = Buffer.concat(chunks).toString("utf8");

      if (req.method === "GET" && req.url?.endsWith("/models")) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ object: "list", data: [{ id: "stub-edge", object: "model", context_length: 32768 }] }));
        return;
      }

      if (req.method === "POST" && req.url?.endsWith("/chat/completions")) {
        stats.requests += 1;
        const body = JSON.parse(raw || "{}");
        const promptBytes = Buffer.byteLength(raw, "utf8");
        const estimatedTokens = Math.max(16, Math.round(promptBytes / 4));
        const tools = Array.isArray(body.tools) ? body.tools : [];
        if (stats.firstTurnTools === undefined && tools.length > 0) {
          stats.firstTurnTools = tools.length;
          stats.firstTurnToolSchemaBytes = Buffer.byteLength(JSON.stringify(tools), "utf8");
          stats.firstTurnPromptBytes = promptBytes;
          stats.firstTurnEstimatedTokens = estimatedTokens;
        }

        const messages = Array.isArray(body.messages) ? body.messages : [];
        const prompt = JSON.stringify(tools) + JSON.stringify(messages);
        const reused = commonPrefixLength(cachedPrompt, prompt);
        cachedPrompt = prompt;
        const promptTokens = Math.max(1, Math.round(prompt.length / 4));
        const cachedTokens = Math.round(reused / 4);
        stats.calls.push({ at: performance.now(), promptTokens, cachedTokens });
        const last = messages[messages.length - 1];
        const userText = lastMessageText(messages);
        const toolNames = new Set(tools.map((t) => t?.function?.name).filter(Boolean));

        let payload;
        if (last?.role !== "tool") {
          if (userText.includes("[tool:reminders.list]") && toolNames.has("reminders_list")) {
            callCounter += 1;
            payload = toolCallReplyChunks(`call_${callCounter}`, "reminders_list", {}, estimatedTokens);
          } else if (userText.includes("[tool:todos.list]") && toolNames.has("todos_list")) {
            callCounter += 1;
            payload = toolCallReplyChunks(`call_${callCounter}`, "todos_list", {}, estimatedTokens);
          } else if (userText.includes("[tool:search:schedules]") && toolNames.has("tools_search")) {
            callCounter += 1;
            payload = toolCallReplyChunks(`call_${callCounter}`, "tools_search", { query: "schedules" }, estimatedTokens);
          } else if (userText.includes("[tool:search:pdf]") && toolNames.has("tools_search")) {
            callCounter += 1;
            payload = toolCallReplyChunks(`call_${callCounter}`, "tools_search", { query: "pdf" }, estimatedTokens);
          } else if (options.workload === "voice") {
            payload = VOICE_REPLY;
          } else {
            payload = textReplyChunks("Acknowledged.", estimatedTokens);
          }
        } else {
          payload = options.workload === "voice" ? VOICE_REPLY : textReplyChunks("Done.", estimatedTokens);
        }

        // Prefill is charged only for what the cache could not reuse.
        await sleep((promptTokens - cachedTokens) * options.prefillMsPerToken);
        res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
        if (payload === VOICE_REPLY) {
          const words = wordChunks(VOICE_REPLY);
          for (const word of words) {
            await sleep(options.decodeMsPerToken);
            res.write(
              `data: ${JSON.stringify({ id: "chatcmpl-profile", object: "chat.completion.chunk", created: 1, model: "stub-edge", choices: [{ index: 0, delta: { role: "assistant", content: word }, finish_reason: null }] })}\n\n`,
            );
          }
          res.end(
            `data: ${JSON.stringify({ id: "chatcmpl-profile", object: "chat.completion.chunk", created: 1, model: "stub-edge", choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: promptTokens, completion_tokens: words.length, total_tokens: promptTokens + words.length } })}\n\ndata: [DONE]\n\n`,
          );
        } else {
          await sleep(options.decodeMsPerToken * 4);
          res.end(payload);
        }
        return;
      }

      res.writeHead(404);
      res.end("not found");
    } catch {
      if (!res.headersSent) {
        res.writeHead(500);
        res.end("stub error");
      } else {
        res.destroy();
      }
    }
  });

  await new Promise((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    stats,
    close: () => new Promise((resolveClose) => server.close(() => resolveClose())),
  };
}

async function sampleProcess(pid) {
  if (process.platform === "linux") {
    try {
      const status = readFileSync(`/proc/${pid}/status`, "utf8");
      const rssKb = Number(/VmRSS:\s+(\d+)\s+kB/.exec(status)?.[1] ?? 0);
      const threads = Number(/Threads:\s+(\d+)/.exec(status)?.[1] ?? 0);
      return { rssMb: rssKb / 1024, threads };
    } catch {
      return undefined;
    }
  }
  try {
    const [rssRes, threadsRes] = await Promise.all([
      execFileAsync("ps", ["-o", "rss=", "-p", String(pid)], { encoding: "utf8" }),
      execFileAsync("ps", ["-M", "-p", String(pid)], { encoding: "utf8" }).catch(() => ({ stdout: "" })),
    ]);
    const rssKb = Number.parseInt(rssRes.stdout.trim(), 10);
    if (!Number.isFinite(rssKb)) return undefined;
    const threads = threadsRes.stdout ? Math.max(1, threadsRes.stdout.trim().split("\n").length - 1) : 1;
    return { rssMb: rssKb / 1024, threads };
  } catch {
    return undefined;
  }
}

/** `/proc/<pid>/smaps_rollup`'s `Name: <n> kB` lines as `{ Name: kB }`. */
export function parseSmapsRollup(text) {
  const fields = {};
  for (const line of text.split("\n")) {
    const match = /^(\w+):\s+(\d+)\s+kB$/.exec(line.trim());
    if (match !== null) fields[match[1]] = Number(match[2]);
  }
  return fields;
}

/**
 * The owner's memory as Linux accounts it: RSS, its proportional share (`Pss`, shared pages divided among the
 * processes mapping them) split into anonymous and file-backed, private dirty pages and swap, in MB. Null elsewhere.
 */
export function smapsRollupSummary(fields) {
  if (fields.Rss === undefined) return null;
  const mb = (kb) => (kb === undefined ? null : round(kb / 1024));
  return {
    rssMb: mb(fields.Rss),
    pssMb: mb(fields.Pss),
    pssAnonMb: mb(fields.Pss_Anon),
    pssFileMb: mb(fields.Pss_File),
    anonymousMb: mb(fields.Anonymous),
    privateDirtyMb: mb(fields.Private_Dirty),
    swapMb: mb(fields.Swap),
  };
}

/** `/proc/<pid>/smaps` as one entry per mapping: its address range, permissions, path (or `""`) and sizes in kB. */
export function parseSmaps(text) {
  const mappings = [];
  let current;
  for (const line of text.split("\n")) {
    const header = /^([0-9a-f]+)-([0-9a-f]+)\s+(\S{4})\s+\S+\s+\S+\s+\d+\s*(.*)$/.exec(line);
    if (header !== null) {
      current = {
        start: BigInt(`0x${header[1]}`),
        end: BigInt(`0x${header[2]}`),
        perms: header[3],
        path: header[4].trim(),
        sizeKb: 0,
        rssKb: 0,
        pssKb: 0,
      };
      mappings.push(current);
      continue;
    }
    const field = /^(Size|Rss|Pss):\s+(\d+)\s+kB$/.exec(line.trim());
    if (field !== null && current !== undefined) current[`${field[1].toLowerCase()}Kb`] = Number(field[2]);
  }
  return mappings;
}

const MIB = 1024n * 1024n;
/** glibc reserves each extra malloc arena as a 64 MiB-aligned region of 64 MiB, committed from its start. */
const ARENA_BYTES = 64n * MIB;
/** A thread stack's guard: a page on x64, up to 64 KiB on arm64. A larger no-access mapping is a reservation. */
const THREAD_GUARD_BYTES = 64n * 1024n;
/** V8 allocates its heap in 256 KiB-aligned pages. */
const V8_PAGE_BYTES = 256n * 1024n;

/**
 * What each mapping is, by what smaps says about it. Named mappings by name: the `node` binary (`executable`'s
 * basename), each `.node` add-on, other shared libraries, other files, the main arena (`[heap]`) and the main stack.
 * Anonymous mappings by shape, which is a heuristic: executable ones are V8's generated code; a readable and writable
 * one of 1 to 16 MiB right after a no-access guard of at most 64 KiB is a thread's stack; one starting a 64 MiB-aligned region that the
 * next no-access mapping completes is a malloc arena; one aligned to and sized in 256 KiB is a V8 heap page; the rest
 * is other anonymous memory.
 */
export function mappingKind(mapping, previous, next, executable) {
  const { path, perms } = mapping;
  if (path !== "") {
    const base = path.split("/").at(-1) ?? path;
    if (base === executable) return "node binary";
    if (base.endsWith(".node")) return `add-on ${base}`;
    if (/\.so(\.|$)/.test(base)) return "shared libraries";
    if (path === "[heap]") return "malloc main arena ([heap])";
    if (path === "[stack]") return "main thread stack";
    if (path.startsWith("[")) return "kernel ([vdso], [vvar])";
    return "other files";
  }
  if (perms.includes("x")) return "V8 code (anonymous, executable)";
  const size = mapping.end - mapping.start;
  if (
    perms.startsWith("rw") &&
    previous?.path === "" &&
    previous.perms.startsWith("---") &&
    previous.end === mapping.start &&
    previous.end - previous.start <= THREAD_GUARD_BYTES &&
    size >= MIB &&
    size <= 16n * MIB
  )
    return "thread stacks";
  if (
    perms.startsWith("rw") &&
    mapping.start % ARENA_BYTES === 0n &&
    next?.path === "" &&
    next.perms.startsWith("---") &&
    next.start === mapping.end &&
    next.end - mapping.start === ARENA_BYTES
  )
    return "malloc arenas";
  if (mapping.start % V8_PAGE_BYTES === 0n && size % V8_PAGE_BYTES === 0n) return "V8 heap pages (anonymous, 256 KiB)";
  return "anonymous, other";
}

/** smaps grouped by `mappingKind`, largest RSS first, in MB, with each group's count of resident mappings. */
export function rssByMapping(mappings, executable = "node") {
  const groups = new Map();
  mappings.forEach((mapping, index) => {
    // A guard page or an untouched reservation holds nothing.
    if (mapping.rssKb === 0) return;
    const kind = mappingKind(mapping, mappings[index - 1], mappings[index + 1], executable);
    const group = groups.get(kind) ?? { kind, mappings: 0, rssKb: 0, pssKb: 0 };
    group.mappings += 1;
    group.rssKb += mapping.rssKb;
    group.pssKb += mapping.pssKb;
    groups.set(kind, group);
  });
  return [...groups.values()]
    .sort((a, b) => b.rssKb - a.rssKb)
    .map(({ kind, mappings: count, rssKb, pssKb }) => ({ kind, mappings: count, rssMb: round(rssKb / 1024), pssMb: round(pssKb / 1024) }));
}

function smapsRollupOf(pid) {
  if (process.platform !== "linux") return null;
  try {
    return smapsRollupSummary(parseSmapsRollup(readFileSync(`/proc/${pid}/smaps_rollup`, "utf8")));
  } catch {
    return null;
  }
}

/** CPU frequency and, on a Raspberry Pi, the throttle flags: a throttled run is not comparable with a cool one. */
function thermalSample() {
  if (process.platform !== "linux") return null;
  let cpuMhz = null;
  try {
    cpuMhz = Math.round(Number(readFileSync("/sys/devices/system/cpu/cpu0/cpufreq/scaling_cur_freq", "utf8").trim()) / 1000);
  } catch {
    // No cpufreq on this machine.
  }
  const throttled = spawnSync("vcgencmd", ["get_throttled"], { encoding: "utf8" });
  return {
    cpuMhz,
    throttled: throttled.status === 0 ? (/throttled=(0x[0-9a-f]+)/i.exec(throttled.stdout)?.[1] ?? null) : null,
  };
}

/**
 * A `file:` URL's path, whichever system named it: a profile taken on Linux can be read on Windows and the other way
 * round, so a drive-letter or UNC URL is read as a Windows path and any other as a POSIX one, not by this machine.
 */
export function pathOfFileUrl(url) {
  return fileURLToPath(url, { windows: /^file:\/\/(?:\/[A-Za-z](?::|%3A)|[^/])/i.test(url) });
}

/** Where `url` (a module's, as V8 names its script) belongs: its npm package, its workspace package, or Node's own. */
const packageNames = new Map();
export function packageOfScript(url) {
  if (url.startsWith("node:")) return "node (built-in)";
  // Windows paths are compared with forward slashes, as the checks below spell them.
  const path = (url.startsWith("file://") ? pathOfFileUrl(url) : url).replaceAll("\\", "/");
  const modules = path.lastIndexOf("/node_modules/");
  if (modules >= 0) {
    const [first, second] = path.slice(modules + "/node_modules/".length).split("/");
    return first?.startsWith("@") ? `${first}/${second}` : (first ?? "(other)");
  }
  if (!path.startsWith(`${root.replaceAll("\\", "/")}/`)) return "(other)";
  // A workspace package: the name in the nearest package.json above it.
  for (let directory = dirname(resolve(path)); directory.startsWith(root); directory = dirname(directory)) {
    if (packageNames.has(directory)) return packageNames.get(directory);
    const manifest = join(directory, "package.json");
    if (existsSync(manifest)) {
      const name = JSON.parse(readFileSync(manifest, "utf8")).name ?? relative(root, directory);
      packageNames.set(directory, name);
      return name;
    }
  }
  return "(other)";
}

/**
 * A heap snapshot's nodes and edges, read in place: each node by its offset in `nodes`, with its type, name and self
 * size, and the node its named internal or property edge leads to.
 */
function snapshotGraph(snapshot) {
  const { node_fields: fields, node_types: types, edge_fields: edgeFields, edge_types: edgeTypes } = snapshot.snapshot.meta;
  const width = fields.length;
  const edgeWidth = edgeFields.length;
  const typeAt = fields.indexOf("type");
  const nameAt = fields.indexOf("name");
  const sizeAt = fields.indexOf("self_size");
  const countAt = fields.indexOf("edge_count");
  const typeNames = types[typeAt];
  const edgeTypeNames = edgeTypes[edgeFields.indexOf("type")];
  const edgeNameAt = edgeFields.indexOf("name_or_index");
  const edgeToAt = edgeFields.indexOf("to_node");
  const { nodes, edges, strings } = snapshot;
  const firstEdge = new Map();
  for (let node = 0, edge = 0; node < nodes.length; node += width) {
    firstEdge.set(node, edge);
    edge += nodes[node + countAt] * edgeWidth;
  }
  return {
    width,
    count: nodes.length,
    typeOf: (node) => typeNames[nodes[node + typeAt]],
    nameOf: (node) => strings[nodes[node + nameAt]],
    sizeOf: (node) => nodes[node + sizeAt],
    /** `node`'s edge called `name` (a property or internal one), as the node it leads to. */
    edgeTo: (node, name) => {
      const start = firstEdge.get(node);
      for (let edge = start; edge < start + nodes[node + countAt] * edgeWidth; edge += edgeWidth) {
        const kind = edgeTypeNames[edges[edge]];
        if ((kind === "internal" || kind === "property") && strings[edges[edge + edgeNameAt]] === name) return edges[edge + edgeToAt];
      }
      return undefined;
    },
  };
}

/** A script node's name, as V8 gives it: `node:` and `file://` URLs for ES modules, a path for CommonJS. */
const isModuleScript = (name) => /^(node:|file:\/\/|\/|[A-Za-z]:\\)/.test(name);

/**
 * The heap's code by package: each module's script (its source and line ends), and each function's shared info,
 * bytecode and closures, by the script they belong to; the 15 largest. Objects a package made are not counted.
 */
function codeByPackage(graph) {
  const bytes = new Map();
  const add = (pkg, size) => bytes.set(pkg, (bytes.get(pkg) ?? 0) + size);
  const scripts = new Map();
  for (let node = 0; node < graph.count; node += graph.width) {
    if (graph.typeOf(node) !== "code") continue;
    const name = graph.nameOf(node);
    if (!isModuleScript(name)) continue;
    const source = graph.edgeTo(node, "source");
    if (source === undefined) continue;
    const pkg = packageOfScript(name);
    scripts.set(node, pkg);
    const lineEnds = graph.edgeTo(node, "line_ends");
    add(pkg, graph.sizeOf(node) + graph.sizeOf(source) + (lineEnds === undefined ? 0 : graph.sizeOf(lineEnds)));
  }
  const functions = new Map();
  for (let node = 0; node < graph.count; node += graph.width) {
    if (graph.typeOf(node) !== "code") continue;
    const script = graph.edgeTo(node, "script");
    const pkg = script === undefined ? undefined : scripts.get(script);
    if (pkg === undefined) continue;
    functions.set(node, pkg);
    const data = graph.edgeTo(node, "function_data");
    add(pkg, graph.sizeOf(node) + (data === undefined ? 0 : graph.sizeOf(data)));
  }
  for (let node = 0; node < graph.count; node += graph.width) {
    if (graph.typeOf(node) !== "closure") continue;
    const shared = graph.edgeTo(node, "shared");
    const pkg = shared === undefined ? undefined : functions.get(shared);
    if (pkg !== undefined) add(pkg, graph.sizeOf(node));
  }
  return [...bytes.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 15)
    .map(([pkg, size]) => ({ package: pkg, mb: round(size / (1024 * 1024)) }));
}

const STRING_TYPES = new Set(["string", "concatenated string", "sliced string"]);
const MB = 1024 * 1024;

/** A module's length in characters on disk, from its V8 script name; undefined when it cannot be read. */
function charactersOnDisk(name) {
  if (name.startsWith("node:")) return undefined;
  try {
    return readFileSync(name.startsWith("file://") ? fileURLToPath(name) : name, "utf8").length;
  } catch {
    return undefined;
  }
}

/**
 * Where the heap's strings are. Each module script's source string is attributed to its package, with the module's
 * characters on disk (`charactersOf(name)`, undefined when it cannot be read) and the excess V8 pays for storing it two
 * bytes a character, which it does when the text holds one character outside Latin-1: a source string whose heap size
 * is at least twice its characters is two-byte, and its excess is one byte a character. Every other string is counted
 * by size class, and the 20 largest are listed with a short preview.
 */
export function stringAttribution(
  snapshot,
  { charactersOf = charactersOnDisk, packageOf = packageOfScript, graph = snapshotGraph(snapshot) } = {},
) {
  const sources = new Set();
  const byPackage = new Map();
  let sourceBytes = 0;
  let twoByteScripts = 0;
  let twoByteExcess = 0;
  for (let node = 0; node < graph.count; node += graph.width) {
    if (graph.typeOf(node) !== "code") continue;
    const name = graph.nameOf(node);
    if (!isModuleScript(name)) continue;
    const source = graph.edgeTo(node, "source");
    if (source === undefined || !STRING_TYPES.has(graph.typeOf(source)) || sources.has(source)) continue;
    sources.add(source);
    const pkg = packageOf(name);
    const size = graph.sizeOf(source);
    const characters = charactersOf(name);
    const twoByte = characters !== undefined && characters > 0 && size >= characters * 2;
    const excess = twoByte ? characters : 0;
    const entry = byPackage.get(pkg) ?? {
      package: pkg,
      scripts: 0,
      heapBytes: 0,
      diskCharacters: 0,
      unread: 0,
      twoByteScripts: 0,
      twoByteExcessBytes: 0,
    };
    entry.scripts += 1;
    entry.heapBytes += size;
    if (characters === undefined) entry.unread += 1;
    else entry.diskCharacters += characters;
    if (twoByte) {
      entry.twoByteScripts += 1;
      twoByteScripts += 1;
    }
    entry.twoByteExcessBytes += excess;
    twoByteExcess += excess;
    sourceBytes += size;
    byPackage.set(pkg, entry);
  }
  const classes = [
    { label: "under 1 KB", below: 1024, count: 0, bytes: 0 },
    { label: "1 KB to 16 KB", below: 16 * 1024, count: 0, bytes: 0 },
    { label: "16 KB or more", below: Number.POSITIVE_INFINITY, count: 0, bytes: 0 },
  ];
  let allBytes = 0;
  let otherCount = 0;
  let otherBytes = 0;
  const largest = [];
  for (let node = 0; node < graph.count; node += graph.width) {
    if (!STRING_TYPES.has(graph.typeOf(node))) continue;
    const size = graph.sizeOf(node);
    allBytes += size;
    if (sources.has(node)) continue;
    otherCount += 1;
    otherBytes += size;
    const sizeClass = classes.find((candidate) => size < candidate.below);
    sizeClass.count += 1;
    sizeClass.bytes += size;
    largest.push(node);
    if (largest.length > 200) {
      largest.sort((a, b) => graph.sizeOf(b) - graph.sizeOf(a));
      largest.length = 20;
    }
  }
  largest.sort((a, b) => graph.sizeOf(b) - graph.sizeOf(a));
  return {
    allMb: round(allBytes / MB),
    source: {
      scripts: sources.size,
      mb: round(sourceBytes / MB),
      twoByteScripts,
      twoByteExcessMb: round(twoByteExcess / MB),
      byPackage: [...byPackage.values()]
        .sort((a, b) => b.heapBytes - a.heapBytes)
        .map((entry) => ({
          package: entry.package,
          scripts: entry.scripts,
          heapMb: round(entry.heapBytes / MB),
          diskCharactersMb: round(entry.diskCharacters / MB),
          unreadScripts: entry.unread,
          twoByteScripts: entry.twoByteScripts,
          twoByteExcessMb: round(entry.twoByteExcessBytes / MB),
        })),
    },
    other: {
      count: otherCount,
      mb: round(otherBytes / MB),
      bySize: classes.map(({ label, count, bytes }) => ({ size: label, count, mb: round(bytes / MB) })),
      largest: largest.slice(0, 20).map((node) => ({
        type: graph.typeOf(node),
        kb: round(graph.sizeOf(node) / 1024),
        // A report is committed: this machine's folders are not named in it.
        preview: graph.nameOf(node).replaceAll(root, "<repo>").replaceAll(homedir(), "~").slice(0, 60),
      })),
    },
  };
}

/**
 * Asks the owner's preload (`scripts/profile/gc-preload.mjs`) for `action` and waits for the file it writes, parsed as
 * JSON; undefined if none comes within a minute.
 */
async function requestOfOwner(pid, control, action, out) {
  writeFileSync(join(control, "request.json"), JSON.stringify({ action, out }));
  process.kill(pid, "SIGUSR2");
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (existsSync(out)) return JSON.parse(readFileSync(out, "utf8"));
    await sleep(100);
  }
  return undefined;
}

/**
 * The owner's heap, by constructor: the 15 largest groups by self (shallow) size; its code by package; and its strings
 * (`strings`: module source by package with the two-byte excess, the rest by size class).
 */
async function heapSnapshotSummary(pid, control, directory) {
  const path = join(directory, `owner-${pid}.heapsnapshot`);
  const snapshot = await requestOfOwner(pid, control, "snapshot", path);
  if (snapshot === undefined) return null;
  const { node_fields: fields, node_types: types } = snapshot.snapshot.meta;
  const width = fields.length;
  const typeAt = fields.indexOf("type");
  const nameAt = fields.indexOf("name");
  const sizeAt = fields.indexOf("self_size");
  const typeNames = types[typeAt];
  const groups = new Map();
  for (let i = 0; i < snapshot.nodes.length; i += width) {
    const type = typeNames[snapshot.nodes[i + typeAt]];
    const name = type === "object" || type === "native" ? snapshot.strings[snapshot.nodes[i + nameAt]] : `(${type})`;
    groups.set(name, (groups.get(name) ?? 0) + snapshot.nodes[i + sizeAt]);
  }
  const top = [...groups.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 15)
    .map(([name, bytes]) => ({ name, mb: round(bytes / (1024 * 1024)) }));
  const graph = snapshotGraph(snapshot);
  // Its name alone: the snapshot is written beside the report, wherever that is.
  return { file: basename(path), top, codeByPackage: codeByPackage(graph), strings: stringAttribution(snapshot, { graph }) };
}

/**
 * The idle owner after two forced collections: RSS, the heap split, and on Linux `smaps_rollup`. This is the figure a
 * memory target is compared with; RSS sampled without it includes garbage not yet collected.
 */
async function collectedSample(pid, control) {
  const stats = await requestOfOwner(pid, control, "gc", join(control, `gc-${Date.now()}.json`));
  if (stats === undefined) return null;
  const sample = await sampleProcess(pid);
  const mb = (bytes) => round(bytes / (1024 * 1024));
  return {
    rssMb: sample === undefined ? null : round(sample.rssMb),
    heapUsedMb: mb(stats.memoryUsage.heapUsed),
    heapTotalMb: mb(stats.memoryUsage.heapTotal),
    externalMb: mb(stats.memoryUsage.external),
    arrayBuffersMb: mb(stats.memoryUsage.arrayBuffers),
    heapLimitMb: mb(stats.heapStatistics.heap_size_limit),
    // What V8 itself says it holds, to set beside the mappings below.
    v8PhysicalMb: mb(stats.heapStatistics.total_physical_size),
    v8MallocedMb: mb(stats.heapStatistics.malloced_memory),
    // Each V8 space's physical size: the heap pages above are these plus what worker isolates and V8's page pool hold.
    v8SpacesMb: Object.fromEntries(
      (stats.heapSpaces ?? [])
        .filter((space) => space.physical_space_size > 0)
        .map((space) => [space.space_name, mb(space.physical_space_size)]),
    ),
    // Worker threads are isolates of their own, outside the figures above; one that has exited leaves its pages
    // resident until V8's memory reducer runs (about ten seconds after the owner goes idle).
    workerThreadsStarted: stats.workerThreads?.started ?? null,
    workerThreadsRunning: stats.workerThreads?.running.length ?? null,
    workerV8PhysicalMb:
      stats.workerThreads === undefined
        ? null
        : mb(stats.workerThreads.running.reduce((sum, worker) => sum + (worker.heapStatistics?.total_physical_size ?? 0), 0)),
    smaps: smapsRollupOf(pid),
    threads: sample?.threads ?? null,
    rssByMapping: rssByMappingOf(pid),
  };
}

/** Linux only: the owner's RSS grouped by what its mappings are. */
function rssByMappingOf(pid) {
  if (process.platform !== "linux") return null;
  try {
    // The owner's own binary: it is started as `node` from PATH, which need not be the profiler's.
    return rssByMapping(parseSmaps(readFileSync(`/proc/${pid}/smaps`, "utf8")), basename(readlinkSync(`/proc/${pid}/exe`)));
  } catch {
    return null;
  }
}

/** The 1-minute load average and core count now; `noisy` when the load exceeds half the cores. */
export function loadState(oneMinute = loadavg()[0], cores = availableParallelism()) {
  return { loadAvg1m: round(oneMinute), cores, noisy: oneMinute > cores / 2 };
}

function runCli(options, args, env) {
  // Setup commands never write the compile cache the owner is timed against.
  const result = spawnSync("node", [options.executable, ...args], {
    cwd: root,
    env: { ...process.env, TAVI_CREDENTIAL_KEYCHAIN: "off", ...env, NODE_DISABLE_COMPILE_CACHE: "1" },
    encoding: "utf8",
  });
  if (result.status !== 0) {
    throw new Error(`CLI failed (${args.join(" ")}): ${result.stderr || result.stdout}`);
  }
  return result.stdout;
}

/** The owner's `tavi doctor` count of database writes, when it reports one. */
async function databaseWritesOf(client) {
  const doctor = await client.request("doctor", {});
  const writes = doctor?.ok ? doctor.result?.runtime?.databaseWrites : undefined;
  return typeof writes === "number" ? writes : undefined;
}

/** Bytes the process has written to storage (`/proc/<pid>/io`, Linux only; worker threads included). */
function writeBytesOf(pid) {
  try {
    const line = readFileSync(`/proc/${pid}/io`, "utf8")
      .split("\n")
      .find((entry) => entry.startsWith("write_bytes:"));
    return line === undefined ? undefined : Number(line.slice("write_bytes:".length).trim());
  } catch {
    return undefined;
  }
}

function fileSizeBytes(path) {
  try {
    return statSync(path).size;
  } catch {
    return 0;
  }
}

function percentile(values, p) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[idx];
}

function round(n, digits = 2) {
  const factor = 10 ** digits;
  return Math.round(n * factor) / factor;
}

/**
 * A real OpenAI-compatible server in the stub's place (`--model-url`): its model is `--model`, else the first its
 * `/models` lists. It keeps no statistics, so the figures only the stub counts are null.
 */
async function remoteModel(options) {
  const baseUrl = options.modelUrl.replace(/\/+$/u, "");
  let model = options.model;
  if (model === undefined) {
    const response = await fetch(`${baseUrl}/models`).catch((error) => {
      throw new Error(`${baseUrl}/models could not be reached: ${error instanceof Error ? error.message : String(error)}`);
    });
    if (!response.ok) throw new Error(`${baseUrl}/models answered HTTP ${response.status}`);
    const listed = await response.json().catch(() => undefined);
    model = listed?.data?.[0]?.id;
    if (typeof model !== "string") throw new Error(`${baseUrl}/models names no model: pass --model <id>`);
  }
  return { baseUrl, model, stats: undefined, close: async () => {} };
}

/** A process's name, as `ps` gives it; undefined once it is gone. */
async function commandOf(pid) {
  const result = await execFileAsync("ps", ["-o", "comm=", "-p", String(pid)], { encoding: "utf8" }).catch(() => undefined);
  const name = result?.stdout.trim();
  return name === undefined || name === "" ? undefined : name;
}

/**
 * Waits for a starting owner: its `runtime/ipc.json`, then a client connected to it. Returns the client and when
 * `ipc.json` appeared (ms after `startTime`, a `performance.now()`); throws with the owner's stderr if it exits first
 * or nothing connects within `timeoutMs`.
 */
export async function waitForOwner(
  owner,
  dataDir,
  connectToOwner,
  { startTime = performance.now(), timeoutMs = 20_000, stderr = () => "" } = {},
) {
  const deadline = Date.now() + timeoutMs;
  let ipcJsonMs;
  while (Date.now() < deadline) {
    if (owner.exitCode !== null || owner.signalCode !== null) {
      throw new Error(`tavi serve exited early (code=${owner.exitCode}, signal=${owner.signalCode}): ${stderr()}`);
    }
    if (existsSync(join(dataDir, "runtime", "ipc.json"))) {
      ipcJsonMs ??= performance.now() - startTime;
      try {
        return { client: await connectToOwner(dataDir), ipcJsonMs };
      } catch {
        // Owner still binding socket.
      }
    }
    await sleep(25);
  }
  throw new Error(`Timed out waiting for tavi serve IPC: ${stderr()}`);
}

/** Stops an owner with SIGTERM, and SIGKILL after `graceMs`; true when it had to be killed. */
export async function stopOwner(owner, graceMs = 3000) {
  if (owner.exitCode !== null || owner.signalCode !== null) return false;
  owner.kill("SIGTERM");
  return await new Promise((settle) => {
    const timer = setTimeout(() => {
      owner.kill("SIGKILL");
      settle(true);
    }, graceMs);
    owner.once("exit", () => {
      clearTimeout(timer);
      settle(false);
    });
  });
}

/**
 * The owner's environment for one iteration: the compile cache in `cacheDirectory` (or off), the service unit's flags
 * with `--unit-flags`, and the preload that answers `--gc` and `--heap-snapshot` through `control`.
 */
export function ownerEnvironment(options, base, { cacheDirectory, control, preload }) {
  const env = { ...base };
  // The unit's flags first, the caller's after: V8 keeps a repeated flag's last value, so `--env NODE_OPTIONS=…` wins.
  const nodeOptions = [];
  if (options.unitFlags) {
    nodeOptions.push(...UNIT_FLAGS.nodeOptions);
    Object.assign(env, UNIT_FLAGS.env);
  }
  nodeOptions.push(base.NODE_OPTIONS ?? "");
  if (preload) {
    nodeOptions.push(`--import=${pathToFileURL(gcPreload).href}`);
    env.TAVI_PROFILE_CONTROL = control;
  }
  if (options.compileCache === "off") {
    env.NODE_DISABLE_COMPILE_CACHE = "1";
    delete env.NODE_COMPILE_CACHE;
  } else {
    env.NODE_COMPILE_CACHE = cacheDirectory;
    delete env.NODE_DISABLE_COMPILE_CACHE;
  }
  const joined = nodeOptions.join(" ").trim();
  if (joined === "") delete env.NODE_OPTIONS;
  else env.NODE_OPTIONS = joined;
  return env;
}

/**
 * One owner, start to stop. `takeSnapshot`: write the heap snapshot in this iteration, after its numbers are
 * collected. `cache`: this iteration's compile cache, `{ state: "cold" | "warm" | "off", directory }`.
 */
async function runIteration(options, connectToOwner, { takeSnapshot, cache }) {
  const workRoot = mkdtempSync(join(tmpdir(), "tavi-profile-"));
  const dataDir = join(workRoot, "data");
  const backupDir = join(workRoot, "backup");
  const control = join(workRoot, "control");
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  mkdirSync(control, { recursive: true, mode: 0o700 });
  // Recorded, not judged: the previous iteration's own work still weighs on the 1-minute average.
  const { loadAvg1m } = loadState();
  const stub = options.modelUrl === undefined ? await startStubServer(options) : await remoteModel(options);
  const thermalStart = thermalSample();
  const childEnv = { ...process.env, TAVI_CREDENTIAL_KEYCHAIN: "off", ...options.env };

  let serveProc;
  let sampler;
  let client;

  try {
    // Configure local stub model offline before starting the owner.
    runCli(options, ["models", "add", "stub", "--base-url", stub.baseUrl, "--local-only", "--data-dir", dataDir], childEnv);
    runCli(
      options,
      ["models", "set-default", "--connection", "stub", "--model", stub.model ?? "stub-edge", "--data-dir", dataDir],
      childEnv,
    );
    if (options.toolProfile !== undefined) {
      runCli(options, ["config", "set", "tools.profile", options.toolProfile, "--data-dir", dataDir], childEnv);
    }
    for (const id of options.pluginsOn) runCli(options, ["plugins", "enable", id, "--data-dir", dataDir], childEnv);
    for (const id of options.pluginsOff) runCli(options, ["plugins", "disable", id, "--data-dir", dataDir], childEnv);
    if (options.promptPreset !== undefined) {
      runCli(options, ["system-prompt", "set", "--preset", options.promptPreset, "--data-dir", dataDir], childEnv);
    }

    const serveEnv = ownerEnvironment(options, childEnv, {
      cacheDirectory: cache.directory,
      control,
      preload: options.gc || takeSnapshot,
    });
    const startTime = performance.now();
    serveProc = spawn(options.runtime, [options.executable, "serve", "--data-dir", dataDir, ...options.serveArgs], {
      cwd: root,
      env: serveEnv,
      stdio: ["ignore", "ignore", "pipe"],
    });
    let stderrBuf = "";
    serveProc.stderr.on("data", (chunk) => {
      stderrBuf += chunk.toString("utf8");
    });

    // Wait for discovery socket + first authenticated IPC connect + doctor.
    const ready = await waitForOwner(serveProc, dataDir, connectToOwner, { startTime, stderr: () => stderrBuf });
    client = ready.client;
    const { ipcJsonMs } = ready;
    const doctorStart = await client.request("doctor", {});
    const coldStartMs = performance.now() - startTime;

    await new Promise((r) => setTimeout(r, 150));
    if (options.warmupMinutes > 0) {
      process.stderr.write(`[profile-serve] warming up for ${options.warmupMinutes} min...\n`);
      await sleep(options.warmupMinutes * 60_000);
    }
    const idleSample = (await sampleProcess(serveProc.pid)) ?? { rssMb: 0, threads: 0 };
    const idleSmaps = smapsRollupOf(serveProc.pid);
    const collected = options.gc ? await collectedSample(serveProc.pid, control) : null;
    // Each watched process's RSS beside the owner's: idle now, and its peak over the turns.
    const watched = await Promise.all(
      options.watchPids.map(async (pid) => {
        const sample = await sampleProcess(pid);
        return { pid, command: (await commandOf(pid)) ?? null, idleRssMb: sample?.rssMb ?? null, peakRssMb: sample?.rssMb ?? null };
      }),
    );
    const idleRuntime = doctorStart?.ok ? doctorStart.result?.runtime : undefined;
    let peakRssMb = idleSample.rssMb;
    let peakThreads = idleSample.threads;
    let sampling = false;

    sampler = setInterval(() => {
      if (sampling) return;
      sampling = true;
      void Promise.all([
        sampleProcess(serveProc.pid).then((sample) => {
          if (sample !== undefined) {
            if (sample.rssMb > peakRssMb) peakRssMb = sample.rssMb;
            if (sample.threads > peakThreads) peakThreads = sample.threads;
          }
        }),
        ...watched.map(async (entry) => {
          const sample = await sampleProcess(entry.pid);
          if (sample !== undefined && sample.rssMb > (entry.peakRssMb ?? 0)) entry.peakRssMb = sample.rssMb;
        }),
      ]).finally(() => {
        sampling = false;
      });
    }, 50);

    const firstDeltaLatencies = [];
    const firstSentenceLatencies = [];
    const totalTurnLatencies = [];
    const callsPerTurn = [];
    const turnWindows = [];
    let taskId;
    const workload = options.workload === "voice" ? VOICE_PROMPTS : WORKLOAD_PROMPTS;
    const prompts = options.turns === undefined ? workload : workload.slice(0, options.turns);

    // Database writes over the turns (requests that changed rows) and, on Linux, the bytes the owner wrote.
    const writesBeforeTurns = await databaseWritesOf(client);
    const bytesBeforeTurns = writeBytesOf(serveProc.pid);
    for (let i = 0; i < prompts.length; i += 1) {
      const prompt = prompts[i];
      const t0 = performance.now();
      const callsBefore = stub.stats?.calls.length;
      let firstDeltaMs;
      let firstSentenceMs;
      let streamed = "";

      await new Promise((resolveTurn, rejectTurn) => {
        let subscription;
        let settled = false;
        let runOpened = false;
        let turnCompleted = false;
        const fail = (err) => {
          if (settled) return;
          settled = true;
          subscription?.close().catch(() => {});
          rejectTurn(err);
        };
        const maybeResolve = () => {
          if (settled || !runOpened || !turnCompleted) return;
          settled = true;
          subscription?.close().catch(() => {});
          resolveTurn();
        };
        client
          .run(
            {
              workspaceId: "default",
              principal: "operator",
              approval: "approve",
              prompt,
              ...(taskId === undefined ? {} : { taskId }),
              operationKey: `profile-turn-${i}`,
            },
            {
              onEvent: (event) => {
                if (event.kind === "text.delta") {
                  if (firstDeltaMs === undefined) firstDeltaMs = performance.now() - t0;
                  streamed += typeof event.text === "string" ? event.text : "";
                  if (firstSentenceMs === undefined && /[.!?](\s|$)/.test(streamed)) firstSentenceMs = performance.now() - t0;
                } else if (event.kind === "task.completed") {
                  turnCompleted = true;
                  maybeResolve();
                } else if (event.kind === "task.failed" || event.kind === "task.stopped") {
                  fail(new Error(`Turn ${i} ended with ${event.kind}`));
                }
              },
              onEnd: (err) => {
                if (!settled && !turnCompleted) {
                  fail(err ?? new Error(`Turn ${i} stream ended before completion`));
                }
              },
            },
          )
          .then((opened) => {
            subscription = opened.subscription;
            if (settled) {
              subscription?.close().catch(() => {});
              return;
            }
            if (!opened.response.ok) {
              fail(new Error(`Turn ${i} rejected: ${JSON.stringify(opened.response)}`));
              return;
            }
            const result = opened.response.result;
            if (result && typeof result === "object" && "taskId" in result && typeof result.taskId === "string") {
              taskId = result.taskId;
            }
            runOpened = true;
            maybeResolve();
          })
          .catch(fail);
      });

      const totalMs = performance.now() - t0;
      firstDeltaLatencies.push(firstDeltaMs ?? totalMs);
      firstSentenceLatencies.push(firstSentenceMs ?? totalMs);
      totalTurnLatencies.push(totalMs);
      if (stub.stats !== undefined) callsPerTurn.push(stub.stats.calls.length - callsBefore);
      turnWindows.push([t0, t0 + totalMs]);
    }
    const turnCount = Math.max(1, prompts.length);
    const writesAfterTurns = await databaseWritesOf(client);
    const bytesAfterTurns = writeBytesOf(serveProc.pid);
    const databaseWritesPerTurn =
      writesBeforeTurns === undefined || writesAfterTurns === undefined ? null : (writesAfterTurns - writesBeforeTurns) / turnCount;
    const writtenKbPerTurn =
      bytesBeforeTurns === undefined || bytesAfterTurns === undefined ? null : (bytesAfterTurns - bytesBeforeTurns) / 1024 / turnCount;
    // Calls outside every turn's window are background work competing for the model.
    const backgroundCalls =
      stub.stats === undefined
        ? null
        : stub.stats.calls.filter(({ at }) => !turnWindows.some(([from, to]) => at >= from && at <= to)).length;
    const later = stub.stats?.calls.slice(1) ?? [];
    const promptTokensTotal = later.reduce((sum, call) => sum + call.promptTokens, 0);
    const cachedTokensTotal = later.reduce((sum, call) => sum + call.cachedTokens, 0);

    // Exercise backup on the live owner.
    runCli(options, ["backup", "--out", backupDir, "--data-dir", dataDir], childEnv);
    const doctorEnd = await client.request("doctor", {});
    await new Promise((r) => setTimeout(r, 150));
    const settledSample = (await sampleProcess(serveProc.pid)) ?? idleSample;
    // Last, so writing the snapshot never inflates this run's peak or latencies.
    if (sampler !== undefined) clearInterval(sampler);
    const heap = takeSnapshot ? await heapSnapshotSummary(serveProc.pid, control, options.outDir) : null;

    const sqliteKb = fileSizeBytes(join(dataDir, "tavi.sqlite")) / 1024;
    const walKb = fileSizeBytes(join(dataDir, "tavi.sqlite-wal")) / 1024;

    return {
      compileCache: cache.state,
      loadAvg1m,
      coldStartMs: round(coldStartMs),
      spawnToIpcJsonMs: round(ipcJsonMs ?? coldStartMs),
      ipcJsonToDoctorMs: round(coldStartMs - (ipcJsonMs ?? coldStartMs)),
      idleRssMb: round(idleSample.rssMb),
      idleSmaps,
      collected,
      collectedRssMb: collected?.rssMb ?? null,
      collectedHeapUsedMb: collected?.heapUsedMb ?? null,
      collectedHeapTotalMb: collected?.heapTotalMb ?? null,
      collectedExternalMb: collected?.externalMb ?? null,
      collectedPssMb: collected?.smaps?.pssMb ?? null,
      collectedAnonymousMb: collected?.smaps?.anonymousMb ?? null,
      peakRssMb: round(peakRssMb),
      settledRssMb: round(settledSample.rssMb),
      idleThreads: idleSample.threads,
      peakThreads,
      turnFirstDeltaP50Ms: round(percentile(firstDeltaLatencies, 50)),
      turnFirstDeltaP95Ms: round(percentile(firstDeltaLatencies, 95)),
      turnFirstSentenceP50Ms: round(percentile(firstSentenceLatencies, 50)),
      turnFirstSentenceP95Ms: round(percentile(firstSentenceLatencies, 95)),
      modelCallsPerTurnP50: stub.stats === undefined ? null : percentile(callsPerTurn, 50),
      backgroundModelCalls: backgroundCalls,
      prefixCacheReusePct:
        stub.stats === undefined ? null : promptTokensTotal === 0 ? 0 : round((cachedTokensTotal / promptTokensTotal) * 100, 1),
      idleHeapUsedMb: idleRuntime?.heapUsedMb ?? 0,
      idleHeapTotalMb: idleRuntime?.heapTotalMb ?? 0,
      idleExternalMb: idleRuntime?.externalMb ?? 0,
      turnTotalP50Ms: round(percentile(totalTurnLatencies, 50)),
      turnTotalP95Ms: round(percentile(totalTurnLatencies, 95)),
      firstTurnTools: stub.stats === undefined ? null : (stub.stats.firstTurnTools ?? 0),
      firstTurnToolSchemaBytes: stub.stats === undefined ? null : (stub.stats.firstTurnToolSchemaBytes ?? 0),
      firstTurnPromptBytes: stub.stats === undefined ? null : (stub.stats.firstTurnPromptBytes ?? 0),
      firstTurnEstimatedTokens: stub.stats === undefined ? null : (stub.stats.firstTurnEstimatedTokens ?? 0),
      llmRequests: stub.stats?.requests ?? null,
      sqliteKb: round(sqliteKb),
      walKb: round(walKb),
      databaseWritesPerTurn: databaseWritesPerTurn === null ? null : round(databaseWritesPerTurn, 1),
      writtenKbPerTurn: writtenKbPerTurn === null ? null : round(writtenKbPerTurn),
      heap,
      watched: watched.map((entry) => ({
        ...entry,
        idleRssMb: entry.idleRssMb === null ? null : round(entry.idleRssMb),
        peakRssMb: entry.peakRssMb === null ? null : round(entry.peakRssMb),
      })),
      thermal: { start: thermalStart, end: thermalSample() },
      doctorRuntime:
        (doctorEnd?.ok ? doctorEnd.result?.runtime : undefined) ?? (doctorStart?.ok ? doctorStart.result?.runtime : undefined) ?? null,
    };
  } finally {
    if (sampler !== undefined) clearInterval(sampler);
    client?.close();
    if (serveProc !== undefined) await stopOwner(serveProc);
    await stub.close();
    rmSync(workRoot, { recursive: true, force: true });
  }
}

/**
 * The medians over `runs`, a figure no run could measure staying null. `coldStartWarmMs` is the median over the runs
 * with a warm compile cache, the start-up figure a target is compared with; `coldStartColdMs` the first, cold one.
 */
export function summarize(runs) {
  const keys = [
    "coldStartMs",
    "spawnToIpcJsonMs",
    "ipcJsonToDoctorMs",
    "idleRssMb",
    "collectedRssMb",
    "collectedHeapUsedMb",
    "collectedHeapTotalMb",
    "collectedExternalMb",
    "collectedPssMb",
    "collectedAnonymousMb",
    "peakRssMb",
    "settledRssMb",
    "idleThreads",
    "peakThreads",
    "turnFirstDeltaP50Ms",
    "turnFirstDeltaP95Ms",
    "turnTotalP50Ms",
    "turnTotalP95Ms",
    "turnFirstSentenceP50Ms",
    "turnFirstSentenceP95Ms",
    "modelCallsPerTurnP50",
    "backgroundModelCalls",
    "prefixCacheReusePct",
    "idleHeapUsedMb",
    "idleHeapTotalMb",
    "idleExternalMb",
    "firstTurnTools",
    "firstTurnToolSchemaBytes",
    "firstTurnPromptBytes",
    "firstTurnEstimatedTokens",
    "sqliteKb",
    "walKb",
    "databaseWritesPerTurn",
    "writtenKbPerTurn",
  ];
  const median = {};
  for (const key of keys) {
    // A figure this platform cannot measure (null) stays null.
    const values = runs.map((r) => r[key]).filter((value) => typeof value === "number");
    median[key] = values.length === 0 ? null : round(percentile(values, 50));
  }
  const startsWith = (state) => runs.filter((run) => run.compileCache === state).map((run) => run.coldStartMs);
  const warm = startsWith("warm");
  const cold = startsWith("cold");
  median.coldStartWarmMs = warm.length === 0 ? null : round(percentile(warm, 50));
  median.coldStartColdMs = cold.length === 0 ? null : round(percentile(cold, 50));
  return median;
}

function formatDelta(current, base, unit = "") {
  // A figure one side could not count (null: a real model server's run has no stub to count it) has no delta.
  if (typeof current !== "number" || typeof base !== "number" || base === 0) return `${current}${unit}`;
  const diff = round(current - base);
  const pct = round(((current - base) / base) * 100, 1);
  const sign = diff > 0 ? "+" : "";
  return `${current}${unit} (${sign}${diff}${unit}, ${sign}${pct}%)`;
}

/** The stages a `device-slice.mjs` line times, in the order a turn reaches them. */
const SLICE_STAGES = ["transcriptMs", "admittedMs", "firstDeltaMs", "firstSentenceMs", "firstSpeechMs", "doneMs"];

/**
 * Each stage's p50 and p95 (nearest rank, ms) over a slice log's turns, and how many turns timed it; a line that is
 * not JSON is skipped, as one cut short by a power loss would be.
 */
function sliceSummary(text) {
  const turns = [];
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    try {
      turns.push(JSON.parse(line));
    } catch {
      // A torn last line.
    }
  }
  const rank = (sorted, share) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(share * sorted.length) - 1))];
  const stages = {};
  for (const stage of SLICE_STAGES) {
    const values = turns
      .map((turn) => turn[stage])
      .filter((value) => typeof value === "number")
      .sort((a, b) => a - b);
    if (values.length > 0) stages[stage] = { turns: values.length, p50: rank(values, 0.5), p95: rank(values, 0.95) };
  }
  return { turns: turns.length, stages };
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.slice !== undefined) {
    const summary = sliceSummary(readFileSync(options.slice, "utf8"));
    const rows = Object.entries(summary.stages).map(([stage, { turns, p50, p95 }]) => `| ${stage} | ${p50} | ${p95} | ${turns} |`);
    process.stdout.write(
      [
        `\n### Slice: ${options.slice} (${summary.turns} turns)`,
        "| Stage | p50 ms | p95 ms | Turns |",
        "| --- | --- | --- | --- |",
        ...rows,
        "",
      ].join("\n"),
    );
    return;
  }
  if (!existsSync(options.executable) || !existsSync(options.client)) {
    throw new Error(`Build outputs missing (${options.executable}, ${options.client}). Run \`pnpm run build\` first.`);
  }
  mkdirSync(options.outDir, { recursive: true });
  const { connectToOwner } = await import(pathToFileURL(options.client).href);

  const load = loadState();
  if (load.noisy) {
    process.stderr.write(
      `[profile-serve] warning: the 1-minute load is ${load.loadAvg1m} on ${load.cores} cores; timings from a busy machine are not comparable (noisy: true)\n`,
    );
  }
  // One fresh cache per profile: the first iteration fills it (cold), the rest read it (warm).
  const cacheDirectory = mkdtempSync(join(tmpdir(), "tavi-profile-cache-"));
  const runs = [];
  try {
    for (let i = 0; i < options.iterations; i += 1) {
      process.stderr.write(`[profile-serve] ${options.label}: iteration ${i + 1}/${options.iterations} (${options.runtime})...\n`);
      const state = options.compileCache === "off" ? "off" : i === 0 ? "cold" : "warm";
      runs.push(
        await runIteration(options, connectToOwner, {
          takeSnapshot: options.heapSnapshot && i === options.iterations - 1,
          cache: { state, directory: cacheDirectory },
        }),
      );
    }
  } finally {
    rmSync(cacheDirectory, { recursive: true, force: true });
  }

  const median = summarize(runs);
  const report = {
    label: options.label,
    method: PROFILE_METHOD,
    recordedAt: new Date().toISOString(),
    platform: `${process.platform}-${process.arch}`,
    // What ran it: `docker-arm64` for a container, a board's model, else the platform. A container is not a board.
    machine: options.machine ?? `${process.platform}-${process.arch}`,
    node: process.versions.node,
    load,
    noisy: load.noisy,
    unitFlags: options.unitFlags,
    // The V8 flags the owner ran with, the unit's and the caller's: a report taken under other flags is another method.
    nodeOptions: [...(options.unitFlags ? UNIT_FLAGS.nodeOptions : []), ...(options.env.NODE_OPTIONS ?? "").split(" ").filter(Boolean)],
    gc: options.gc,
    compileCache: options.compileCache,
    runtime: options.runtime,
    serveArgs: options.serveArgs,
    pluginsOn: options.pluginsOn,
    pluginsOff: options.pluginsOff,
    turns: options.turns ?? null,
    env: options.env,
    // The profile the owner ran with, as its `tavi doctor` said: `--profile device` makes it `voice` without the flag.
    toolProfile:
      runs.find((run) => typeof run.doctorRuntime?.toolProfile === "string")?.doctorRuntime.toolProfile ?? options.toolProfile ?? "full",
    promptPreset: options.promptPreset ?? "default",
    workload: options.workload,
    prefillMsPerToken: options.prefillMsPerToken,
    decodeMsPerToken: options.decodeMsPerToken,
    ...(options.modelUrl === undefined ? {} : { modelUrl: options.modelUrl }),
    warmupMinutes: options.warmupMinutes,
    iterations: options.iterations,
    median,
    runs,
  };

  mkdirSync(options.outDir, { recursive: true });
  const outPath = join(options.outDir, `${options.label}.json`);
  writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`);

  let baseMedian;
  if (options.baseline !== undefined) {
    const basePath = isAbsolute(options.baseline)
      ? options.baseline
      : join(options.outDir, options.baseline.endsWith(".json") ? options.baseline : `${options.baseline}.json`);
    if (existsSync(basePath)) {
      const base = JSON.parse(readFileSync(basePath, "utf8"));
      if (base.method === PROFILE_METHOD) baseMedian = base.median;
      else
        process.stderr.write(
          `[profile-serve] ${options.baseline} was taken by method ${base.method ?? "(none)"}, not ${PROFILE_METHOD}: no deltas are shown\n`,
        );
    }
  }

  const lines = [
    `\n### Profile: \`${options.label}\` (${options.runtime}, ${options.iterations} runs)`,
    `| Metric | Value${baseMedian ? ` (vs ${options.baseline})` : ""} |`,
    "| :--- | :--- |",
    `| Cold start (all / warm cache / cold cache) | ${formatDelta(median.coldStartMs, baseMedian?.coldStartMs, " ms")} / ${median.coldStartWarmMs === null ? "n/a" : formatDelta(median.coldStartWarmMs, baseMedian?.coldStartWarmMs, " ms")} / ${median.coldStartColdMs === null ? "n/a" : `${median.coldStartColdMs} ms`} |`,
    `| Spawn to ipc.json / ipc.json to doctor | ${median.spawnToIpcJsonMs} ms / ${median.ipcJsonToDoctorMs} ms |`,
    `| Idle RSS | ${formatDelta(median.idleRssMb, baseMedian?.idleRssMb, " MB")} |`,
    ...(options.gc
      ? [
          `| Collected RSS / heap used / PSS (Linux) | ${formatDelta(median.collectedRssMb, baseMedian?.collectedRssMb, " MB")} / ${formatDelta(median.collectedHeapUsedMb, baseMedian?.collectedHeapUsedMb, " MB")} / ${median.collectedPssMb ?? "n/a"} MB |`,
        ]
      : []),
    `| Idle heap used / total / external | ${formatDelta(median.idleHeapUsedMb, baseMedian?.idleHeapUsedMb, " MB")} / ${median.idleHeapTotalMb} MB / ${formatDelta(median.idleExternalMb, baseMedian?.idleExternalMb, " MB")} |`,
    `| Peak RSS | ${formatDelta(median.peakRssMb, baseMedian?.peakRssMb, " MB")} |`,
    `| Settled RSS | ${formatDelta(median.settledRssMb, baseMedian?.settledRssMb, " MB")} |`,
    `| Threads (idle / peak) | ${median.idleThreads} / ${median.peakThreads} |`,
    `| Turn first-delta p50 / p95 | ${formatDelta(median.turnFirstDeltaP50Ms, baseMedian?.turnFirstDeltaP50Ms, " ms")} / ${formatDelta(median.turnFirstDeltaP95Ms, baseMedian?.turnFirstDeltaP95Ms, " ms")} |`,
    `| Turn first-sentence p50 / p95 | ${formatDelta(median.turnFirstSentenceP50Ms, baseMedian?.turnFirstSentenceP50Ms, " ms")} / ${formatDelta(median.turnFirstSentenceP95Ms, baseMedian?.turnFirstSentenceP95Ms, " ms")} |`,
    `| Model calls per turn (p50) / background calls | ${median.modelCallsPerTurnP50} / ${median.backgroundModelCalls} |`,
    `| Prompt reused by a prefix cache | ${formatDelta(median.prefixCacheReusePct, baseMedian?.prefixCacheReusePct, "%")} |`,
    `| Turn-1 tools / est. prompt tokens | ${median.firstTurnTools} / ${formatDelta(median.firstTurnEstimatedTokens, baseMedian?.firstTurnEstimatedTokens, " tok")} |`,
    `| SQLite / WAL size | ${median.sqliteKb} KB / ${median.walKb} KB |`,
    `| Database writes per turn / KB written per turn (Linux) | ${formatDelta(median.databaseWritesPerTurn, baseMedian?.databaseWritesPerTurn, "")} / ${median.writtenKbPerTurn ?? "n/a"} |`,
    ...(runs.at(-1)?.watched ?? []).map(
      (entry) =>
        `| Watched ${entry.command ?? "process"} (pid ${entry.pid}) RSS idle / peak | ${entry.idleRssMb ?? "gone"} MB / ${entry.peakRssMb ?? "gone"} MB |`,
    ),
    ...(runs.at(-1)?.collected?.rssByMapping ?? [])
      .slice(0, 8)
      .map((group) => `| RSS in ${group.kind} (${group.mappings} mappings) | ${group.rssMb} MB |`),
    `| Load at start (1 min / cores) | ${load.loadAvg1m} / ${load.cores}${load.noisy ? " (noisy)" : ""} |`,
    `\nSaved: ${relative(root, outPath)}\n`,
  ];
  process.stdout.write(lines.join("\n"));
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
