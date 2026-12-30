import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { PassThrough } from "node:stream";

import { coreEnglish } from "@tavi/contracts/locales/core";
import { temporaryDirectories } from "@tavi/test-support";
import { afterEach, describe, expect, it } from "vitest";

import { parseArgs } from "../../src/cli/parse.js";
import { createLinePrompter } from "../../src/features/onboard/prompter.js";
import type { Installation } from "../../src/features/plugins/packs-install.js";
import { serviceManager } from "../../src/features/start/manager.js";
import { startRecord } from "../../src/features/start/record.js";
import { bringUp } from "../../src/features/start/units.js";
import { uninstallCommand, type UninstallHooks } from "../../src/features/uninstall/client.js";
import { PATH_LINE_MARK, type ProgramSystem } from "../../src/features/uninstall/program.js";
import { computer, PARTS, type Platform } from "../start/computer.js";

const directories = temporaryDirectories();
afterEach(() => directories.cleanup());

/** The line `install.sh` adds for a folder. */
const pathLine = (folder: string): string =>
  `case ":$PATH:" in *":${folder}:"*) ;; *) export PATH="${folder}:$PATH" ;; esac ${PATH_LINE_MARK}\n`;

/** An install as the installer leaves it, started with `tavi start --login`, and the data beside it. */
async function installed(platform: Platform = "linux") {
  const root = directories.create("tavi-uninstall-");
  const home = join(root, ".tavi");
  const data = join(root, "data");
  const bin = platform === "win32" ? join(home, "bin") : join(root, ".local", "bin");
  for (const folder of [bin, data, join(home, "app", "node_modules", "playwright"), join(home, "node", "bin"), join(home, "app.old")])
    mkdirSync(folder, { recursive: true });
  writeFileSync(join(home, "app", "node_modules", "playwright", "cli.js"), "");
  writeFileSync(join(home, "tavi"), "#!/bin/sh\n");
  writeFileSync(platform === "win32" ? join(home, "node", "node.exe") : join(home, "node", "bin", "node"), "");
  mkdirSync(join(home, "cache"));
  for (const name of ["SHA256SUMS", "packs.json", `${"a1".repeat(32)}.tgz`]) writeFileSync(join(home, "cache", name), "");
  mkdirSync(join(root, "browsers"));
  mkdirSync(join(root, ".cache", "tavi", "compile", "v24"), { recursive: true });
  chmodSync(data, 0o700);
  writeFileSync(join(data, "memory"), "what it knows");
  if (platform === "win32") writeFileSync(join(bin, "tavi.cmd"), `@"${home}\\node\\node.exe" %*\r\n`);
  else symlinkSync(join(home, "tavi"), join(bin, "tavi"));
  writeFileSync(join(root, ".bashrc"), `alias ll="ls -l"\n${pathLine("$HOME/.local/bin")}`);

  const machine = computer(platform, data, home);
  const manager = serviceManager(machine.system, 7);
  if (manager === undefined) throw new Error("no service manager");
  for (const part of ["serve", "ui"] as const)
    await bringUp(manager, machine.system, { part, atLogin: true }, { record: startRecord(data), build: "1", again: false });

  const ran: string[] = [];
  const left: NodeJS.ProcessEnv[] = [];
  const program: ProgramSystem = {
    platform,
    home: root,
    env: { PATH: ["/usr/bin", bin].join(delimiter), PLAYWRIGHT_BROWSERS_PATH: join(root, "browsers") },
    run: async (name, args) => {
      ran.push([name, ...args].join(" "));
      return true;
    },
    leave: async (_script, env) => {
      left.push(env);
      return true;
    },
  };
  const installation: Installation = {
    kind: "managed",
    home,
    app: join(home, "app"),
    marker: { schema: 1, version: "1.0.0", releaseBase: "", packs: ["core"] },
    cliPackage: join(home, "app", "node_modules", "@tavi", "cli"),
  };
  let output = "";
  const io = { stdout: (text: string) => void (output += text), stderr: (text: string) => void (output += text), isTty: true };
  const uninstall = async (
    options: { yes?: boolean; deleteData?: boolean; dataDirectory?: string } = {},
    hooks: Partial<Record<keyof UninstallHooks, unknown>> = {},
    typed?: string,
  ) =>
    await uninstallCommand({ dataDirectory: data, yes: false, deleteData: false, ...options }, io, {
      system: machine.system,
      program,
      installation,
      remoteOwner: async () => undefined,
      running: async () => [],
      compiled: join(root, ".cache", "tavi", "compile"),
      ownerSays: async () => (machine.running.has(PARTS.serve) ? { service: true, doorOn: false, words: coreEnglish } : undefined),
      prompter: async () => {
        const input = new PassThrough();
        if (typed !== undefined) input.write(`${typed}\n`);
        return createLinePrompter({ input, write: () => undefined });
      },
      ...hooks,
    } as UninstallHooks);
  return { root, home, data, bin, env: program.env, machine, ran, left, uninstall, output: () => output };
}

