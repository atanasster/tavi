#!/usr/bin/env node
/**
 * What screens cost the owner. Starts the built owner as a device's (`serve --profile device`) on a fresh data
 * directory with no model and its inspector on the loopback, with the web canvas (`tavi ui`) beside it, lets it settle,
 * and measures the CPU it spends over a quiet window and then, after a full collection, the memory and heap it holds; then attaches `--screens` simulated panels and measures the same again.
 * `--local` of them attach at the device, each on a connection of its own to the device endpoint as a screen process
 * does (default 1: the endpoint takes three connections, and the sidecar holds one); the rest are paired once with
 * `tavi display pair` and attach on the canvas's `/display/socket`, as a tablet does (at most three). Repeated `--iterations` times on one owner (the screens are detached
 * between), it reports each round and the median, against the target: under 2 MB of resident memory for four screens,
 * and no timer of the owner's own while they are quiet (its CPU over the window stays where it was with none).
 *
 * Usage:
 *   node scripts/profile-screens.mjs [--screens <1-4>] [--local <0-2>] [--iterations <n>] [--window-ms <ms>] [--settle-ms <ms>]
 *     [--out <file.json>] [--executable <tavi executable.mjs> --client <@tavi/client node.mjs>]
 *
 * Exit 0 within the target, 1 over it, 2 on a usage error or a run that could not finish. POSIX only: on Windows the device endpoint is not opened.
 */
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const execFileAsync = promisify(execFile);

/** The target: what four screens may add to the owner's resident memory. */
export const SCREENS_RSS_TARGET_MB = 2;
/** CPU the owner may spend over a quiet window with screens beyond what it spends with none: noise, not a timer. */
export const SCREENS_CPU_SLACK_MS = 20;
/** At most this many screens are attached (`DISPLAY_MAX_SINKS`), and at most this many on the network. */
const MAX_SCREENS = 4;
const MAX_LAN_SCREENS = 3;
/** The device endpoint's connections a screen may take: it takes three, and the sidecar holds one. */
const MAX_LOCAL_SCREENS = 2;

/** A touch panel's capabilities, as `tavi device simulate --display panel` declares them. */
const PANEL = {
  catalog: ["face", "caption", "card.approval", "card.choice", "card.message", "status"],
  face: "procedural",
  width: 800,
  height: 480,
  shape: "rect",
  color: "rgb565",
  update: "fast",
  pointer: "coarse",
  buttons: 0,
  text: { scripts: ["latin", "cyrillic"], lines: 4, columns: 40 },
};

export function parseArgs(argv) {
  const options = {
    screens: MAX_SCREENS,
    local: 1,
    iterations: 3,
    windowMs: 10_000,
    settleMs: 3_000,
    out: undefined,
    executable: join(root, "apps", "cli", "dist", "executable.mjs"),
    client: join(root, "packages", "client", "dist", "node.mjs"),
  };
  const path = (flag, value) => {
    if (value === undefined || value === "" || value.startsWith("--")) throw new Error(`${flag} takes a path`);
    return resolve(value);
  };
  const count = (flag, value, min, max) => {
    const parsed = Number.parseInt(value ?? "", 10);
    if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max)
      throw new Error(`${flag} takes a whole number from ${String(min)} to ${String(max)}`);
    return parsed;
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--screens") options.screens = count(arg, argv[++i], 1, MAX_SCREENS);
    else if (arg === "--local") options.local = count(arg, argv[++i], 0, MAX_LOCAL_SCREENS);
    else if (arg === "--iterations") options.iterations = count(arg, argv[++i], 1, 50);
    else if (arg === "--window-ms") options.windowMs = count(arg, argv[++i], 1_000, 600_000);
    else if (arg === "--settle-ms") options.settleMs = count(arg, argv[++i], 0, 60_000);
    else if (arg === "--out") options.out = path(arg, argv[++i]);
    else if (arg === "--executable") options.executable = path(arg, argv[++i]);
    else if (arg === "--client") options.client = path(arg, argv[++i]);
    else throw new Error(`unknown option: ${arg}`);
  }
  if (options.local > options.screens) options.local = options.screens;
  if (options.screens - options.local > MAX_LAN_SCREENS)
    throw new Error(
      `at most ${String(MAX_LAN_SCREENS)} screens attach on the network: give --local ${String(options.screens - MAX_LAN_SCREENS)} or more`,
    );
  return options;
}

