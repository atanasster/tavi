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
 * snapshot of the idle owner and summarises it by constructor. On Linux each
 * run also records CPU frequency and, on a Raspberry Pi, the throttle flags.
 *
 * Usage:
 *   node scripts/profile-serve.mjs --label 00-baseline
 *   node scripts/profile-serve.mjs --label 01-tier1-low-memory --baseline 00-baseline --serve-arg=--low-memory
 *   node scripts/profile-serve.mjs --runtime bun --label 04-tier6-bun --baseline 00-baseline --serve-arg=--low-memory
 *   node scripts/profile-serve.mjs --workload voice --prefill-ms-per-token 8 --decode-ms-per-token 60 \
 *     --out-dir reports/physical-agent-profile --label 00-baseline-mac --serve-arg=--low-memory --tool-profile compact
 *   node scripts/profile-serve.mjs --slice reports/physical-agent-profile/slice.jsonl
 *
 * `--slice <file>` starts no owner: it reads the log `scripts/device-slice.mjs` writes on a board, one turn a line,
 * and prints each stage's p50 and p95 in ms (transcript, admitted, first delta, first sentence, first speech, done).
 */
import { execFile, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const executable = join(root, "apps", "cli", "dist", "executable.mjs");
const clientNodeEntry = join(root, "packages", "client", "dist", "node.mjs");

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
    iterations: 3,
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
  };
  const number = (value) => Math.max(0, Number.parseFloat(value ?? "0") || 0);
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--label") options.label = argv[++i] ?? options.label;
    else if (arg === "--baseline") options.baseline = argv[++i];
    else if (arg === "--runtime") options.runtime = argv[++i] ?? "node";
    else if (arg === "--iterations") options.iterations = Math.max(1, Number.parseInt(argv[++i] ?? "3", 10) || 3);
    else if (arg === "--tool-profile") options.toolProfile = argv[++i];
    else if (arg === "--prompt-preset") options.promptPreset = argv[++i];
    else if (arg === "--out-dir") options.outDir = resolve(argv[++i] ?? options.outDir);
    else if (arg === "--workload") options.workload = argv[++i] === "voice" ? "voice" : "default";
    else if (arg === "--prefill-ms-per-token") options.prefillMsPerToken = number(argv[++i]);
    else if (arg === "--decode-ms-per-token") options.decodeMsPerToken = number(argv[++i]);
    else if (arg === "--heap-snapshot") options.heapSnapshot = true;
    else if (arg === "--slice") options.slice = resolve(argv[++i] ?? "");
    else if (arg === "--serve-arg") options.serveArgs.push(argv[++i] ?? "");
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
  if (options.heapSnapshot && options.runtime !== "node") {
    throw new Error("--heap-snapshot needs --runtime node: it uses Node's --heapsnapshot-signal");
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

/** The owner's heap, by constructor: the 15 largest groups by self (shallow) size. */
async function heapSnapshotSummary(pid, directory) {
  const before = new Set(readdirSync(directory));
  process.kill(pid, "SIGUSR2");
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    const written = readdirSync(directory).find((name) => name.endsWith(".heapsnapshot") && !before.has(name));
    if (written !== undefined) {
      const path = join(directory, written);
      // The file is complete once it parses: V8 writes it in pieces.
      let snapshot;
      while (snapshot === undefined && Date.now() < deadline) {
        await sleep(500);
        try {
          snapshot = JSON.parse(readFileSync(path, "utf8"));
        } catch {
          // Still being written.
        }
      }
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
      return { file: path, top };
    }
    await sleep(250);
  }
  return null;
}

