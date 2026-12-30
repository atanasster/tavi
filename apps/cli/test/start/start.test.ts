import { readdirSync, readFileSync } from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";

import { coreEnglish } from "@tavi/contracts/locales/core";
import { sha256Hex } from "@tavi/node-kit";
import { temporaryDirectories } from "@tavi/test-support";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { parseArgs } from "../../src/cli/parse.js";
import { startCommand, stopCommand, type OwnerSays, type StartHooks } from "../../src/features/start/client.js";
import { createLinePrompter } from "../../src/features/onboard/prompter.js";
import { userScopeRunner, type StepSystem } from "../../src/features/onboard/steps.js";
import { renderServiceUnit } from "../../src/features/service/unit.js";

/**
 * `tavi start` and `tavi stop` against a service manager made here, which knows only the files and the commands it is
 * given: launchd's, systemd's and Task Scheduler's own rules, as far as these two lean on them.
 */

const directories = temporaryDirectories();
afterEach(() => directories.cleanup());

type Platform = "darwin" | "linux" | "win32";
const PARTS = { serve: "dev.tavi.serve", ui: "dev.tavi.ui", door: "dev.tavi.door" } as const;

/** A computer: its files, what its service manager runs, and what it would run after a restart and a login. */
function computer(platform: Platform, dataDirectory: string) {
  /** The file launchd loaded each job from. */
  const from = new Map<string, string>();
  const files = new Map<string, string>();
  /** What runs, by label, with the arguments it was started with. */
  const running = new Map<string, string>();
  const enabled = new Set<string>();
  const tasks = new Map<string, string>();
  const commands: string[] = [];
  const refusals = new Map<string, string>();
  const ok = { code: 0, output: "" };
  const no = (output = "") => ({ code: 1, output });
  const unitAt = (label: string): string | undefined =>
    files.get(`/home/me/.config/systemd/user/${label}.service`) ?? files.get(`/run/user/7/systemd/user/${label}.service`);

  const run = async (command: string, args: readonly string[]) => {
    const line = [command, ...args].join(" ");
    commands.push(line);
    for (const [part, output] of refusals) if (line.includes(part)) return no(output);
    if (command === "launchctl") {
      const label = String(args[1]).split("/").at(-1) ?? "";
      if (args[0] === "print")
        return running.has(label)
          ? { code: 0, output: `gui/7/${label} = {\n\tactive count = 1\n\tpath = ${from.get(label) ?? "?"}\n}` }
          : no("Could not find service");
      if (args[0] === "bootout") return running.delete(label) ? ok : no();
      const path = String(args[2]);
      const text = files.get(path);
      const named = /([^/]+)\.plist$/u.exec(path)?.[1] ?? "";
      if (text === undefined || running.has(named)) return no("Bootstrap failed: 5: Input/output error");
      running.set(named, text);
      from.set(named, path);
      return ok;
    }
    if (command === "schtasks") {
      const label = String(args[2]);
      if (args[0] === "/Query") return tasks.has(label) ? { code: 0, output: running.has(label) ? '"267009"' : '"267014"' } : no();
      if (args[0] === "/Create") {
        tasks.set(label, files.get(String(args[4])) ?? "");
        return ok;
      }
      if (args[0] === "/Run") {
        if (!running.has(label)) running.set(label, tasks.get(label) ?? "");
        return tasks.has(label) ? ok : no();
      }
      if (args[0] === "/End") return running.delete(label) ? ok : no();
      if (args[0] === "/Delete") return tasks.delete(label) ? ok : no();
      return no(`unexpected ${line}`);
    }
    if (command === "loginctl") return ok;
    const [, verb, label = ""] = args;
    if (verb === "daemon-reload" || verb === "show-environment" || verb === "reset-failed") return ok;
    if (verb === "stop") {
      running.delete(label);
      return ok;
    }
    if (unitAt(label) === undefined) return no(`Unit ${label}.service not found.`);
    if (verb === "enable") enabled.add(label);
    if (verb === "disable") enabled.delete(label);
    if (verb === "start" && !running.has(label)) running.set(label, unitAt(label) ?? "");
    if (verb === "restart") running.set(label, unitAt(label) ?? "");
    return ok;
  };

  const system: StepSystem = {
    platform,
    home: "/home/me",
    env: { XDG_RUNTIME_DIR: "/run/user/7", LOCALAPPDATA: "/home/me/AppData/Local" },
    windowsUser: "S-1-5-21-1",
    dataDirectory,
    nodePath: "/opt/tavi/node/bin/node",
    entryPath: "/opt/tavi/app/executable.mjs",
    run,
    sleep: async () => undefined,
    readText: async (path) => files.get(path),
    writeText: async (path, text) => void files.set(path, text.replace(/^\ufeff/u, "")),
    remove: async (path) => void files.delete(path),
  };
  /** A restart of the computer, then a login. */
  const restart = (): void => {
    running.clear();
    for (const path of [...files.keys()]) if (path.startsWith("/run/")) files.delete(path);
    for (const [path, text] of files) {
      const label = /LaunchAgents\/(.+)\.plist$/u.exec(path)?.[1];
      if (label === undefined) continue;
      running.set(label, text);
      from.set(label, path);
    }
    for (const label of enabled) running.set(label, unitAt(label) ?? "");
    for (const [label, text] of tasks) if (text.includes("<LogonTrigger>")) running.set(label, text);
  };
  return { files, running, enabled, tasks, commands, refusals, system, restart, runs: () => [...running.keys()].sort() };
}