describe("tavi uninstall", () => {
  it.each(["linux", "darwin"] as const)("leaves nothing but the data on %s", async (platform) => {
    const at = await installed(platform);
    expect(at.machine.runs()).toEqual([PARTS.serve, PARTS.ui]);
    expect(await at.uninstall({ yes: true })).toBe(0);
    expect(at.machine.runs()).toEqual([]);
    expect([...at.machine.files.keys()]).toEqual([]);
    at.machine.restart();
    expect(at.machine.runs()).toEqual([]);
    expect(readdirSync(at.root).sort()).toEqual([".bashrc", ".cache", ".local", "browsers", "data"]);
    expect(readdirSync(join(at.root, ".cache"))).toEqual([]);
    expect(readdirSync(at.bin)).toEqual([]);
    expect(readFileSync(join(at.root, ".bashrc"), "utf8")).toBe('alias ll="ls -l"\n');
    expect(readFileSync(join(at.data, "memory"), "utf8")).toBe("what it knows");
    // A later install asks again whether it starts at login.
    expect(startRecord(at.data).atLogin()).toBeUndefined();
    expect(readdirSync(at.data)).toEqual(["memory"]);
    expect(at.ran).toEqual([expect.stringMatching(/playwright\/cli\.js uninstall$/u)]);
    expect(at.output()).toContain(`Tavi is removed. Your data is still in ${at.data}`);
  });

  it("asks first, and removes nothing at a no", async () => {
    const at = await installed();
    expect(await at.uninstall({}, {}, "n")).toBe(0);
    expect(at.output()).toContain("Nothing was removed.");
    expect(at.output()).toContain(join(at.bin, "tavi"));
    expect(existsSync(join(at.home, "app"))).toBe(true);
    expect(at.machine.runs()).toEqual([PARTS.serve, PARTS.ui]);
    expect(await at.uninstall({}, {}, "y")).toBe(0);
    expect(existsSync(at.home)).toBe(false);
  });

  it("deletes the data only when told to", async () => {
    const at = await installed();
    writeFileSync(join(at.data, "tavi.sqlite"), "");
    expect(await at.uninstall({ yes: true, deleteData: true })).toBe(0);
    expect(existsSync(join(at.data, "tavi.sqlite"))).toBe(false);
    // Not Tavi's, and the lock that every reset leaves.
    expect(readdirSync(at.data)).toEqual(["memory", "owner.lock"]);
    expect(at.output()).toContain("left in place (not tavi's): memory");
    expect(at.output()).toContain("your data is deleted");
  });

  it("keeps the PATH line where other programs are found by it, and a `tavi` that is another install's", async () => {
    const at = await installed();
    writeFileSync(join(at.bin, "other"), "");
    const elsewhere = join(at.root, "elsewhere");
    mkdirSync(elsewhere);
    writeFileSync(join(elsewhere, "tavi"), "");
    expect(await at.uninstall({ yes: true })).toBe(0);
    expect(readdirSync(at.bin)).toEqual(["other"]);
    expect(readFileSync(join(at.root, ".bashrc"), "utf8")).toContain(PATH_LINE_MARK);
    expect(existsSync(join(elsewhere, "tavi"))).toBe(true);
  });

  it("takes out a service that somebody wrote for this program, and leaves another program's on the same data", async () => {
    const at = await installed();
    const unit = "/home/me/.config/systemd/user/dev.tavi.serve.service";
    const page = "/home/me/.config/systemd/user/dev.tavi.ui.service";
    at.machine.files.set(unit, `# mine\n${at.machine.files.get(unit)}`);
    at.machine.files.set(page, (at.machine.files.get(page) ?? "").replaceAll(at.home, "/src/tavi"));
    expect(await at.uninstall({ yes: true })).toBe(0);
    expect([...at.machine.files.keys()]).toEqual([page]);
    expect(at.machine.runs()).toEqual([PARTS.ui]);
  });

  it("changes nothing where root has to go first, or where Tavi goes on", async () => {
    const at = await installed();
    const path = "/etc/systemd/system/dev.tavi.serve.service";
    at.machine.files.set(path, at.machine.files.get("/home/me/.config/systemd/user/dev.tavi.serve.service") ?? "");
    expect(await at.uninstall({ yes: true })).toBe(4);
    expect(at.output()).toContain(`sudo systemctl disable --now dev.tavi.serve; sudo rm ${path}`);
    at.machine.files.delete(path);
    const byHand = async () => ({ service: false, doorOn: false, words: coreEnglish });
    expect(await at.uninstall({ yes: true }, { ownerSays: byHand })).toBe(4);
    expect(existsSync(join(at.home, "app"))).toBe(true);
  });

  it("leaves the program on Windows to one that waits for this to end", async () => {
    const at = await installed("win32");
    expect(await at.uninstall({ yes: true })).toBe(0);
    expect(at.machine.runs()).toEqual([]);
    expect(at.machine.tasks.size).toBe(0);
    // Its shell still reads it.
    expect(existsSync(join(at.bin, "tavi.cmd"))).toBe(true);
    expect(at.left).toHaveLength(1);
    expect(at.left[0]).toMatchObject({ TAVI_ENDING: String(process.pid), TAVI_HOME: at.home });
    expect(at.left[0]?.["TAVI_GONE"]?.split("|")).toEqual(
      [join("bin", "tavi.cmd"), "app", "app.old", "node", "tavi"]
        .concat(readdirSync(join(at.home, "cache")).map((name) => join("cache", name)))
        .map((name) => join(at.home, name))
        .concat(join(at.root, ".cache", "tavi", "compile")),
    );
    expect(at.left[0]?.["TAVI_ON_PATH"]).toBe(at.bin);
    // An installer begun now waits for the one that removes.
    expect(existsSync(join(at.home, ".install.lock"))).toBe(true);
  });

  it("takes nothing that a person keeps beside the program", async () => {
    const at = await installed();
    writeFileSync(join(at.home, "cache", "mine"), "");
    renameSync(join(at.home, "tavi"), join(at.home, "launcher"));
    mkdirSync(join(at.home, "tavi"));
    writeFileSync(join(at.home, "node", "bin", "node"), "");
    mkdirSync(join(at.home, "node.old"));
    expect(await at.uninstall({ yes: true })).toBe(0);
    expect(readdirSync(at.home).sort()).toEqual(["cache", "launcher", "node.old", "tavi"]);
    expect(readdirSync(join(at.home, "cache"))).toEqual(["mine"]);
  });

  it("refuses a folder that no installer marked, data that would go with the program, and another computer's Tavi", async () => {
    const at = await installed();
    const app = existsSync(join(at.home, "app"));
    const cliPackage = join(at.home, "app", "node_modules", "@tavi", "cli");
    expect(await at.uninstall({ yes: true }, { installation: { kind: "unmarked", home: at.home, cliPackage } })).toBe(4);
    expect(at.output()).toContain("Run the installer once more");
    expect(await at.uninstall({ yes: true }, { remoteOwner: async () => "kitchen" })).toBe(4);
    expect(at.output()).toContain("tavi uninstall --data-dir");
    const inside = join(at.home, "app", "data");
    expect(await at.uninstall({ yes: true, dataDirectory: inside })).toBe(4);
    expect(at.output()).toContain(`would go with it: ${inside}`);
    expect(existsSync(join(at.home, "app"))).toBe(app);
  });

  it("goes on for no Tavi of this program that still runs", async () => {
    const at = await installed();
    expect(await at.uninstall({ yes: true }, { running: async () => [{ pid: 41 }] })).toBe(4);
    expect(at.output()).toContain("(process 41)");
    const unit = "/home/me/.config/systemd/user/dev.tavi.serve.service";
    at.machine.files.set(unit, `ExecStart="${at.home}/node/bin/node" "${at.home}/app/x.mjs" "serve" "--data-dir" "/other"\n`);
    expect(await at.uninstall({ yes: true })).toBe(4);
    expect(at.output()).toContain(unit);
    expect(existsSync(join(at.home, "app"))).toBe(true);
    expect(existsSync(join(at.home, ".install.lock"))).toBe(false);
  });

  it("takes its own line out of a shell's file, byte for byte, and leaves another install's", async () => {
    const at = await installed();
    const real = join(at.root, "dotfiles");
    const before = Buffer.concat([Buffer.from([0x61, 0xe4, 0xcf, 0x0a]), Buffer.from(pathLine("$HOME/bin2"))]);
    writeFileSync(real, Buffer.concat([before, Buffer.from(pathLine("$HOME/.local/bin"))]), { mode: 0o600 });
    symlinkSync(real, join(at.root, ".zshrc"));
    // Set and empty is unset, as it is to the installer.
    at.env["ZDOTDIR"] = "";
    expect(await at.uninstall({ yes: true })).toBe(0);
    expect(readFileSync(real)).toEqual(before);
    expect(lstatSync(real).mode & 0o777).toBe(0o600);
    expect(lstatSync(join(at.root, ".zshrc")).isSymbolicLink()).toBe(true);
  });

  it("finds a command that this terminal's PATH lacks by the line that names its folder", async () => {
    const at = await installed();
    const folder = join(at.root, "my bin");
    mkdirSync(folder);
    renameSync(join(at.bin, "tavi"), join(folder, "tavi"));
    writeFileSync(join(at.root, ".bashrc"), pathLine(folder));
    expect(await at.uninstall({ yes: true })).toBe(0);
    expect(readdirSync(folder)).toEqual([]);
    expect(readFileSync(join(at.root, ".bashrc"), "utf8")).toBe("");
  });

  it.skipIf(process.getuid?.() === 0)("goes on where a file may not be changed, and says what is left", async () => {
    const at = await installed();
    chmodSync(at.bin, 0o500);
    try {
      expect(await at.uninstall({ yes: true })).toBe(4);
    } finally {
      chmodSync(at.bin, 0o700);
    }
    expect(at.output()).toContain(`except what this account could not take away:\n  ${join(at.bin, "tavi")}`);
    expect(existsSync(at.home)).toBe(false);
  });

  it("waits for no install that goes on, and needs an answer or --yes", async () => {
    const at = await installed();
    mkdirSync(join(at.home, ".install.lock"));
    writeFileSync(join(at.home, ".install.lock", "pid"), String(process.pid));
    expect(await at.uninstall({ yes: true })).toBe(4);
    expect(at.machine.runs()).toEqual([PARTS.serve, PARTS.ui]);
    expect(await at.uninstall({}, { prompter: undefined })).toBe(2);
    expect(at.output()).toContain("tavi uninstall --yes");
  });

  it("says how a Tavi that no installer put here goes", async () => {
    const at = await installed();
    const cliPackage = dirname(at.home);
    expect(await at.uninstall({ yes: true }, { installation: { kind: "source", cliPackage } })).toBe(4);
    expect(at.output()).toContain("runs from its source code");
    expect(await at.uninstall({ yes: true }, { installation: { kind: "package-manager", cliPackage } })).toBe(4);
    expect(at.output()).toContain("npm uninstall -g @tavi/cli");
  });

  it("reads its flags", () => {
    expect(parseArgs(["uninstall", "--yes", "--data-dir", "/d"])).toEqual({
      command: "uninstall",
      uninstall: { yes: true, deleteData: false, dataDirectory: "/d" },
    });
    expect(() => parseArgs(["uninstall", "now"])).toThrow("uninstall takes no arguments; got now");
  });
});
