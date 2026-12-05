import { readFileSync } from "node:fs";
import { join } from "node:path";

import { COMPACT_SYSTEM_PROMPT, VOICE_SYSTEM_PROMPT } from "@tavi/agent-host/system-prompt";
import { temporaryDirectories } from "@tavi/test-support";
import { afterAll, expect } from "vitest";

import { restartOwner } from "../support/steps.js";
import { walkGuide } from "../support/walk.js";

interface DoctorRuntime {
  readonly runtime: {
    readonly lowMemory: boolean;
    readonly persistenceMode: string;
    readonly sqliteCacheKb: number;
    readonly sqliteMmapBytes: number;
    readonly toolProfile: string;
    readonly rssMb: number;
    readonly heapUsedMb: number;
  };
}

/** Where the walk writes its unit: a temporary folder, never ~/.config/systemd. */
const directories = temporaryDirectories();
const units = directories.create("tavi-docs-units-");
afterAll(() => directories.cleanup());

walkGuide("run-and-maintain/low-memory-devices", {
  configured: true,
  steps: {
    "keep-fewer-tools-up-front": async (walk) => {
      const screen = await walk.terminal({ title: "tavi config set", args: ["config", "set", "tools.profile", "compact"], lines: 4 });
      expect(screen.join("\n")).toContain("tools.profile = compact");
      expect(walk.taviJson<{ effective: { toolProfile: string } }>("config", "get").effective.toolProfile).toBe("compact");
    },
    "use-the-short-system-prompt": async (walk) => {
      const screen = await walk.terminal({
        title: "tavi system-prompt set --preset compact",
        args: ["system-prompt", "set", "--preset", "compact"],
        cols: 110,
        lines: 12,
      });
      expect(screen.join("\n")).toMatch(/custom override at revision \d+/);
      expect(walk.taviJson<{ custom: { text: string } | null }>("system-prompt", "show").custom?.text).toBe(COMPACT_SYSTEM_PROMPT);
    },
    "start-tavi-in-low-memory-mode": async (walk) => {
      await restartOwner(walk.dataDir, ["--low-memory"]);
      const screen = await walk.terminal({
        title: "tavi doctor --format text",
        args: ["doctor", "--format", "text"],
        cols: 130,
        lines: 6,
      });
      expect(screen.join("\n")).toMatch(/Runtime: \w+ .*persistence in-process, SQLite cache 4000 KiB \/ mmap 0 B, tools compact/);
      const { runtime } = walk.taviJson<DoctorRuntime>("doctor");
      expect(runtime).toMatchObject({
        lowMemory: true,
        persistenceMode: "in-process",
        sqliteCacheKb: 4000,
        sqliteMmapBytes: 0,
        toolProfile: "compact",
      });
      expect(runtime.rssMb).toBeGreaterThan(0);
      expect(runtime.heapUsedMb).toBeGreaterThan(0);
      expect(runtime.heapUsedMb).toBeLessThan(runtime.rssMb);
    },
    "keep-it-running-as-a-service": async (walk) => {
      const screen = await walk.terminal({
        title: "tavi service unit --low-memory",
        args: ["service", "unit", "--kind", "systemd", "--scope", "user", "--low-memory"],
        cols: 120,
        lines: 26,
      });
      expect(screen.join("\n")).toContain("MemoryMax=512M");
      // Saved with --out, as the step does, but to a temporary folder.
      const service = join(units, "dev.tavi.serve.service");
      walk.tavi("service", "unit", "--kind", "systemd", "--scope", "user", "--low-memory", "--out", service);
      const unit = readFileSync(service, "utf8");
      expect(unit).toMatch(/^ExecStart=.*"serve".*"--low-memory"/m);
      expect(unit).toContain('Environment="NODE_OPTIONS=--max-old-space-size=192 --max-semi-space-size=2"');
      expect(unit).toContain("Environment=UV_THREADPOOL_SIZE=2");
      expect(unit).toContain("Environment=MALLOC_ARENA_MAX=2");
      expect(unit).toContain("MemoryHigh=320M");
      walk.unwalked("systemctl --user enable: loading a unit would start a service on this machine");
    },
    "make-it-a-standalone-device": async (walk) => {
      await restartOwner(walk.dataDir, ["--profile", "device"]);
      const screen = await walk.terminal({
        title: "tavi doctor --format text",
        args: ["doctor", "--format", "text"],
        cols: 160,
        lines: 8,
      });
      const text = screen.join("\n");
      expect(text).toContain("Device profile: no ideas, memory background jobs or task summaries");
      expect(text).toContain("Model scheduler: background calls wait for 30 s without a chat call");
      const { runtime, health } = walk.taviJson<
        DoctorRuntime & { runtime: { deviceProfile?: boolean }; health?: { intervalMinutes: number } }
      >("doctor");
      expect(runtime).toMatchObject({ deviceProfile: true, lowMemory: true, persistenceMode: "in-process", toolProfile: "voice" });
      // The owner samples its own health hourly.
      expect(health?.intervalMinutes).toBe(60);
      // The device answers under the voice prompt, step 2's preset given up for it.
      walk.tavi("system-prompt", "reset");
      expect(walk.taviJson<{ effective: { text: string; source: string } }>("system-prompt", "show").effective).toMatchObject({
        text: VOICE_SYSTEM_PROMPT,
        source: "builtin",
      });
    },
  },
});
