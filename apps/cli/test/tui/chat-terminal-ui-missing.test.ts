import { PassThrough } from "node:stream";

import { temporaryDirectories } from "@tavi/test-support";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { openDraftChat } from "../../src/features/onboard/client.js";
import { createTerminalPrompter } from "../../src/features/onboard/prompter.js";
import { EXIT, main } from "../../src/main.js";
import { capture } from "../support/attached-owner.js";

/**
 * An install without the `terminal-ui` pack: the importer is faked to "missing" for Ink (it is really there). `tavi
 * chat` then refuses with how to add the pack, and exits as a missing resource does; onboarding asks its questions
 * as plain lines.
 */

vi.mock("../../src/shared/optional-import.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/shared/optional-import.js")>();
  return {
    ...actual,
    optionalImport: (specifier: string, packageName: string | readonly string[], importer?: (specifier: string) => Promise<unknown>) =>
      [packageName].flat().includes("ink") ? Promise.resolve(undefined) : actual.optionalImport(specifier, packageName, importer),
  };
});

const directories = temporaryDirectories({ prefix: "tavi-terminal-ui-missing-" });
afterAll(() => directories.cleanup());

describe("tavi chat without the terminal-ui pack", () => {
  // `tavi chat` refuses a pipe before anything else, so the test's own streams say they are a terminal.
  const saved = { stdout: process.stdout.isTTY, stdin: process.stdin.isTTY, nodeEnv: process.env["NODE_ENV"] };
  beforeEach(() => {
    Object.defineProperty(process.stdout, "isTTY", { value: true, configurable: true, writable: true });
    Object.defineProperty(process.stdin, "isTTY", { value: true, configurable: true, writable: true });
  });
  afterEach(() => {
    Object.defineProperty(process.stdout, "isTTY", { value: saved.stdout, configurable: true, writable: true });
    Object.defineProperty(process.stdin, "isTTY", { value: saved.stdin, configurable: true, writable: true });
    // `tavi chat` picks React's production build for the process; the test's own process keeps its setting.
    if (saved.nodeEnv === undefined) delete process.env["NODE_ENV"];
    else process.env["NODE_ENV"] = saved.nodeEnv;
  });

  it("is refused with how to install the pack, before any setup is offered", async () => {
    // At a terminal, on a fresh data directory: a first run, which the first-run offer would ask about. Its answer
    // is read from this input, which must be left unread (ended, so a question asked ends as cancelled at once).
    const out = capture(true);
    const input = new PassThrough();
    input.end();
    const code = await main(["chat", "--data-dir", directories.create()], {
      io: out.io,
      onboard: { input, env: { TERM: "dumb" } },
    });
    expect(code).toBe(EXIT.unavailable);
    expect(out.stderr()).toBe("The terminal UI is not installed. Install it with: tavi plugins install terminal-ui\n");
    expect(out.stdout()).toBe("");
    expect(input.readableFlowing, "the first-run question was asked").toBeNull();
  });
});

describe("onboarding's first idea without the terminal-ui pack", () => {
  const nodeEnv = process.env["NODE_ENV"];
  afterEach(() => {
    if (nodeEnv === undefined) delete process.env["NODE_ENV"];
    else process.env["NODE_ENV"] = nodeEnv;
  });

  it("opens no chat: it says how to install the pack, and the caller keeps the idea", async () => {
    const out = capture(true);
    const opened = await openDraftChat(
      { dataDirectory: directories.create(), workspaceId: "default", principalId: "operator", draft: "Plan my week" },
      out.io,
    );
    expect(opened).toBeUndefined();
    expect(out.stderr()).toBe("The terminal UI is not installed. Install it with: tavi plugins install terminal-ui\n");
    expect(out.stdout()).toBe("");
  });
});

describe("onboarding without the terminal-ui pack", () => {
  it("asks its questions as plain lines", async () => {
    const input = new PassThrough();
    let written = "";
    const prompter = await createTerminalPrompter({ input, write: (text) => void (written += text) });
    const answer = prompter.text({ label: "Model id" });
    input.write("m1\n");
    expect(await answer).toBe("m1");
    expect(written).toContain("Model id");
    prompter.close();
  });
});
