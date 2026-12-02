#!/usr/bin/env node
/**
 * Deterministic, offline profiling harness for `tavi serve`.
 *
 * Measures cold startup time, idle & peak RSS, OS thread count, per-turn
 * orchestration latency against a zero-delay local OpenAI-compatible stub,
 * turn-1 tool/prompt footprint, and SQLite/WAL disk size.
 *
 * Usage:
 *   node scripts/profile-serve.mjs --label 00-baseline
 *   node scripts/profile-serve.mjs --label 01-tier1-low-memory --baseline 00-baseline --serve-arg=--low-memory
 *   node scripts/profile-serve.mjs --runtime bun --label 04-tier6-bun --baseline 00-baseline --serve-arg=--low-memory
 */
import { execFile, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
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
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--label") options.label = argv[++i] ?? options.label;
    else if (arg === "--baseline") options.baseline = argv[++i];
    else if (arg === "--runtime") options.runtime = argv[++i] ?? "node";
    else if (arg === "--iterations") options.iterations = Math.max(1, Number.parseInt(argv[++i] ?? "3", 10) || 3);
    else if (arg === "--tool-profile") options.toolProfile = argv[++i];
    else if (arg === "--prompt-preset") options.promptPreset = argv[++i];
    else if (arg === "--out-dir") options.outDir = resolve(argv[++i] ?? options.outDir);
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

async function startStubServer() {
  const stats = {
    requests: 0,
    firstTurnTools: undefined,
    firstTurnToolSchemaBytes: undefined,
    firstTurnPromptBytes: undefined,
    firstTurnEstimatedTokens: undefined,
  };
  let callCounter = 0;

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
          } else {
            payload = textReplyChunks("Acknowledged.", estimatedTokens);
          }
        } else {
          payload = textReplyChunks("Done.", estimatedTokens);
        }

        res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
        res.end(payload);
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

async function runIteration(options, connectToOwner) {
  const workRoot = mkdtempSync(join(tmpdir(), "tavi-profile-"));
  const dataDir = join(workRoot, "data");
  const backupDir = join(workRoot, "backup");
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const stub = await startStubServer();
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
    serveProc = spawn(options.runtime, [executable, "serve", "--data-dir", dataDir, ...options.serveArgs], {
      cwd: root,
      env: childEnv,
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
    const totalTurnLatencies = [];
    let taskId;

    for (let i = 0; i < WORKLOAD_PROMPTS.length; i += 1) {
      const prompt = WORKLOAD_PROMPTS[i];
      const t0 = performance.now();
      let firstDeltaMs;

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
                if (event.kind === "text.delta" && firstDeltaMs === undefined) {
                  firstDeltaMs = performance.now() - t0;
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
      totalTurnLatencies.push(totalMs);
    }

    // Exercise backup on the live owner.
    runCli("node", ["backup", "--out", backupDir, "--data-dir", dataDir], childEnv);
    const doctorEnd = await client.request("doctor", {});
    await new Promise((r) => setTimeout(r, 150));
    const settledSample = (await sampleProcess(serveProc.pid)) ?? idleSample;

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
      turnTotalP50Ms: round(percentile(totalTurnLatencies, 50)),
      turnTotalP95Ms: round(percentile(totalTurnLatencies, 95)),
      firstTurnTools: stub.stats.firstTurnTools ?? 0,
      firstTurnToolSchemaBytes: stub.stats.firstTurnToolSchemaBytes ?? 0,
      firstTurnPromptBytes: stub.stats.firstTurnPromptBytes ?? 0,
      firstTurnEstimatedTokens: stub.stats.firstTurnEstimatedTokens ?? 0,
      llmRequests: stub.stats.requests,
      sqliteKb: round(sqliteKb),
      walKb: round(walKb),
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
    "firstTurnTools",
    "firstTurnToolSchemaBytes",
    "firstTurnPromptBytes",
    "firstTurnEstimatedTokens",
    "sqliteKb",
    "walKb",
  ];
  const median = {};
  for (const key of keys) {
    median[key] = round(
      percentile(
        runs.map((r) => r[key]),
        50,
      ),
    );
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

async function main() {
  if (!existsSync(executable) || !existsSync(clientNodeEntry)) {
    throw new Error("Build outputs missing. Run `pnpm run build` first.");
  }
  const options = parseArgs(process.argv.slice(2));
  const { connectToOwner } = await import(pathToFileURL(clientNodeEntry).href);

  const runs = [];
  for (let i = 0; i < options.iterations; i += 1) {
    process.stderr.write(`[profile-serve] ${options.label}: iteration ${i + 1}/${options.iterations} (${options.runtime})...\n`);
    runs.push(await runIteration(options, connectToOwner));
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
    `| Peak RSS | ${formatDelta(median.peakRssMb, baseMedian?.peakRssMb, " MB")} |`,
    `| Settled RSS | ${formatDelta(median.settledRssMb, baseMedian?.settledRssMb, " MB")} |`,
    `| Threads (idle / peak) | ${median.idleThreads} / ${median.peakThreads} |`,
    `| Turn first-delta p50 / p95 | ${formatDelta(median.turnFirstDeltaP50Ms, baseMedian?.turnFirstDeltaP50Ms, " ms")} / ${formatDelta(median.turnFirstDeltaP95Ms, baseMedian?.turnFirstDeltaP95Ms, " ms")} |`,
    `| Turn-1 tools / est. prompt tokens | ${median.firstTurnTools} / ${formatDelta(median.firstTurnEstimatedTokens, baseMedian?.firstTurnEstimatedTokens, " tok")} |`,
    `| SQLite / WAL size | ${median.sqliteKb} KB / ${median.walKb} KB |`,
    `\nSaved: ${outPath}\n`,
  ];
  process.stdout.write(lines.join("\n"));
}

await main();
