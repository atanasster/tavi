import { spawnSync } from "node:child_process";

import { LOCAL_MODEL_TABLE, LocalModelStatusSchema, type Computer, type LocalModelStatus } from "@tavi/contracts";
import { needsPosix } from "@tavi/test-support";
import { afterEach, describe, expect, it, vi } from "vitest";

import { LOCAL_MODEL_LIST_URL, createLocalModelSetup, type LocalModelSetupOptions } from "../../src/features/onboard/local-model.js";
import { ollamaProgram, run, shareSaid, type OllamaProgram } from "../../src/features/onboard/ollama.js";
import { startOllamaStub, type OllamaStub } from "../support/ollama-stub.js";

const MAC: Computer = { memoryGb: 16, freeDiskGb: 200, graphics: { kind: "shared", memoryGb: 16 } };
const connection = { connectionId: "ollama", models: [] };
/** The bundled list as if each row had been tried. */
const TRIED = {
  ...LOCAL_MODEL_TABLE,
  models: LOCAL_MODEL_TABLE.models.map((row) => ({ ...row, tried: { shared: "2027-01-01", card: "2027-01-01" }, firstSeconds: 25 })),
};
/** The same list with no row tried. */
const UNTRIED = {
  ...LOCAL_MODEL_TABLE,
  models: LOCAL_MODEL_TABLE.models.map((row) => ({ ...row, tried: { shared: null, card: null } })),
};

let stubs: OllamaStub[] = [];
afterEach(async () => {
  await Promise.all(stubs.map((stub) => stub.close()));
  stubs = [];
});

/** A setup whose list, computer and Ollama are the test's; the list has each row tried unless it says otherwise. */
async function setup(
  options: Omit<Partial<LocalModelSetupOptions>, "program"> & {
    readonly models?: readonly string[];
    readonly untried?: true;
    readonly program?: Partial<OllamaProgram>;
  } = {},
) {
  const stub = await startOllamaStub(options.models === undefined ? {} : { models: options.models });
  stubs.push(stub);
  const list = options.untried === true ? UNTRIED : TRIED;
  let installed = true;
  const { models: _models, untried: _untried, program, ...rest } = options;
  const local = createLocalModelSetup({
    computer: async () => MAC,
    pause: async (_ms, signal) => signal.throwIfAborted(),
    fetch: async (input, init) => (String(input) === LOCAL_MODEL_LIST_URL ? Response.json(list) : await stub.fetch(input, init)),
    ...rest,
    program: {
      installedAt: () => (installed ? "/Applications/Ollama.app" : undefined),
      command: "curl -fsSL https://ollama.com/install.sh | sh",
      automatic: true,
      downloadBytes: 240_000_000,
      install: async () => ({ code: 0, output: "" }),
      start: async () => true,
      ...program,
    },
  });
  const settled = async (): Promise<LocalModelStatus> => {
    await vi.waitFor(async () => expect((await local.status()).job?.state).not.toBe("running"), { timeout: 5_000 });
    // What the page is sent is what the contract says.
    return LocalModelStatusSchema.parse(await local.status());
  };
  return { stub, local, settled, installs: (value: boolean) => (installed = value) };
}