let dataDirectory: string;
beforeEach(() => {
  dataDirectory = directories.create("tavi-start-");
});

function harness(platform: Platform, extra: Partial<StartHooks> = {}, shared?: ReturnType<typeof computer>) {
  // Two data directories of one computer share its service manager.
  const machine = shared === undefined ? computer(platform, dataDirectory) : { ...shared, system: { ...shared.system, dataDirectory } };
  const here = dataDirectory;
  const state = {
    /** Somebody ran `tavi serve` in a terminal, or a service of another name does. */
    beside: undefined as "hand" | "service" | "older" | undefined,
    /** Looks at the owner that find it still starting. */
    startingFor: 0,
    doorOn: false,
    hubPort: undefined as number | undefined,
    /** Ports that other programs listen at. */
    busy: new Set<number>(),
    build: "1.0.0",
    /** Looks at the page before it listens. */
    pageAfter: 2,
  };
  const runsHere = (label: string): string | undefined => {
    const text = machine.running.get(label);
    return text?.includes(here) === true ? text : undefined;
  };
  const recorded: string[] = [];
  const opened: string[] = [];
  let out = "";
  let err = "";
  const portOf = (text: string): number => Number(/--port\D{1,24}(\d+)/u.exec(text)?.[1] ?? state.hubPort ?? 8790);
  const hooks: StartHooks = {
    system: machine.system,
    ownerSays: async (): Promise<OwnerSays | undefined> => {
      if (state.beside === "older") return "outdated";
      if (state.beside === undefined && runsHere(PARTS.serve) === undefined) return undefined;
      if (state.startingFor > 0) {
        state.startingFor -= 1;
        return { why: "not yet" };
      }
      return {
        service: state.beside !== "hand",
        doorOn: state.doorOn,
        words: coreEnglish,
        ...(state.hubPort === undefined ? {} : { hubPort: state.hubPort }),
      };
    },
    recordService: async (label) => void recorded.push(label),
    pageAnswers: async (origin) => {
      const page = runsHere(PARTS.ui);
      if (page === undefined || origin !== `http://127.0.0.1:${portOf(page)}` || state.busy.has(portOf(page))) return false;
      state.pageAfter -= 1;
      return state.pageAfter < 0;
    },
    portFree: async (port) => {
      const page = machine.running.get(PARTS.ui);
      return !state.busy.has(port) && !(page !== undefined && portOf(page) === port);
    },
    openBrowser: async (url) => {
      opened.push(url);
      return true;
    },
    remoteOwner: async () => undefined,
    ...extra,
  };
  const io = (isTty: boolean) => ({ stdout: (text: string) => void (out += text), stderr: (text: string) => void (err += text), isTty });
  const answering = (typed: string): NonNullable<StartHooks["prompter"]> => {
    return async () => {
      const input = new PassThrough();
      input.end(typed);
      return createLinePrompter({ input, write: (text) => void (out += text) });
    };
  };
  return {
    machine,
    dataDirectory: here,
    state,
    recorded,
    opened,
    start: async (options: { login?: boolean; port?: number; printUrl?: boolean } = {}, typed?: string) => {
      out = "";
      err = "";
      return await startCommand({ printUrl: false, dataDirectory: here, ...options }, io(typed !== undefined), {
        ...hooks,
        build: state.build,
        ...(typed === undefined ? {} : { prompter: answering(typed) }),
      });
    },
    stop: async (forget = false) => {
      out = "";
      err = "";
      return await stopCommand({ forget, dataDirectory: here }, io(false), hooks);
    },
    out: () => out,
    err: () => err,
  };
}