const sleep = (ms) => new Promise((settle) => setTimeout(settle, ms));

/** `ps`'s cumulative CPU time (`[[dd-]hh:]mm:ss.cc`) in milliseconds. */
export function cpuTimeMs(text) {
  const [days, clock] = text.includes("-") ? text.split("-") : ["0", text];
  const parts = clock.split(":").map(Number);
  while (parts.length < 3) parts.unshift(0);
  const [hours, minutes, seconds] = parts;
  return Math.round((((Number(days) * 24 + hours) * 60 + minutes) * 60 + seconds) * 1000);
}

/**
 * The CPU a process has spent (ms) from its `/proc/<pid>/stat` line: `utime` and `stime`, the 14th and 15th fields, in
 * clock ticks of `ticksPerSecond`. The command's name, in parentheses, may hold spaces, so fields count from after it.
 */
export function procStatCpuMs(text, ticksPerSecond) {
  const fields = text.slice(text.lastIndexOf(")") + 2).split(" ");
  // After the name, the state is field 3: utime (14) and stime (15) are 11 and 12 on from it.
  const ticks = Number(fields[11]) + Number(fields[12]);
  if (!Number.isFinite(ticks)) throw new Error(`no CPU time in /proc stat: ${text.slice(0, 200)}`);
  return Math.round((ticks * 1000) / ticksPerSecond);
}

/** `footprint`'s total (`Footprint: 5328 KB`) in MB. */
export function footprintMb(text) {
  const match = /Footprint:\s+([\d.]+)\s+(B|KB|MB|GB)/.exec(text);
  if (match === null) throw new Error(`footprint printed no total: ${text.slice(0, 200)}`);
  const scale = { B: 1 / 1024 / 1024, KB: 1 / 1024, MB: 1, GB: 1024 }[match[2]];
  return Number.parseFloat(match[1]) * scale;
}

let clockTicks;
/** Linux's clock ticks a second (`getconf CLK_TCK`), read once. */
async function ticksPerSecond() {
  clockTicks ??= Number.parseInt((await execFileAsync("getconf", ["CLK_TCK"], { encoding: "utf8" })).stdout.trim(), 10);
  return clockTicks;
}

/**
 * The memory the process holds (MB) and the CPU it has spent (ms). On Linux, its resident set and its ticks in
 * `/proc` (`ps` there counts whole seconds); on macOS, its physical footprint, which counts the pages the system
 * compressed: a quiet process's resident set there falls by tens of MB as they are, and says nothing of a 2 MB
 * difference.
 */
async function sample(pid) {
  if (process.platform === "darwin") {
    const { stdout } = await execFileAsync("ps", ["-o", "time=", "-p", String(pid)], { encoding: "utf8" });
    const footprint = await execFileAsync("footprint", [String(pid)], { encoding: "utf8" });
    return { rssMb: footprintMb(footprint.stdout), cpuMs: cpuTimeMs(stdout.trim()) };
  }
  const status = readFileSync(`/proc/${String(pid)}/status`, "utf8");
  const cpuMs = procStatCpuMs(readFileSync(`/proc/${String(pid)}/stat`, "utf8"), await ticksPerSecond());
  return { rssMb: Number(/VmRSS:\s+(\d+)\s+kB/.exec(status)?.[1] ?? Number.NaN) / 1024, cpuMs };
}

export function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/**
 * The owner's inspector (it runs under `--inspect` on the loopback, on a port of its own), as a profiler drives it: a
 * full collection on demand, and the heap as `process.memoryUsage()` reads it. Without the collection, the heap grows and
 * gives back tens of MB between samples, and a 2 MB difference is lost in it.
 */