describe("a model on this computer", () => {
  it("is offered by what the computer is, and said to be here when Ollama has it", async () => {
    const { local } = await setup({ models: ["qwen3.5:9b"] });
    const status = LocalModelStatusSchema.parse(await local.status({ look: true }));
    expect(status).toMatchObject({
      computer: MAC,
      ollama: "running",
      offer: { model: "qwen3.5:9b", context: 32_768, firstSeconds: 25, here: true },
    });
    expect(status.job).toBeUndefined();
  });

  it("is not offered where nobody has tried one, or where none runs well, and the reason is said", async () => {
    expect((await (await setup({ untried: true })).local.status()).none).toEqual({ reason: "untried" });
    const none = await setup({ computer: async () => ({ memoryGb: 32 }) });
    expect(await none.local.status()).toMatchObject({ none: { reason: "no-graphics" } });
    await expect(none.local.download("qwen3.5:9b", async () => connection)).rejects.toThrow("not the model offered");
  });

  it("uses the release's own list when the repository's cannot be read, or is not a list", async () => {
    const bundled = LOCAL_MODEL_TABLE.models.some((row) => row.tried.shared !== null);
    for (const answer of [
      () => Promise.reject(new TypeError("fetch failed")),
      async () => Response.json({ version: 1, models: [{ model: "x" }] }),
    ]) {
      const local = createLocalModelSetup({ computer: async () => MAC, fetch: async () => await answer() });
      expect((await local.status()).none?.reason === "untried").toBe(!bundled);
    }
  });

  it("is downloaded, given room for a chat and connected", async () => {
    const { stub, local, settled } = await setup();
    // Connected only when the test lets it: until then the download is under way, however fast the computer.
    let allow: () => void = () => {};
    const allowed = new Promise<void>((resolve) => (allow = resolve));
    const connect = vi.fn(async () => {
      await allowed;
      return connection;
    });
    expect((await local.download("qwen3.5:9b", connect)).job?.state).toBe("running");
    allow();
    const { job } = await settled();
    expect(job).toMatchObject({
      state: "done",
      phase: "size",
      connection: { connectionId: "ollama", suggested: { main: "tavi-qwen3.5:9b-32k" } },
    });
    expect(connect).toHaveBeenCalledOnce();
    // The model itself is left as Ollama had it.
    expect(Object.fromEntries(stub.models)).toEqual({ "qwen3.5:9b": 4_096, "tavi-qwen3.5:9b-32k": 32_768 });
  });

  it("goes on from what came when the network is cut halfway, by itself", async () => {
    const { stub, local, settled } = await setup();
    stub.cutAfter = 300;
    await local.download("qwen3.5:9b", async () => connection);
    expect((await settled()).job?.state).toBe("done");
    // Four pulls of a file of 1,000, three hundred at a time: nothing was fetched twice.
    expect(stub.requests.filter((request) => request === "POST /api/pull")).toHaveLength(4);
    expect(stub.parts.get("qwen3.5:9b")).toBe(1_000);
  });

  it("gives up once nothing has come for long, keeps what did, and goes on from there when asked again", async () => {
    let at = 0;
    const { stub, local, settled } = await setup({
      now: () => at,
      patienceMs: 60_000,
      // Cut once after a part came, and then at once every time.
      pause: async (ms) => {
        at += ms;
        stubs[0]!.cutAfter = 0;
      },
    });
    stub.cutAfter = 300;
    await local.download("qwen3.5:9b", async () => connection);
    expect((await settled()).job).toMatchObject({ state: "failed", phase: "download", received: 300 });
    stub.cutAfter = undefined;
    await local.download("qwen3.5:9b", async () => connection);
    expect((await settled()).job?.state).toBe("done");
  });

  it("says why when Ollama refuses, and stops when asked, once", async () => {
    let release = (): void => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    const { local, settled } = await setup({ pause: async (_ms, signal) => await Promise.race([held, aborted(signal)]) });
    stubs[0]!.cutAfter = 0;
    await local.download("qwen3.5:9b", async () => connection);
    await vi.waitFor(async () => expect((await local.status()).job?.waiting).toBe(true));
    expect((await local.stop()).job).toMatchObject({ state: "stopped", phase: "download" });
    release();
    expect((await settled()).job?.state).toBe("stopped");
    const failing = await setup();
    await failing.local.download("qwen3.5:9b", async () => Promise.reject(new Error("the store is locked")));
    expect((await failing.settled()).job).toMatchObject({ state: "failed", phase: "size", message: "the store is locked" });
  });

  it("gives up at once on a refusal that will not pass", async () => {
    const { stub, local, settled } = await setup();
    stub.refuses = { status: 412, error: "this model requires a newer version of Ollama" };
    await local.download("qwen3.5:9b", async () => connection);
    expect((await settled()).job).toMatchObject({ state: "failed", message: expect.stringContaining("newer version of Ollama") });
    expect(stub.requests.filter((request) => request === "POST /api/pull")).toHaveLength(1);
  });

  it("connects nothing once it was stopped, though the model was already here", async () => {
    let release = (): void => {};
    const { stub, local, settled } = await setup();
    stub.beforeCreate = () => new Promise((resolve) => (release = resolve));
    const connect = vi.fn(async () => connection);
    await local.download("qwen3.5:9b", connect);
    await vi.waitFor(async () => expect((await local.status()).job?.phase).toBe("size"));
    expect((await local.stop()).job).toMatchObject({ state: "stopped", phase: "size" });
    release();
    expect((await settled()).job?.state).toBe("stopped");
    expect(connect).not.toHaveBeenCalled();
  });

  it("goes on being offered while its own download fills the disk, and once it is here", async () => {
    let freeDiskGb = 15;
    const { stub, local, settled } = await setup({ computer: async () => ({ ...MAC, freeDiskGb }), patienceMs: 0 });
    stub.cutAfter = 300;
    await local.download("qwen3.5:9b", async () => connection);
    freeDiskGb = 10;
    expect((await settled()).job?.state).toBe("failed");
    expect((await local.status({ look: true })).offer).toMatchObject({ model: "qwen3.5:9b", here: false });
    stub.cutAfter = undefined;
    await local.download("qwen3.5:9b", async () => connection);
    await settled();
    freeDiskGb = 3;
    expect((await local.status({ look: true })).offer).toMatchObject({ model: "qwen3.5:9b", here: true });
  });

  it("reckons the time left by what this try brings, not by what was here before it", async () => {
    let at = 0;
    const shown: (number | undefined)[] = [];
    const lines = [
      { status: "pulling manifest" },
      { status: "pulling", digest: "sha256:aa", total: 7_600_000_000 },
      { status: "pulling", digest: "sha256:aa", total: 7_600_000_000, completed: 5_000_000_000 },
      { status: "pulling", digest: "sha256:aa", total: 7_600_000_000, completed: 5_010_000_000 },
      { status: "success" },
    ].map((line) => new TextEncoder().encode(`${JSON.stringify(line)}\n`));
    const made = await setup({
      now: () => at,
      fetch: async (input, init) => {
        const url = String(input);
        if (url === LOCAL_MODEL_LIST_URL) return Response.json(TRIED);
        if (!url.endsWith("/api/pull")) return await made.stub.fetch(input, init);
        let next = 0;
        const pull = async (controller: ReadableStreamDefaultController<Uint8Array>): Promise<void> => {
          shown.push((await made.local.status()).job?.secondsLeft);
          at += 1_000;
          const line = lines[next++];
          if (line === undefined) controller.close();
          else controller.enqueue(line);
        };
        return new Response(new ReadableStream({ pull }, { highWaterMark: 0 }));
      },
    });
    await made.local.download("qwen3.5:9b", async () => connection);
    await made.settled();
    // 2.59 GB are left, and ten million bytes came in the last second.
    expect(shown.filter((seconds) => seconds !== undefined)).toContain(259);
    expect(Math.min(...shown.map((seconds) => seconds ?? Number.POSITIVE_INFINITY))).toBeGreaterThan(200);
  });

  it("runs one job at a time", async () => {
    const { stub, local, settled } = await setup();
    await Promise.all([local.download("qwen3.5:9b", async () => connection), local.download("qwen3.5:9b", async () => connection)]);
    await settled();
    expect(stub.requests.filter((request) => request === "POST /api/pull")).toHaveLength(1);
  });
});