const BOTH = [PARTS.serve, PARTS.ui].sort();

describe.each<Platform>(["darwin", "linux", "win32"])("tavi start on %s", (platform) => {
  it("asks once whether to start at login, runs the owner and its page, and is there after a restart", async () => {
    const { machine, start, out, recorded, opened } = harness(platform);
    expect(await start({}, "\n")).toBe(0);
    expect(out()).toContain("Start Tavi by itself whenever you log in?");
    expect(out()).toContain("✓ Tavi is running, and starts by itself when you log in.");
    expect(machine.runs()).toEqual(BOTH);
    expect(recorded).toEqual([PARTS.serve]);
    expect(opened).toHaveLength(1);
    machine.restart();
    expect(machine.runs()).toEqual(BOTH);
    expect(await start({}, "")).toBe(0);
    expect(out()).not.toContain("Start Tavi by itself whenever");
    expect(opened).toHaveLength(2);
  });

  it("adds nothing to the login on a no, or without a terminal to ask at, and is gone after a restart", async () => {
    for (const typed of ["n\n", undefined]) {
      dataDirectory = directories.create("tavi-start-");
      const { machine, start, stop, out, recorded } = harness(platform);
      expect(await start({}, typed)).toBe(0);
      expect(out()).toContain("Tavi is running, until you log out or this computer restarts.");
      expect(recorded).toEqual([]);
      expect(machine.runs()).toEqual(BOTH);
      machine.restart();
      expect(machine.runs()).toEqual([]);
      // A no is kept; where nobody could be asked, the next one who can is.
      expect(await start({}, typed === undefined ? "n\n" : "")).toBe(0);
      expect(out().includes("whenever you log in?")).toBe(typed === undefined);
      expect(machine.runs()).toEqual(BOTH);
      expect(await stop()).toBe(0);
      expect(machine.files.size + machine.tasks.size).toBe(0);
    }
  });

  it("adds it to the login later, and takes it out again", async () => {
    const { machine, start, stop, out } = harness(platform);
    expect(await start({ login: false })).toBe(0);
    expect(await start({ login: true })).toBe(0);
    machine.restart();
    expect(machine.runs()).toEqual(BOTH);
    expect(await stop()).toBe(0);
    expect(out()).toContain("until you log in again");
    expect(machine.runs()).toEqual([]);
    machine.restart();
    expect(machine.runs()).toEqual(BOTH);
    expect(await stop(true)).toBe(0);
    expect(out()).toContain("Tavi is stopped. `tavi start` starts it again.");
    machine.restart();
    expect(machine.runs()).toEqual([]);
    expect(machine.files.size + machine.tasks.size).toBe(0);
    expect(await stop()).toBe(0);
    expect(out()).toContain("Tavi is not running.");
  });

  it("runs the door too once it is on", async () => {
    const { machine, state, start } = harness(platform);
    await start({ login: true });
    state.doorOn = true;
    await start();
    expect(machine.runs()).toEqual([...BOTH, PARTS.door].sort());
    machine.restart();
    expect(machine.runs()).toContain(PARTS.door);
  });

  it("leaves what runs alone, and starts it again after an upgrade", async () => {
    const { machine, state, start } = harness(platform);
    await start({ login: true });
    const mark = (): void => {
      for (const label of BOTH) machine.running.set(label, `${machine.running.get(label) ?? ""}<!-- since -->`);
    };
    const since = (): boolean[] => BOTH.map((label) => machine.running.get(label)?.includes("since") === true);
    mark();
    await start();
    expect(since()).toEqual([true, true]);
    state.build = "1.1.0";
    await start();
    expect(since()).toEqual([false, false]);
    mark();
    await start();
    expect(since()).toEqual([true, true]);
  });

  it("waits for a Tavi that is still starting, and never cuts it off", async () => {
    const { machine, state, start } = harness(platform);
    await start({ login: true });
    machine.commands.length = 0;
    state.startingFor = 5;
    expect(await start()).toBe(0);
    expect(machine.commands.filter((line) => /bootout|restart|\/End/u.test(line))).toEqual([]);
  });

  it("makes good an upgrade that ended half way", async () => {
    const { machine, state, start } = harness(platform);
    await start({ login: true });
    for (const label of BOTH) machine.running.set(label, `${machine.running.get(label) ?? ""}<!-- old -->`);
    state.build = "1.1.0";
    const refused = platform === "darwin" ? "bootstrap" : platform === "linux" ? "restart" : "/Run";
    machine.refusals.set(refused, "not now");
    expect(await start()).toBe(4);
    machine.refusals.clear();
    expect(await start()).toBe(0);
    expect(BOTH.map((label) => machine.running.get(label)?.includes("<!-- old -->"))).toEqual([false, false]);
  });

  it("gives the page the next free port where another program has its own, and never opens that program's", async () => {
    const { machine, state, start, opened, dataDirectory: here } = harness(platform);
    state.busy = new Set([8790, 8791]);
    expect(await start({ login: true })).toBe(0);
    expect(opened[0]).toContain("http://127.0.0.1:8792/#");
    expect(JSON.parse(readFileSync(join(here, "service", "start.json"), "utf8"))).toMatchObject({ port: 8792 });
    machine.restart();
    expect(await start()).toBe(0);
    expect(opened[1]).toContain("http://127.0.0.1:8792/#");
    // After a restart another program was there first.
    state.busy = new Set([8792]);
    machine.restart();
    expect(await start()).toBe(0);
    expect(opened[2]).toContain("http://127.0.0.1:8793/#");
    machine.restart();
    state.busy = new Set([9000]);
    expect(await start({ port: 9000 })).toBe(4);
    expect(opened).toHaveLength(3);
  });

  it("puts a service that was taken out elsewhere back only when it is told to again", async () => {
    const { machine, start, out } = harness(platform);
    await start({ login: true });
    for (const kept of [machine.files, machine.tasks, machine.running, machine.enabled]) kept.clear();
    expect(await start({}, "n\n")).toBe(0);
    expect(out()).toContain("whenever you log in?");
    machine.restart();
    expect(machine.runs()).toEqual([]);
  });

  it("leaves a service that a person changed as they have it", async () => {
    const { machine, start, stop, out, err } = harness(platform);
    await start({ login: true });
    const [path, text] = [...machine.files].find(([file]) => file.includes(PARTS.serve)) ?? ["", ""];
    const theirs = `${text}\n<!-- --low-memory -->`;
    machine.files.set(path, theirs);
    expect(await start({ login: false })).toBe(0);
    expect(machine.files.get(path)).toBe(theirs);
    expect(out().replaceAll("\n", " ")).toContain("was not written by `tavi start`, so it stays");
    expect(await stop(true)).toBe(4);
    expect(err()).toContain(path);
    expect(machine.runs()).toEqual([]);
    expect([...machine.files]).toEqual([[path, theirs]]);
  });

  it("opens its page on a service of another name, and adds none beside it", async () => {
    const { machine, state, start, out } = harness(platform);
    state.beside = "service";
    expect(await start({}, "")).toBe(0);
    expect(out()).toContain("set up another way");
    expect(machine.runs()).toEqual([PARTS.ui]);
  });

  it("puts nothing beside an older Tavi that somebody started by hand", async () => {
    const { machine, state, start, err } = harness(platform);
    state.beside = "older";
    expect(await start({ login: true })).toBe(4);
    expect(err()).toContain("An older Tavi is running");
    expect(machine.files.size).toBe(0);
  });

  it("opens its page on a Tavi that somebody started by hand, and adds nothing to the login", async () => {
    const { machine, state, start, stop, out, err, opened } = harness(platform);
    state.beside = "hand";
    expect(await start({}, "")).toBe(0);
    expect(out()).toContain("started by hand with `tavi serve`");
    expect(machine.runs()).toEqual([PARTS.ui]);
    expect(opened).toHaveLength(1);
    expect(await stop()).toBe(4);
    expect(err()).toContain("it was not started by `tavi start`");
    expect(machine.runs()).toEqual([]);
  });

  it("never writes over the service of another data directory", async () => {
    const { machine, start, err } = harness(platform);
    const kind = platform === "darwin" ? "launchd" : platform === "linux" ? "systemd" : "task";
    const path = {
      darwin: "/home/me/Library/LaunchAgents/dev.tavi.serve.plist",
      linux: "/home/me/.config/systemd/user/dev.tavi.serve.service",
      win32: "/home/me/AppData/Local/tavi-service/dev.tavi.serve.xml",
    }[platform];
    const theirs = renderServiceUnit({
      kind,
      nodePath: "/n",
      executablePath: "/t",
      dataDirectory: "/data/other",
      label: PARTS.serve,
      ...(kind === "systemd" ? { systemd: { scope: "user" } } : {}),
      windowsUser: "S-1-5-21-1",
    });
    machine.files.set(path, theirs);
    expect(await start({ login: true })).toBe(4);
    expect(err().replaceAll("\n", " ")).toContain("keeps another Tavi running");
    expect([...machine.files]).toEqual([[path, theirs]]);
    expect(machine.runs()).toEqual([]);
  });

  it("starts the service that setup wrote as it is, and does not write it again", async () => {
    const { machine, start } = harness(platform);
    await start({ login: true });
    const written = [...machine.files].find(([path]) => path.includes(PARTS.serve));
    const [path, text] = written ?? ["", ""];
    const own = text.replace("/opt/tavi/node/bin/node", "/usr/bin/node");
    // As setup leaves it: the file and the service, and no record of `tavi start`'s own.
    dataDirectory = directories.create("tavi-start-");
    const other = harness(platform);
    const theirs = own.replaceAll(machine.system.dataDirectory, dataDirectory);
    other.machine.files.set(path, theirs);
    if (platform === "win32") other.machine.tasks.set(PARTS.serve, theirs);
    expect(await other.start({}, "")).toBe(0);
    expect(other.machine.files.get(path)).toBe(theirs);
    expect(other.machine.running.get(PARTS.serve)).toBe(theirs);
    expect(other.out()).toContain("starts by itself when you log in");
  });

  it("says which command failed", async () => {
    const { machine, start, err } = harness(platform);
    machine.refusals.set(platform === "darwin" ? "bootstrap" : platform === "linux" ? "daemon-reload" : "/Create", "no bus here");
    expect(await start({ login: true })).toBe(4);
    expect(err()).toContain("failed: no bus here");
    // Nothing is left for a login to try.
    expect(machine.files.size).toBe(0);
  });
});

