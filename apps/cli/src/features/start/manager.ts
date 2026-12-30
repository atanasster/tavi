import { userInfo } from "node:os";
import { join, posix } from "node:path";

import type { StepSystem } from "../onboard/steps.js";
import { serviceUnitPaths } from "../onboard/facts.js";

/**
 * This account's service manager, as `tavi start` and `tavi stop` use it: launchd, `systemctl --user` or Task Scheduler.
 * Each keeps a program running "now" from a file it does not read again, or "at login" from one that it does.
 */

export interface Ran {
  readonly code: number;
  readonly output: string;
  /** The command that gave `output`, for whoever is told that it failed. */
  readonly command: string;
}

export interface ServiceManager {
  readonly kind: "launchd" | "systemd" | "task";
  /** Where the file of one goes. */
  readonly path: (label: string, atLogin: boolean) => string;
  /** Where an administrator's own one would be, which this account may not change. */
  readonly systemPath: (label: string) => string | undefined;
  /** Whether there is one on this computer that this account may use. */
  readonly answers: () => Promise<boolean>;
  /** What it has of this name that comes from none of the files above: a name this data directory's own cannot take. */
  readonly others: (label: string) => Promise<string | undefined>;
  /** Starts it from its file, again where `changed`; one that runs as its file says is left alone. */
  readonly start: (label: string, atLogin: boolean, changed: boolean) => Promise<Ran | undefined>;
  /** Stops it until the next start or login. */
  readonly stop: (label: string, atLogin: boolean) => Promise<void>;
  /** Stops it, and starts it at no login. Its file is the caller's to remove. */
  readonly forget: (label: string, atLogin: boolean) => Promise<Ran | undefined>;
  /** Has it running with nobody signed in, where that is its own setting; the command to give by hand where refused. */
  readonly linger?: () => Promise<string | undefined>;
}

/** What Task Scheduler gives as the last result of a task that runs now. */
const TASK_RUNNING = '"267009"';