async function openInspector(url) {
  const socket = new WebSocket(url);
  await new Promise((settle, fail) => {
    socket.addEventListener("open", () => settle(), { once: true });
    socket.addEventListener("error", () => fail(new Error("the owner's inspector would not open")), { once: true });
  });
  let ids = 0;
  const pending = new Map();
  socket.addEventListener("close", () => {
    for (const waiting of pending.values()) waiting.fail(new Error(`the owner's inspector closed during ${waiting.method}`));
    pending.clear();
  });
  socket.addEventListener("message", (event) => {
    const message = JSON.parse(String(event.data));
    const waiting = pending.get(message.id);
    if (waiting === undefined) return;
    pending.delete(message.id);
    if (message.error !== undefined) waiting.fail(new Error(`the inspector refused ${waiting.method}: ${message.error.message}`));
    else waiting.settle(message.result);
  });
  const call = (method, params = {}) =>
    new Promise((settle, fail) => {
      if (socket.readyState !== WebSocket.OPEN) {
        fail(new Error(`the owner's inspector is closed: ${method} cannot be sent`));
        return;
      }
      ids += 1;
      const id = ids;
      const timer = setTimeout(() => {
        pending.delete(id);
        fail(new Error(`the owner's inspector answered no ${method} in 30 s`));
      }, 30_000);
      const stop = (then) => (value) => {
        clearTimeout(timer);
        then(value);
      };
      pending.set(id, { settle: stop(settle), fail: stop(fail), method });
      socket.send(JSON.stringify({ id, method, params }));
    });
  return {
    async collect() {
      await call("HeapProfiler.collectGarbage");
      await call("HeapProfiler.collectGarbage");
    },
    async heapMb() {
      const answer = await call("Runtime.evaluate", {
        expression: "(() => { const m = process.memoryUsage(); return m.heapUsed + m.external; })()",
        returnByValue: true,
      });
      return answer.result.value / 1024 / 1024;
    },
    close: () => socket.close(),
  };
}

/**
 * A quiet window: the CPU the owner spent across it, then, after a full collection, the memory it holds (the median
 * of three samples) and its heap (used, with what it holds outside the heap).
 */
async function quietWindow(pid, inspector, windowMs) {
  const first = await sample(pid);
  await sleep(windowMs);
  const last = await sample(pid);
  await inspector.collect();
  const held = [];
  for (let i = 0; i < 3; i += 1) {
    await sleep(200);
    held.push((await sample(pid)).rssMb);
  }
  return { rssMb: median(held), heapMb: await inspector.heapMb(), cpuMs: last.cpuMs - first.cpuMs };
}

/** A screen on a connection of its own to the device endpoint in `deviceDir`. */
async function attachScreen(clientModule, deviceDir) {
  const { createClient, openSocket, isRetryableSocketError, nodeScheduler } = clientModule;
  const discovery = JSON.parse(readFileSync(join(deviceDir, "device.json"), "utf8"));
  const token = readFileSync(join(deviceDir, "device.token"), "utf8");
  const client = createClient({
    dialer: {
      discover: async () => ({
        endpoint: discovery.endpoint,
        sessionId: discovery.sessionId,
        protocolVersion: discovery.protocolVersion,
        token,
      }),
      open: (endpoint) => openSocket(endpoint),
      retryable: isRetryableSocketError,
    },
    scheduler: nodeScheduler,
  });
  try {
    await client.connect();
    const answer = await client.request("device", { action: "display", capabilities: PANEL });
    if (!answer.ok) throw new Error(`the owner refused the screen: ${answer.error?.message ?? "no reason given"}`);
  } catch (error) {
    await client.close();
    throw error;
  }
  return client;
}

/** `tavi <args>` on the built executable; its stdout, or a throw with its stderr. */
async function tavi(executable, args, env) {
  try {
    const { stdout } = await execFileAsync(process.execPath, [executable, ...args], { env, encoding: "utf8" });
    return stdout;
  } catch (error) {
    throw new Error(`tavi ${args.join(" ")} failed: ${error.stderr || error.message}`);
  }
}

/** A port free on the loopback now. */
async function freePort() {
  const { createServer } = await import("node:net");
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  server.close();
  await once(server, "close");
  return port;
}

/** The next message on `socket` that `wanted` accepts, or a throw on a refusal, a close or 10 s of nothing. */
function nextMessage(socket, wanted) {
  return new Promise((settle, fail) => {
    const timer = setTimeout(() => done(new Error("the canvas answered nothing in 10 s")), 10_000);
    const onMessage = (event) => {
      const message = JSON.parse(String(event.data));
      if (message.type === "refused") done(new Error(`the canvas refused the screen: ${message.reason}`));
      else if (wanted(message)) done(undefined, message);
    };
    const onClose = () => done(new Error("the canvas closed the screen's socket"));
    const done = (error, message) => {
      clearTimeout(timer);
      socket.removeEventListener("message", onMessage);
      socket.removeEventListener("close", onClose);
      if (error === undefined) settle(message);
      else fail(error);
    };
    socket.addEventListener("message", onMessage);
    socket.addEventListener("close", onClose);
  });
}