describe("Ollama, where it is missing", () => {
  it("is installed by its own installer, started and waited for", async () => {
    const calls: string[] = [];
    const made = await setup({
      program: {
        install: async () => {
          calls.push("install");
          made.installs(true);
          // A Mac without rights to link the `ollama` command ends its installer so, with the app in place.
          return { code: 1, output: "" };
        },
        start: async () => {
          calls.push("start");
          made.stub.up = true;
          return true;
        },
      },
    });
    made.installs(false);
    made.stub.up = false;
    expect((await made.local.status()).ollama).toBe("missing");
    await made.local.install();
    const status = await made.settled();
    expect(status).toMatchObject({ ollama: "running", job: { state: "done" } });
    expect(calls).toEqual(["install", "start"]);
    // Asked again, there is nothing to do.
    await made.local.install();
    expect(calls).toHaveLength(2);
  });

  it("says how far its installer's download is, and how long the rest takes", async () => {
    let clock = 0;
    let finish = (): void => {};
    const finished = new Promise<void>((resolve) => (finish = resolve));
    let share: ((part: number) => void) | undefined;
    const made = await setup({
      now: () => clock,
      program: {
        install: async (_signal, onShare) => {
          share = onShare;
          await finished;
          made.installs(true);
          made.stub.up = true;
          return { code: 0, output: "" };
        },
      },
    });
    made.installs(false);
    made.stub.up = false;
    expect((await made.local.install()).job).toEqual({ state: "running", phase: "install" });
    share?.(0);
    clock = 10_000;
    share?.(0.25);
    expect((await made.local.status()).job).toEqual({
      state: "running",
      phase: "install",
      received: 60_000_000,
      total: 240_000_000,
      secondsLeft: 30,
    });
    finish();
    expect((await made.settled()).job).toMatchObject({ state: "done" });
  });

  it("is only started where it is installed", async () => {
    const install = vi.fn(async () => ({ code: 0, output: "" }));
    const made = await setup({ program: { install, start: async () => (made.stub.up = true) } });
    made.stub.up = false;
    expect((await made.local.status()).ollama).toBe("stopped");
    await made.local.install();
    expect((await made.settled()).ollama).toBe("running");
    expect(install).not.toHaveBeenCalled();
  });

  it("is the person's to install where the installer asks for a password, and its last words are said when it fails", async () => {
    const asks = await setup({ program: { automatic: false } });
    asks.installs(false);
    asks.stub.up = false;
    await expect(asks.local.install()).rejects.toThrow("run it in a terminal (curl -fsSL https://ollama.com/install.sh | sh)");
    const fails = await setup({ program: { install: async () => ({ code: 7, output: "downloading\nthe disk is full\n" }) } });
    fails.installs(false);
    fails.stub.up = false;
    await fails.local.install();
    expect((await fails.settled()).job).toMatchObject({
      state: "failed",
      phase: "install",
      message: expect.stringContaining("the disk is full"),
    });
  });
});

