import { VISION_MODELS, VISION_TIERS, visionTierOf } from "@tavi/contracts";
import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { temporaryDirectories } from "@tavi/test-support";
import { afterEach, describe, expect, it } from "vitest";

import { parseArgs } from "../../src/cli/parse.js";
import { EXIT, main } from "../../src/main.js";
import { modelsCommand } from "../../src/features/models/client.js";
import { visionSetupLines, visionSetupPlan } from "../../src/features/models/vision-setup.js";

const directories = temporaryDirectories();
afterEach(() => directories.cleanup());

/** `tavi setup vision`: the model for this machine's memory, pinned by size and SHA-256, and how to serve it. */

const GIB = 1024 ** 3;
/** The models folder under `/data`, as this platform writes it. */
const DIR = join("/data", "vision", "models");
const at = (name: string): string => join(DIR, name);

describe("the vision model a machine is offered", () => {
  it("is its memory's tier", () => {
    expect(visionTierOf(2 * GIB)).toBe("2gb");
    expect(visionTierOf(4 * GIB)).toBe("4gb");
    expect(visionTierOf(8 * GIB)).toBe("8gb");
    expect(visionTierOf(16 * GIB)).toBe("16gb");
    expect(visionTierOf(64 * GIB)).toBe("16gb");
  });

  it("names only permissively licensed models, each file pinned by size and SHA-256, none yet measured", () => {
    for (const tier of VISION_TIERS) {
      const choice = VISION_MODELS[tier];
      expect(["Apache-2.0", "MIT"]).toContain(choice.licence);
      for (const file of [choice.model, choice.projector]) {
        expect(file.sha256).toMatch(/^[0-9a-f]{64}$/);
        expect(file.bytes).toBeGreaterThan(0);
        expect(file.name).toMatch(/\.gguf$/);
      }
      expect(choice.measured).toBe(false);
    }
  });

  it("fetches, checks, serves and connects it, and says it is provisional", () => {
    const plan = visionSetupPlan({ totalBytes: 4 * GIB, platform: "linux", arch: "arm64", dataDirectory: "/data" });
    const choice = VISION_MODELS["4gb"];
    expect(plan).toMatchObject({ tier: "4gb", tierFrom: "memory", platform: "linux-arm64", directory: DIR });
    expect(plan.commands).toEqual([
      `mkdir -p '${DIR}'`,
      `curl -fL -o '${at(choice.model.name)}' https://huggingface.co/${choice.repository}/resolve/main/${choice.model.name}`,
      `curl -fL -o '${at(choice.projector.name)}' https://huggingface.co/${choice.repository}/resolve/main/${choice.projector.name}`,
      `echo '${choice.model.sha256}  ${at(choice.model.name)}' | sha256sum -c -`,
      `echo '${choice.projector.sha256}  ${at(choice.projector.name)}' | sha256sum -c -`,
      `llama-server -m '${at(choice.model.name)}' --mmproj '${at(choice.projector.name)}' -c 16384 --port 9941 --alias qwen3.5-2b --jinja`,
      // Its own connection and the vision role; on a board's tier its one model, the default too, which Home reads the camera with.
      "tavi models add vision --base-url http://127.0.0.1:9941/v1 --model qwen3.5-2b --local-only",
      "tavi models set-role vision --connection vision --model qwen3.5-2b",
      "tavi models set-default --connection vision --model qwen3.5-2b",
    ]);
    const lines = visionSetupLines(plan).join("\n");
    expect(plan.board).toBe(true);
    expect(lines).toContain("/model vision qwen3.5-2b");
    expect(lines).toContain("Qwen3.5 2B (Apache-2.0)");
    expect(lines).toContain("Provisional");
    // A Mac checks with shasum; a named tier is said to be one.
    const mac = visionSetupPlan({ totalBytes: 32 * GIB, platform: "darwin", arch: "arm64", dataDirectory: "/d", tier: "8gb" });
    expect(mac).toMatchObject({ tier: "8gb", tierFrom: "flag" });
    expect(mac.commands.some((command) => command.endsWith("| shasum -a 256 -c -"))).toBe(true);
    expect(visionSetupLines(mac)[0]).toContain("named with --tier");
    // A larger machine is served a context for Tavi's full tools, a board one for the device profile's.
    expect(mac.commands.some((command) => command.includes("-c 65536 "))).toBe(true);
    // Above a board's tiers the default stays; a GPU the chat model shares: the CPU flags; WSL: its memory is the VM's.
    expect(mac.board).toBe(false);
    expect(mac.commands.some((command) => command.startsWith("tavi models set-default"))).toBe(false);
    const macLines = visionSetupLines(mac).join("\n");
    expect(macLines).toContain("-ngl 0 --no-mmproj-offload");
    expect(macLines).toContain("not the vision role");
    expect(lines).not.toContain("This is WSL");
    const wsl = visionSetupPlan({ totalBytes: 8 * GIB, platform: "linux", arch: "x64", dataDirectory: "/d", wsl: true });
    expect(visionSetupLines(wsl).join("\n")).toContain("This is WSL: it reads the memory WSL gives its VM");
    expect(lines).toContain("16K context (enough for the compact tools of the device profile");
  });

  it("prints PowerShell's commands on Windows, and quotes a path with an apostrophe for each shell", () => {
    const windows = visionSetupPlan({ totalBytes: 2 * GIB, platform: "win32", arch: "x64", dataDirectory: join("C:", "O'Neil") });
    const choice = VISION_MODELS["2gb"];
    const directory = join("C:", "O'Neil", "vision", "models");
    const doubled = (path: string): string => `'${path.replaceAll("'", "''")}'`;
    expect(windows.commands[0]).toBe(`New-Item -ItemType Directory -Force -Path ${doubled(directory)}`);
    expect(windows.commands[1]).toMatch(/^curl\.exe -fL -o /u);
    expect(windows.commands[3]).toBe(
      `if ((Get-FileHash -Algorithm SHA256 ${doubled(join(directory, choice.model.name))}).Hash -ne '${choice.model.sha256}') { throw 'FAILED: ${choice.model.name}' }`,
    );
    const linux = visionSetupPlan({ totalBytes: 2 * GIB, platform: "linux", arch: "arm64", dataDirectory: "/o'neil" });
    const escaped = join("/o'neil", "vision", "models", choice.model.name).replaceAll("'", "'\\''");
    expect(linux.commands[3]).toBe(`echo '${choice.model.sha256}  ${escaped}' | sha256sum -c -`);
  });
});