/** A screen on the network: a socket to the canvas's `/display/socket`, paired with `code` or attached by `token`. */
async function attachLanScreen(port, paired) {
  const socket = new WebSocket(`ws://127.0.0.1:${String(port)}/display/socket`);
  await new Promise((settle, fail) => {
    socket.addEventListener("open", () => settle(), { once: true });
    socket.addEventListener("error", () => fail(new Error("the canvas's /display/socket would not open")), { once: true });
  });
  try {
    if (paired.token === undefined) {
      const answer = nextMessage(socket, (message) => message.type === "paired");
      socket.send(JSON.stringify({ type: "pair", code: paired.code }));
      paired.token = (await answer).token;
    }
    const attached = nextMessage(socket, (message) => message.type === "attached");
    socket.send(JSON.stringify({ type: "hello", token: paired.token, capabilities: PANEL }));
    await attached;
  } catch (error) {
    socket.close();
    throw error;
  }
  return {
    close: async () => {
      if (socket.readyState === WebSocket.CLOSED) return;
      const closed = once(socket, "close");
      socket.close();
      await closed;
    },
  };
}

/** Stops `child` (SIGTERM, then SIGKILL after 10 s) and waits for it to exit. */
async function stop(child, exited) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  child.kill("SIGTERM");
  const timer = setTimeout(() => child.kill("SIGKILL"), 10_000);
  await exited;
  clearTimeout(timer);
}