/** macOS keeps temporary folders under /private, and names them with it or without. */
const sameFile = (one: string, other: string): boolean => one.replace(/^\/private\//u, "/") === other.replace(/^\/private\//u, "/");

/** How long a program told to stop may take before one of the same name is started. */
const ENDING_MS = 20_000;
const LOOK_MS = 250;

export type ManagerSystem = Pick<StepSystem, "platform" | "home" | "env" | "dataDirectory" | "run" | "sleep" | "readText">;

/** Files of what runs now only: no login reads this folder. */
const nowOnly = (dataDirectory: string, file: string): string => join(dataDirectory, "service", file);

export function serviceManager(system: ManagerSystem, uid: number = process.getuid?.() ?? 0): ServiceManager | undefined {
  const run = async (command: string, ...args: readonly string[]): Promise<Ran> => ({
    ...(await system.run(command, args)),
    command: [command, ...args].join(" "),
  });
  /** The first command that failed; undefined when all went well. */
  const each = async (...commands: readonly (readonly [string, ...string[]])[]): Promise<Ran | undefined> => {
    for (const command of commands) {
      const ran = await run(...command);
      if (ran.code !== 0) return ran;
    }
    return undefined;
  };
  const paths = (label: string) => serviceUnitPaths(system.platform, label, system.home, system.env);
  const userPath = (label: string): string => paths(label)[0] ?? "";
  const systemPath = (label: string): string | undefined => paths(label)[1];

  if (system.platform === "darwin") {
    const domain = `gui/${String(uid)}`;
    const path = (label: string, atLogin: boolean) => (atLogin ? userPath(label) : nowOnly(system.dataDirectory, `${label}.plist`));
    /** The file a loaded job came from: launchd knows a job by its label alone, and another data directory's has the same one. */
    const loadedFrom = async (label: string): Promise<string | undefined> => {
      const ran = await run("launchctl", "print", `${domain}/${label}`);
      return ran.code === 0 ? (/^\s*path = (.+)$/mu.exec(ran.output)?.[1]?.trim() ?? label) : undefined;
    };
    const isFrom = (file: string | undefined, label: string, atLogin: boolean): boolean =>
      file !== undefined && sameFile(file, path(label, atLogin));
    const stop = async (label: string, atLogin: boolean): Promise<void> => {
      if (!isFrom(await loadedFrom(label), label, atLogin)) return;
      await run("launchctl", "bootout", `${domain}/${label}`);
      // It answers before the program has ended, and refuses another of its name until then.
      for (let waited = 0; waited < ENDING_MS && (await loadedFrom(label)) !== undefined; waited += LOOK_MS) await system.sleep(LOOK_MS);
    };
    return {
      kind: "launchd",
      path,
      systemPath,
      answers: async () => true,
      others: async (label) => {
        const file = await loadedFrom(label);
        return file === undefined || isFrom(file, label, true) || isFrom(file, label, false) ? undefined : file;
      },
      stop,
      start: async (label, atLogin, changed) => {
        if (changed) await stop(label, atLogin);
        else if (isFrom(await loadedFrom(label), label, atLogin)) return undefined;
        return await each(["launchctl", "bootstrap", domain, path(label, atLogin)]);
      },
      forget: async (label, atLogin) => {
        await stop(label, atLogin);
        return undefined;
      },
    };
  }

  if (system.platform === "win32") {
    const known = async (label: string) => (await run("schtasks", "/Query", "/TN", label)).code === 0;
    const path = (label: string) => userPath(label);
    const runs = async (label: string) =>
      (await run("schtasks", "/Query", "/TN", label, "/V", "/FO", "CSV", "/NH")).output.includes(TASK_RUNNING);
    const stop = async (label: string): Promise<void> => {
      await run("schtasks", "/End", "/TN", label);
      // The task allows no second, so a start before the first has ended is ignored.
      for (let waited = 0; waited < ENDING_MS && (await runs(label)); waited += LOOK_MS) await system.sleep(LOOK_MS);
    };
    return {
      kind: "task",
      path,
      systemPath: () => undefined,
      answers: async () => true,
      // Its file is where every data directory's is: one with no file there was made by somebody else.
      others: async (label) => ((await system.readText(path(label))) === undefined && (await known(label)) ? label : undefined),
      stop,
      start: async (label, _atLogin, changed) => {
        // Deleted in Task Scheduler, a task leaves its file, which starts nothing.
        const there = await known(label);
        if (changed && there) await stop(label);
        return await each(
          ...(changed || !there ? [["schtasks", "/Create", "/TN", label, "/XML", path(label), "/F"] as const] : []),
          // One that runs already is left alone: the task allows no second.
          ["schtasks", "/Run", "/TN", label],
        );
      },
      forget: async (label) => {
        if (!(await known(label))) return undefined;
        await stop(label);
        return await each(["schtasks", "/Delete", "/TN", label, "/F"]);
      },
    };
  }

  if (system.platform !== "linux") return undefined;
  const userctl = (...args: readonly string[]) => ["systemctl", "--user", ...args] as const;
  return {
    kind: "systemd",
    // systemd's own folder for units that a restart of the computer forgets.
    path: (label, atLogin) =>
      atLogin
        ? userPath(label)
        : posix.join(system.env?.["XDG_RUNTIME_DIR"] ?? `/run/user/${String(uid)}`, "systemd", "user", `${label}.service`),
    systemPath,
    // Absent in a container and where another init runs; there, but not this account's, after `su`.
    answers: async () => (await run(...userctl("show-environment"))).code === 0,
    others: async () => undefined,
    stop: async (label) => void (await run(...userctl("stop", label))),
    start: async (label, atLogin, changed) => {
      // One that failed several times in a row is refused another start until this, whatever was put right since.
      await run(...userctl("reset-failed", label));
      return await each(
        userctl("daemon-reload"),
        ...(atLogin ? [userctl("enable", label)] : []),
        userctl(changed ? "restart" : "start", label),
      );
    },
    forget: async (label, atLogin) => await each(userctl("stop", label), ...(atLogin ? [userctl("disable", label)] : [])),
    linger: async () => {
      // Asked first: turning on what is on already is refused too, where only an administrator may.
      if ((await system.readText(`/var/lib/systemd/linger/${userInfo().username}`)) !== undefined) return undefined;
      const ran = await run("loginctl", "--no-ask-password", "enable-linger");
      return ran.code === 0 ? undefined : "sudo loginctl enable-linger $USER";
    },
  };
}