function runCli(runtime, args, env) {
  const result = spawnSync(runtime, [executable, ...args], {
    cwd: root,
    env: { ...process.env, TAVI_CREDENTIAL_KEYCHAIN: "off", ...env },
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

/** `takeSnapshot`: write the heap snapshot in this iteration, after its numbers are collected. */
async function runIteration(options, connectToOwner, takeSnapshot) {
  const workRoot = mkdtempSync(join(tmpdir(), "tavi-profile-"));
  const dataDir = join(workRoot, "data");
  const backupDir = join(workRoot, "backup");
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const stub = await startStubServer(options);
  const thermalStart = thermalSample();
  const childEnv = { ...process.env, TAVI_CREDENTIAL_KEYCHAIN: "off", ...options.env };

  let serveProc;
  let sampler;
  let client;

  try {
    // Configure local stub model offline before starting the owner.
    runCli("node", ["models", "add", "stub", "--base-url", stub.baseUrl, "--local-only", "--data-dir", dataDir], childEnv);
    runCli("node", ["models", "set-default", "--connection", "stub", "--model", "stub-edge", "--data-dir", dataDir], childEnv);
    if (options.toolProfile !== undefined) {
      runCli("node", ["config", "set", "tools.profile", options.toolProfile, "--data-dir", dataDir], childEnv);
    }
    if (options.promptPreset !== undefined) {
      runCli("node", ["system-prompt", "set", "--preset", options.promptPreset, "--data-dir", dataDir], childEnv);
    }

    const startTime = performance.now();
    const serveEnv = takeSnapshot
      ? {
          ...childEnv,
          NODE_OPTIONS: `${childEnv.NODE_OPTIONS ?? ""} --heapsnapshot-signal=SIGUSR2 --diagnostic-dir=${options.outDir}`.trim(),
        }
      : childEnv;
    serveProc = spawn(options.runtime, [executable, "serve", "--data-dir", dataDir, ...options.serveArgs], {
      cwd: root,
      env: serveEnv,
      stdio: ["ignore", "ignore", "pipe"],
    });
    let stderrBuf = "";
    serveProc.stderr.on("data", (chunk) => {
      stderrBuf += chunk.toString("utf8");
    });

    // Wait for discovery socket + first authenticated IPC connect + doctor.
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline) {
      if (serveProc.exitCode !== null || serveProc.signalCode !== null) {
        throw new Error(`tavi serve exited early (code=${serveProc.exitCode}, signal=${serveProc.signalCode}): ${stderrBuf}`);
      }
      if (existsSync(join(dataDir, "runtime", "ipc.json"))) {
        try {
          client = await connectToOwner(dataDir);
          break;
        } catch {
          // Owner still binding socket.
        }
      }
      await new Promise((r) => setTimeout(r, 25));
    }
    if (client === undefined) {
      throw new Error(`Timed out waiting for tavi serve IPC: ${stderrBuf}`);
    }
    const doctorStart = await client.request("doctor", {});
    const coldStartMs = performance.now() - startTime;

    await new Promise((r) => setTimeout(r, 150));
    const idleSample = (await sampleProcess(serveProc.pid)) ?? { rssMb: 0, threads: 0 };
    const idleRuntime = doctorStart?.ok ? doctorStart.result?.runtime : undefined;
    let peakRssMb = idleSample.rssMb;
    let peakThreads = idleSample.threads;
    let sampling = false;

    sampler = setInterval(() => {
      if (sampling) return;
      sampling = true;
      void sampleProcess(serveProc.pid)
        .then((sample) => {
          if (sample !== undefined) {
            if (sample.rssMb > peakRssMb) peakRssMb = sample.rssMb;
            if (sample.threads > peakThreads) peakThreads = sample.threads;
          }
        })
        .finally(() => {
          sampling = false;
        });
    }, 50);

    const firstDeltaLatencies = [];
    const firstSentenceLatencies = [];
    const totalTurnLatencies = [];
    const callsPerTurn = [];
    const turnWindows = [];
    let taskId;
    const prompts = options.workload === "voice" ? VOICE_PROMPTS : WORKLOAD_PROMPTS;

    // Database writes over the turns (requests that changed rows) and, on Linux, the bytes the owner wrote.
    const writesBeforeTurns = await databaseWritesOf(client);
    const bytesBeforeTurns = writeBytesOf(serveProc.pid);
    for (let i = 0; i < prompts.length; i += 1) {
      const prompt = prompts[i];
      const t0 = performance.now();
      const callsBefore = stub.stats.calls.length;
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
      callsPerTurn.push(stub.stats.calls.length - callsBefore);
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
    const backgroundCalls = stub.stats.calls.filter(({ at }) => !turnWindows.some(([from, to]) => at >= from && at <= to)).length;
    const later = stub.stats.calls.slice(1);
    const promptTokensTotal = later.reduce((sum, call) => sum + call.promptTokens, 0);
    const cachedTokensTotal = later.reduce((sum, call) => sum + call.cachedTokens, 0);

    // Exercise backup on the live owner.
    runCli("node", ["backup", "--out", backupDir, "--data-dir", dataDir], childEnv);
    const doctorEnd = await client.request("doctor", {});
    await new Promise((r) => setTimeout(r, 150));
    const settledSample = (await sampleProcess(serveProc.pid)) ?? idleSample;
    // Last, so writing the snapshot never inflates this run's peak or latencies.
    if (sampler !== undefined) clearInterval(sampler);
    const heap = takeSnapshot ? await heapSnapshotSummary(serveProc.pid, options.outDir) : null;

    const sqliteKb = fileSizeBytes(join(dataDir, "tavi.sqlite")) / 1024;
    const walKb = fileSizeBytes(join(dataDir, "tavi.sqlite-wal")) / 1024;

    return {
      coldStartMs: round(coldStartMs),
      idleRssMb: round(idleSample.rssMb),
      peakRssMb: round(peakRssMb),
      settledRssMb: round(settledSample.rssMb),
      idleThreads: idleSample.threads,
      peakThreads,
      turnFirstDeltaP50Ms: round(percentile(firstDeltaLatencies, 50)),
      turnFirstDeltaP95Ms: round(percentile(firstDeltaLatencies, 95)),
      turnFirstSentenceP50Ms: round(percentile(firstSentenceLatencies, 50)),
      turnFirstSentenceP95Ms: round(percentile(firstSentenceLatencies, 95)),
      modelCallsPerTurnP50: percentile(callsPerTurn, 50),
      backgroundModelCalls: backgroundCalls,
      prefixCacheReusePct: promptTokensTotal === 0 ? 0 : round((cachedTokensTotal / promptTokensTotal) * 100, 1),
      idleHeapUsedMb: idleRuntime?.heapUsedMb ?? 0,
      idleHeapTotalMb: idleRuntime?.heapTotalMb ?? 0,
      idleExternalMb: idleRuntime?.externalMb ?? 0,
      turnTotalP50Ms: round(percentile(totalTurnLatencies, 50)),
      turnTotalP95Ms: round(percentile(totalTurnLatencies, 95)),
      firstTurnTools: stub.stats.firstTurnTools ?? 0,
      firstTurnToolSchemaBytes: stub.stats.firstTurnToolSchemaBytes ?? 0,
      firstTurnPromptBytes: stub.stats.firstTurnPromptBytes ?? 0,
      firstTurnEstimatedTokens: stub.stats.firstTurnEstimatedTokens ?? 0,
      llmRequests: stub.stats.requests,
      sqliteKb: round(sqliteKb),
      walKb: round(walKb),
      databaseWritesPerTurn: databaseWritesPerTurn === null ? null : round(databaseWritesPerTurn, 1),
      writtenKbPerTurn: writtenKbPerTurn === null ? null : round(writtenKbPerTurn),
      heap,
      thermal: { start: thermalStart, end: thermalSample() },
      doctorRuntime:
        (doctorEnd?.ok ? doctorEnd.result?.runtime : undefined) ?? (doctorStart?.ok ? doctorStart.result?.runtime : undefined) ?? null,
    };
  } finally {
    if (sampler !== undefined) clearInterval(sampler);
    client?.close();
    if (serveProc !== undefined && serveProc.exitCode === null && serveProc.signalCode === null) {
      serveProc.kill("SIGTERM");
      await new Promise((r) => {
        const timer = setTimeout(() => {
          serveProc.kill("SIGKILL");
          r();
        }, 3000);
        serveProc.once("exit", () => {
          clearTimeout(timer);
          r();
        });
      });
    }
    await stub.close();
    rmSync(workRoot, { recursive: true, force: true });
  }
}

function summarize(runs) {
  const keys = [
    "coldStartMs",
    "idleRssMb",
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
  return median;
}

function formatDelta(current, base, unit = "") {
  if (base === undefined || base === 0) return `${current}${unit}`;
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
  if (!existsSync(executable) || !existsSync(clientNodeEntry)) {
    throw new Error("Build outputs missing. Run `pnpm run build` first.");
  }
  mkdirSync(options.outDir, { recursive: true });
  const { connectToOwner } = await import(pathToFileURL(clientNodeEntry).href);

  const runs = [];
  for (let i = 0; i < options.iterations; i += 1) {
    process.stderr.write(`[profile-serve] ${options.label}: iteration ${i + 1}/${options.iterations} (${options.runtime})...\n`);
    runs.push(await runIteration(options, connectToOwner, options.heapSnapshot && i === options.iterations - 1));
  }

  const median = summarize(runs);
  const report = {
    label: options.label,
    recordedAt: new Date().toISOString(),
    platform: `${process.platform}-${process.arch}`,
    runtime: options.runtime,
    serveArgs: options.serveArgs,
    env: options.env,
    toolProfile: options.toolProfile ?? "full",
    promptPreset: options.promptPreset ?? "default",
    workload: options.workload,
    prefillMsPerToken: options.prefillMsPerToken,
    decodeMsPerToken: options.decodeMsPerToken,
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
      baseMedian = JSON.parse(readFileSync(basePath, "utf8")).median;
    }
  }

  const lines = [
    `\n### Profile: \`${options.label}\` (${options.runtime}, ${options.iterations} runs)`,
    `| Metric | Value${baseMedian ? ` (vs ${options.baseline})` : ""} |`,
    "| :--- | :--- |",
    `| Cold start | ${formatDelta(median.coldStartMs, baseMedian?.coldStartMs, " ms")} |`,
    `| Idle RSS | ${formatDelta(median.idleRssMb, baseMedian?.idleRssMb, " MB")} |`,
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
    `\nSaved: ${outPath}\n`,
  ];
  process.stdout.write(lines.join("\n"));
}

await main();