describe("tavi setup vision's arguments", () => {
  it("is a models action of its own, with a tier, a connection to bench and JSON", () => {
    expect(parseArgs(["setup", "vision"]).models).toEqual({ action: "vision-setup" });
    expect(parseArgs(["setup", "vision", "--tier", "2gb", "--connection", "board", "--model", "qwen", "--json"]).models).toEqual({
      action: "vision-setup",
      visionTier: "2gb",
      connectionId: "board",
      model: "qwen",
      json: true,
    });
  });

  it("refuses a tier it does not know, and a model with no connection to bench", () => {
    expect(() => parseArgs(["setup", "vision", "--tier", "3gb"])).toThrow("Unknown --tier");
    expect(() => parseArgs(["setup", "vision", "--model", "qwen"])).toThrow("--model goes with --connection");
    expect(() => parseArgs(["setup", "vision", "extra"])).toThrow("no other argument");
  });
});

describe("tavi setup vision's answer", () => {
  it("prints the plan and starts nothing without a connection", async () => {
    let out = "";
    const io = { stdout: (chunk: string) => void (out += chunk), stderr: () => undefined, isTty: false };
    expect(await modelsCommand({ action: "vision-setup", visionTier: "2gb", dataDirectory: "/data" }, io)).toBe(0);
    expect(out).toContain("Qwen3.5 0.8B (Apache-2.0)");
    expect(out).toContain(`llama-server -m '${at("Qwen3.5-0.8B-Q4_0.gguf")}'`);
    out = "";
    await modelsCommand({ action: "vision-setup", visionTier: "8gb", dataDirectory: "/data", json: true }, io);
    expect(JSON.parse(out)).toMatchObject({ tier: "8gb", choice: { label: "Gemma 4 E2B" } });
  });

  it("answers one JSON document with a connection: the plan, and the bench beside it", async () => {
    const directory = directories.create("tavi-vision-setup-");
    const key = join(directory, "key");
    writeFileSync(key, "sk-local\n", { mode: 0o600 });
    chmodSync(key, 0o600);
    const quiet = { stdout: () => undefined, stderr: () => undefined, isTty: false };
    // Port 9 refuses: the bench fails, and says so in its own answer.
    const local = ["--base-url", "http://127.0.0.1:9/v1", "--credential", "box.key", "--model", "qwen", "--data-dir", directory];
    expect(await main(["models", "add", "box", ...local], { io: quiet })).toBe(EXIT.ok);
    let out = "";
    let err = "";
    const io = { stdout: (chunk: string) => void (out += chunk), stderr: (chunk: string) => void (err += chunk), isTty: false };
    const args = ["setup", "vision", "--tier", "2gb", "--connection", "box", "--credential-file", key, "--json", "--data-dir", directory];
    expect(await main(args, { io }), err).toBe(EXIT.taskFailed);
    expect(JSON.parse(out)).toMatchObject({ tier: "2gb", bench: { connectionId: "box", ok: false } });
  });
});
