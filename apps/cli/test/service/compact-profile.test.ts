import { afterEach, describe, expect, it } from "vitest";
import { temporaryDirectories } from "@tavi/test-support";
import { COMPACT_SYSTEM_PROMPT } from "@tavi/agent-host/system-prompt";
import { configCommand } from "../../src/features/config/client.js";
import { parseConfig } from "../../src/features/config/parse.js";
import { systemPromptCommand } from "../../src/features/system-prompt/client.js";
import { parseSystemPrompt } from "../../src/features/system-prompt/parse.js";
import { parseServe } from "../../src/server/parse.js";

const directories = temporaryDirectories({ prefix: "tavi-compact-preset-" });
afterEach(() => directories.cleanup());

describe("Tier 4 compact tool profile & prompt preset CLI parsing", () => {
  it("accepts tools.profile in tavi config set/get", () => {
    const setParsed = parseConfig(["set", "tools.profile", "compact"]);
    expect(setParsed.command).toBe("config");
    const getParsed = parseConfig(["get", "tools.profile"]);
    expect(getParsed.command).toBe("config");
    expect(parseConfig(["set", "tools.voiceCore", "reminders.create,memory.search"]).command).toBe("config");
  });

  it("accepts --tool-profile on tavi serve and rejects invalid values", () => {
    const parsed = parseServe(["--tool-profile", "compact"]);
    expect(parsed.command).toBe("serve");
    if (parsed.command !== "serve") throw new Error("expected serve");
    expect(parsed.serve?.toolProfile).toBe("compact");
    const voice = parseServe(["--tool-profile", "voice"]);
    if (voice.command !== "serve") throw new Error("expected serve");
    expect(voice.serve?.toolProfile).toBe("voice");
    expect(() => parseServe(["--tool-profile", "tiny"])).toThrow(/full, compact, voice/);
  });

  it("accepts --preset compact|default on tavi system-prompt set and rejects --file + --preset together", () => {
    const compact = parseSystemPrompt(["set", "--preset", "compact"]);
    expect(compact.command).toBe("system-prompt");
    if (compact.command !== "system-prompt") throw new Error("expected system-prompt");
    expect(compact.systemPrompt?.preset).toBe("compact");

    // The shipped default is followed, not frozen: `--preset default` is a reset.
    const shipped = parseSystemPrompt(["set", "--preset", "default", "--expected-revision", "3"]);
    if (shipped.command !== "system-prompt") throw new Error("expected system-prompt");
    expect(shipped.systemPrompt?.action).toBe("reset");
    expect(shipped.systemPrompt?.preset).toBeUndefined();
    expect(shipped.systemPrompt?.expectedRevision).toBe(3);

    expect(() => parseSystemPrompt(["set", "--preset", "unknown"])).toThrow();
    expect(() => parseSystemPrompt(["set", "--file", "/tmp/p.txt", "--preset", "compact"])).toThrow();
  });

  it("validates tools.profile via configCommand and saves compact preset via systemPromptCommand", async () => {
    const dir = directories.create();
    const prevKeychain = process.env["TAVI_CREDENTIAL_KEYCHAIN"];
    process.env["TAVI_CREDENTIAL_KEYCHAIN"] = "off";
    try {
      const makeIo = () => {
        let stdout = "";
        let stderr = "";
        return {
          io: {
            stdout: (text: string) => {
              stdout += text;
            },
            stderr: (text: string) => {
              stderr += text;
            },
            isTty: false,
          },
          get stdout() {
            return stdout;
          },
          get stderr() {
            return stderr;
          },
        };
      };

      const bad = makeIo();
      expect(
        await configCommand({ action: "set", key: "tools.profile", value: "tiny", format: "json", dataDirectory: dir }, bad.io),
      ).not.toBe(0);

      const good = makeIo();
      expect(
        await configCommand({ action: "set", key: "tools.profile", value: "compact", format: "json", dataDirectory: dir }, good.io),
      ).toBe(0);
      expect((JSON.parse(good.stdout) as { effective: { toolProfile: string } }).effective.toolProfile).toBe("compact");

      const voice = makeIo();
      expect(
        await configCommand({ action: "set", key: "tools.profile", value: "voice", format: "json", dataDirectory: dir }, voice.io),
      ).toBe(0);
      expect((JSON.parse(voice.stdout) as { effective: { toolProfile: string } }).effective.toolProfile).toBe("voice");

      // `tools.voiceCore`: comma-separated ids, each once; not a list of ids is refused.
      const core = makeIo();
      expect(
        await configCommand(
          {
            action: "set",
            key: "tools.voiceCore",
            value: "reminders.create, memory.search,reminders.create,web_search",
            format: "json",
            dataDirectory: dir,
          },
          core.io,
        ),
      ).toBe(0);
      expect((JSON.parse(core.stdout) as { effective: { voiceCore: string[] } }).effective.voiceCore).toEqual([
        "reminders.create",
        "memory.search",
        "web_search",
      ]);
      for (const bad of ["", "Reminders", "a,b,c,d,e,f,g,h,i"]) {
        const refused = makeIo();
        expect(
          await configCommand({ action: "set", key: "tools.voiceCore", value: bad, format: "json", dataDirectory: dir }, refused.io),
          bad,
        ).not.toBe(0);
      }
      const shown = makeIo();
      expect(await configCommand({ action: "get", key: "tools.voiceCore", format: "text", dataDirectory: dir }, shown.io)).toBe(0);
      expect(shown.stdout).toContain("reminders.create,memory.search,web_search");

      const promptOut = makeIo();
      const code = await systemPromptCommand({ action: "set", preset: "compact", format: "json", dataDirectory: dir }, promptOut.io);
      expect(code).toBe(0);
      expect(promptOut.stderr).toBe("");
      const saved = JSON.parse(promptOut.stdout) as { custom: { text: string } | null };
      expect(saved.custom?.text).toBe(COMPACT_SYSTEM_PROMPT);
    } finally {
      if (prevKeychain === undefined) delete process.env["TAVI_CREDENTIAL_KEYCHAIN"];
      else process.env["TAVI_CREDENTIAL_KEYCHAIN"] = prevKeychain;
    }
  });
});
