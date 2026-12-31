import type { StepSystem } from "../../src/features/onboard/steps.js";

/**
 * A service manager made here, which knows only the files and the commands it is given: launchd's, systemd's and Task
 * Scheduler's own rules, as far as `tavi start`, `tavi stop` and `tavi uninstall` lean on them.
 */

export type Platform = "darwin" | "linux" | "win32";
export const PARTS = { serve: "dev.tavi.serve", ui: "dev.tavi.ui", door: "dev.tavi.door", matter: "dev.tavi.matter" } as const;

/** A computer: its files, what its service manager runs, and what it would run after a restart and a login. `program` is Tavi's. */
export function computer(platform: Platform, dataDirectory: string, program = "/opt/tavi") {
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
    nodePath: `${program}/node/bin/node`,
    entryPath: `${program}/app/executable.mjs`,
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