export function verdict(rounds) {
  const addedRssMb = median(rounds.map((round) => round.screens.rssMb - round.none.rssMb));
  const addedHeapMb = median(rounds.map((round) => round.screens.heapMb - round.none.heapMb));
  const addedCpuMs = median(rounds.map((round) => round.screens.cpuMs - round.none.cpuMs));
  return {
    addedRssMb,
    addedHeapMb,
    addedCpuMs,
    withinRss: addedRssMb < SCREENS_RSS_TARGET_MB,
    withinCpu: addedCpuMs <= SCREENS_CPU_SLACK_MS,
  };
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (process.platform === "win32") throw new Error("the device endpoint is POSIX only: profile screens on macOS or Linux");
  const clientModule = await import(pathToFileURL(options.client).href);
  const work = mkdtempSync(join(tmpdir(), "tavi-screens-"));
  const dataDir = join(work, "data");
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const env = { ...process.env, TAVI_CREDENTIAL_KEYCHAIN: "off" };
  delete env.TAVI_DEVICE_DIR;
  const deviceDir = join(dataDir, "device");
  const owner = spawn(
    process.execPath,
    ["--inspect=127.0.0.1:0", options.executable, "serve", "--data-dir", dataDir, "--profile", "device"],
    {
      env,
      stdio: ["ignore", "ignore", "pipe"],
    },
  );
  let stderr = "";
  owner.stderr.on("data", (chunk) => {
    stderr += chunk.toString("utf8");
  });
  const exited = new Promise((settle) => owner.once("exit", settle));
  const lanScreens = options.screens - options.local;
  let canvas;
  let canvasExited;
  const rounds = [];
  let inspector;
  try {
    const deadline = Date.now() + 60_000;
    while (!existsSync(join(deviceDir, "device.json")) || !existsSync(join(deviceDir, "device.token"))) {
      if (owner.exitCode !== null || owner.signalCode !== null) throw new Error(`tavi serve exited early: ${stderr}`);
      if (Date.now() > deadline) throw new Error(`tavi serve opened no device endpoint within 60 s: ${stderr}`);
      await sleep(50);
    }
    const inspectorUrl = /Debugger listening on (ws:\/\/\S+)/.exec(stderr)?.[1];
    if (inspectorUrl === undefined) throw new Error(`the owner opened no inspector: ${stderr}`);
    inspector = await openInspector(inspectorUrl);
    const paired = [];
    if (lanScreens > 0) {
      const port = await freePort();
      canvas = spawn(process.execPath, [options.executable, "ui", "--data-dir", dataDir, "--port", String(port), "--print-url"], {
        env,
        stdio: ["ignore", "pipe", "pipe"],
      });
      canvasExited = new Promise((settle) => canvas.once("exit", settle));
      let canvasErr = "";
      canvas.stderr.on("data", (chunk) => {
        canvasErr += chunk.toString("utf8");
      });
      // It prints its sign-in link once it listens.
      let listenTimer;
      try {
        await Promise.race([
          once(canvas.stdout, "data"),
          canvasExited.then(() => {
            throw new Error(`tavi ui exited early: ${canvasErr}`);
          }),
          new Promise((_, fail) => {
            listenTimer = setTimeout(() => fail(new Error(`tavi ui was not listening within 60 s: ${canvasErr}`)), 60_000);
          }),
        ]);
      } finally {
        clearTimeout(listenTimer);
      }
      for (let i = 1; i <= lanScreens; i += 1) {
        const answer = JSON.parse(
          await tavi(options.executable, ["display", "pair", `screen-${String(i)}`, "--format", "json", "--data-dir", dataDir], env),
        );
        paired.push({ port, code: answer.code, token: undefined });
      }
    }
    await sleep(options.settleMs);
    for (let round = 1; round <= options.iterations; round += 1) {
      const none = await quietWindow(owner.pid, inspector, options.windowMs);
      const screens = [];
      try {
        for (let i = 0; i < options.local; i += 1) screens.push(await attachScreen(clientModule, deviceDir));
        for (const screen of paired) screens.push(await attachLanScreen(screen.port, screen));
        await sleep(options.settleMs);
        const attached = await quietWindow(owner.pid, inspector, options.windowMs);
        rounds.push({ none, screens: attached });
        process.stderr.write(
          `round ${String(round)}: ${none.rssMb.toFixed(1)} MB (heap ${none.heapMb.toFixed(2)}) with none, ${attached.rssMb.toFixed(1)} MB (heap ${attached.heapMb.toFixed(2)}) with ${String(options.screens)}; CPU ${String(none.cpuMs)} ms and ${String(attached.cpuMs)} ms over ${String(options.windowMs)} ms\n`,
        );
      } finally {
        await Promise.all(screens.map((client) => client.close()));
      }
      await sleep(options.settleMs);
    }
  } finally {
    inspector?.close();
    if (canvas !== undefined) await stop(canvas, canvasExited);
    await stop(owner, exited);
    rmSync(work, { recursive: true, force: true });
  }
  const result = verdict(rounds);
  const lines = [
    `# The owner with ${String(options.screens)} screen(s): ${String(options.local)} at the device, ${String(lanScreens)} on the network`,
    "",
    "| Round | Memory, none (MB) | Memory, screens (MB) | Heap, none (MB) | Heap, screens (MB) | CPU over the window, none (ms) | CPU, screens (ms) |",
    "| --- | --- | --- | --- | --- | --- | --- |",
    ...rounds.map(
      (round, index) =>
        `| ${String(index + 1)} | ${round.none.rssMb.toFixed(2)} | ${round.screens.rssMb.toFixed(2)} | ${round.none.heapMb.toFixed(2)} | ${round.screens.heapMb.toFixed(2)} | ${String(round.none.cpuMs)} | ${String(round.screens.cpuMs)} |`,
    ),
    "",
    `- Added memory (median; ${process.platform === "darwin" ? "physical footprint" : "resident set"}): ${result.addedRssMb.toFixed(2)} MB — target under ${String(SCREENS_RSS_TARGET_MB)} MB: ${result.withinRss ? "within" : "over"}`,
    `- Added heap after a full collection (median): ${result.addedHeapMb.toFixed(2)} MB`,
    `- Added CPU over ${String(options.windowMs)} ms quiet (median): ${String(result.addedCpuMs)} ms — at most ${String(SCREENS_CPU_SLACK_MS)} ms, no timer of its own: ${result.withinCpu ? "within" : "over"}`,
  ];
  process.stdout.write(`${lines.join("\n")}\n`);
  if (options.out !== undefined)
    writeFileSync(
      options.out,
      `${JSON.stringify({ screens: options.screens, local: options.local, windowMs: options.windowMs, rounds, ...result }, null, 2)}\n`,
    );
  return result.withinRss && result.withinCpu ? 0 : 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main().then(
    (code) => {
      process.exitCode = code;
    },
    (error) => {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      process.exitCode = 2;
    },
  );
}