describe("tavi start", () => {
  it("prints a link that works for ten minutes where it is asked to, or where no browser opens", async () => {
    const { start, out } = harness("linux", { openBrowser: async () => false });
    const before = Date.now();
    expect(await start({ login: false })).toBe(0);
    const token = /http:\/\/127\.0\.0\.1:8790\/#(\S+)/u.exec(out())?.[1] ?? "";
    const links = join(dataDirectory, "ui", "links");
    const name = sha256Hex(token);
    const [origin, expiresAt] = readFileSync(join(links, name), "utf8").split("\n");
    expect(origin).toBe("http://127.0.0.1:8790");
    expect(Number(expiresAt)).toBeGreaterThanOrEqual(before + 10 * 60_000);
    expect(token).toHaveLength(43);
    expect(readdirSync(links).some((left) => left.includes(token))).toBe(false);
  });

  it("refuses where this computer uses a Tavi elsewhere, and where no service manager is", async () => {
    const remote = harness("darwin", { remoteOwner: async () => "me@mini" });
    expect(await remote.start({ login: true })).toBe(4);
    expect(remote.err()).toContain("This computer uses the Tavi on me@mini");
    const { machine } = harness("linux");
    const bsd = harness("linux", { system: { ...machine.system, platform: "freebsd" } });
    expect(await bsd.start({ login: true })).toBe(4);
    expect(bsd.err()).toContain("no service manager");
    expect(await remote.stop()).toBe(4);
    expect(remote.err()).toContain("Stop it there");
    // Linux in a container, or under another init.
    const bare = harness("linux");
    bare.machine.refusals.set("show-environment", "");
    expect(await bare.start({ login: true })).toBe(4);
    expect(bare.err()).toContain("no service manager");
    expect(bare.machine.files.size).toBe(0);
  });

  it("on a Mac, tells the Tavi of another data directory from its own, which has the same name", async () => {
    const one = harness("darwin");
    await one.start({ login: false });
    dataDirectory = directories.create("tavi-start-");
    const other = harness("darwin", {}, one.machine);
    const running = one.machine.running.get(PARTS.serve);
    expect(await other.start({ login: true })).toBe(4);
    expect(other.err().replaceAll("\n", " ")).toContain("keeps another Tavi running");
    expect(await other.stop()).toBe(0);
    expect(other.out()).toContain("Tavi is not running.");
    expect(one.machine.running.get(PARTS.serve)).toBe(running);
  });

  it("says at once that Windows waits for somebody to sign in", async () => {
    const machine = computer("win32", dataDirectory);
    const asked = machine.system.run;
    let slept = 0;
    const system = {
      ...machine.system,
      sleep: async (ms: number) => void (slept += ms),
      run: async (command: string, args: readonly string[]) =>
        args.includes("/V") ? { code: 0, output: '"267011"' } : await asked(command, args),
    };
    const waiting = harness("win32", { system, ownerSays: async () => undefined });
    expect(await waiting.start({ login: true })).toBe(4);
    expect(waiting.err()).toContain("once you sign in");
    expect(slept).toBeLessThan(10_000);
  });

  it("says how to keep it running after a logout where this account may not decide it", async () => {
    const { machine, start, out } = harness("linux");
    machine.refusals.set("enable-linger", "Access denied");
    expect(await start({ login: true })).toBe(0);
    expect(out()).toContain("sudo loginctl enable-linger $USER");
    machine.files.set(`/var/lib/systemd/linger/${userInfo().username}`, "");
    expect(await start({ login: true })).toBe(0);
    expect(out()).not.toContain("enable-linger");
  });

  it("leaves everything when the question is", async () => {
    const { machine, start } = harness("darwin");
    expect(await start({}, "\u0003")).toBe(130);
    expect(machine.files.size).toBe(0);
  });

  it("reads its flags", () => {
    expect(parseArgs(["start", "--login", "--port", "9000"])).toMatchObject({ start: { login: true, port: 9000, printUrl: false } });
    expect(parseArgs(["start", "--no-login"])).toMatchObject({ start: { login: false } });
    expect(parseArgs(["stop", "--no-login"])).toMatchObject({ stop: { forget: true } });
    expect(() => parseArgs(["start", "--login", "--no-login"])).toThrow("opposite");
    expect(() => parseArgs(["start", "--port", "80"])).toThrow("1024-65535");
  });
});

describe("the service step's runner", () => {
  it("lets this account's units outlive its login, and runs no other loginctl", async () => {
    await expect(userScopeRunner("loginctl", ["enable-linger", "someone"])).rejects.toThrow(/service step runs only/u);
    await expect(userScopeRunner("loginctl", ["--no-ask-password", "enable-linger", "someone"])).rejects.toThrow(/service step/u);
  });
});