describe("Ollama's own program", () => {
  it("has its installer's last percentage read, and nothing else taken for one", () => {
    expect(shareSaid(">>> Downloading Ollama for macOS...\n")).toBeUndefined();
    expect(shareSaid("\r##           3.4%\r######      12.5%")).toBe(0.125);
    expect(shareSaid("####### 100.0%\n>>> Installing Ollama to /Applications...")).toBe(1);
  });

  it.skipIf(process.platform === "win32")("has what the installer says passed on as it comes", async () => {
    const shares: number[] = [];
    await run("/bin/sh", ["-c", "printf '10.0%%\\r' >&2; sleep 0.2; printf '55.5%%\\r' >&2"], new AbortController().signal, (share) =>
      shares.push(share),
    );
    expect(shares).toEqual([0.1, 0.555]);
  });

  it.each([
    ["darwin", "/Applications/Ollama.app", true, "curl -fsSL https://ollama.com/install.sh | sh"],
    ["darwin", "/opt/homebrew/bin/ollama", true, "curl -fsSL https://ollama.com/install.sh | sh"],
    ["linux", "/usr/local/bin/ollama", false, "curl -fsSL https://ollama.com/install.sh | sh"],
    ["win32", undefined, true, "irm https://ollama.com/install.ps1 | iex"],
    ["freebsd", undefined, false, undefined],
  ] as const)("on %s is found at %s", (platform, at, automatic, command) => {
    const program = ollamaProgram(platform, (path) => path === at);
    expect(program.installedAt()).toBe(at);
    expect(program).toMatchObject({ automatic, command });
  });

  it.skipIf(needsPosix(import.meta.url))("ends with all that its installer started when that is stopped", async () => {
    const stop = new AbortController();
    const ran = run("/bin/sh", ["-c", 'sleep 61.25 | sh -c "echo began; cat"'], stop.signal);
    const left = (): string => spawnSync("pgrep", ["-f", "sleep 61.25"], { encoding: "utf8" }).stdout.trim();
    await vi.waitFor(() => expect(left()).not.toBe(""));
    stop.abort();
    expect((await ran).code).not.toBe(0);
    await vi.waitFor(() => expect(left()).toBe(""));
  });
});

const aborted = (signal: AbortSignal): Promise<never> =>
  new Promise((_, reject) => signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true }));
