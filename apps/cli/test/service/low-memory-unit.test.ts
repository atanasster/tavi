import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { LOW_MEMORY_SQLITE_CACHE_KB, LOW_MEMORY_SQLITE_MMAP_BYTES } from "@tavi/runtime";
import { parseService } from "../../src/features/service/parse.js";
import { renderServiceUnit } from "../../src/features/service/unit.js";
import { parseServe } from "../../src/server/parse.js";
import { resolveMemoryProfile } from "../../src/runtime/composition.js";
import { DEVICE_PROFILE_OFF, deviceProfileOf } from "../../src/server/device-profile.js";

describe("Tier 1 low-memory presets", () => {
  it("parses --low-memory on serve and resolves low-memory SQLite profile", () => {
    const parsed = parseServe(["--low-memory"]);
    expect(parsed.command).toBe("serve");
    if (parsed.command !== "serve") throw new Error("expected serve");
    expect(parsed.serve?.lowMemory).toBe(true);

    const profile = resolveMemoryProfile({
      dataDirectory: "/tmp/tavi-test",
      workspaces: [],
      providers: [],
      credentials: {},
      defaultConnectionId: "local",
      defaultModel: "m",
      lowMemory: true,
    });
    expect(profile.lowMemory).toBe(true);
    expect(profile.sqliteCacheKb).toBe(LOW_MEMORY_SQLITE_CACHE_KB);
    expect(profile.sqliteMmapBytes).toBe(LOW_MEMORY_SQLITE_MMAP_BYTES);
  });

  it("renders systemd unit with low-memory env, serve flag, and memory limits", () => {
    const parsed = parseService(["unit", "--kind", "systemd", "--scope", "user", "--low-memory"]);
    expect(parsed.command).toBe("service");
    if (parsed.command !== "service") throw new Error("expected service");
    expect(parsed.service?.lowMemory).toBe(true);

    const unit = renderServiceUnit({
      kind: "systemd",
      nodePath: "/usr/bin/node",
      executablePath: "/opt/tavi/executable.mjs",
      dataDirectory: "/var/lib/tavi",
      label: "dev.tavi.serve",
      lowMemory: true,
      systemd: { scope: "user" },
    });
    expect(unit).toContain("--low-memory");
    expect(unit).toContain("Environment=NODE_OPTIONS=--max-old-space-size=192");
    expect(unit).toContain("Environment=UV_THREADPOOL_SIZE=2");
    expect(unit).toContain("MemoryHigh=320M");
    expect(unit).toContain("MemoryMax=512M");
  });

  it("takes the systemd memory limits from --memory-high / --memory-max, and refuses them elsewhere", () => {
    const parsed = parseService(["unit", "--kind", "systemd", "--low-memory", "--memory-high", "384M", "--memory-max", "1G"]);
    if (parsed.command !== "service") throw new Error("expected service");
    expect(parsed.service).toMatchObject({ memoryHigh: "384M", memoryMax: "1G" });
    const base = {
      kind: "systemd",
      nodePath: "/usr/bin/node",
      executablePath: "/opt/tavi/executable.mjs",
      dataDirectory: "/var/lib/tavi",
      label: "dev.tavi.serve",
    } as const;
    const tuned = renderServiceUnit({ ...base, lowMemory: true, systemd: { scope: "user", memoryHigh: "384M", memoryMax: "1G" } });
    expect(tuned).toContain("MemoryHigh=384M\nMemoryMax=1G");
    expect(tuned).not.toContain("320M");
    // Without --low-memory a limit is written only when named; with neither, none.
    expect(renderServiceUnit({ ...base, systemd: { scope: "user", memoryMax: "infinity" } })).toMatch(/^MemoryMax=infinity$/m);
    expect(renderServiceUnit({ ...base, systemd: { scope: "user" } })).not.toMatch(/^Memory(High|Max)=/m);

    expect(() => parseService(["unit", "--kind", "systemd", "--memory-high", "50%"])).toThrow(/--memory-high must be a size/);
    expect(() => parseService(["unit", "--kind", "systemd", "--memory-max", "512M\nUser=root"])).toThrow();
    expect(() => parseService(["unit", "--kind", "launchd", "--memory-max", "512M"])).toThrow(/systemd unit/);
  });

  it("renders launchd plist with low-memory env and deduplicates --low-memory serve arg", () => {
    const unit = renderServiceUnit({
      kind: "launchd",
      nodePath: "/opt/homebrew/bin/node",
      executablePath: "/opt/tavi/executable.mjs",
      dataDirectory: "/Users/test/tavi",
      label: "dev.tavi.serve",
      serveArgs: ["--low-memory"],
      lowMemory: true,
    });
    expect(unit.match(/--low-memory/g)?.length).toBe(1);
    expect(unit).toContain("<key>NODE_OPTIONS</key>");
    expect(unit).toContain("--max-old-space-size=192");
    expect(unit).toContain("<key>UV_THREADPOOL_SIZE</key>");
  });

  it("applies TAVI_SQLITE_CACHE_KB / TAVI_SQLITE_MMAP_BYTES env overrides and ignores invalid values", () => {
    const prevCache = process.env["TAVI_SQLITE_CACHE_KB"];
    const prevMmap = process.env["TAVI_SQLITE_MMAP_BYTES"];
    const base = {
      dataDirectory: "/tmp/tavi-test",
      workspaces: [],
      providers: [],
      credentials: {},
      defaultConnectionId: "local",
      defaultModel: "m",
    };
    try {
      process.env["TAVI_SQLITE_CACHE_KB"] = "8192";
      process.env["TAVI_SQLITE_MMAP_BYTES"] = "0";
      const fromEnv = resolveMemoryProfile(base);
      expect(fromEnv.sqliteCacheKb).toBe(8192);
      expect(fromEnv.sqliteMmapBytes).toBe(0);

      // Explicit options take precedence over env.
      const explicit = resolveMemoryProfile({ ...base, sqliteCacheKb: 2048, sqliteMmapBytes: 1024 });
      expect(explicit.sqliteCacheKb).toBe(2048);
      expect(explicit.sqliteMmapBytes).toBe(1024);

      // Trailing non-digits or below-floor values are ignored.
      process.env["TAVI_SQLITE_CACHE_KB"] = "64M";
      process.env["TAVI_SQLITE_MMAP_BYTES"] = "-1";
      const fallback = resolveMemoryProfile({ ...base, lowMemory: true });
      expect(fallback.sqliteCacheKb).toBe(LOW_MEMORY_SQLITE_CACHE_KB);
      expect(fallback.sqliteMmapBytes).toBe(LOW_MEMORY_SQLITE_MMAP_BYTES);
      expect(fallback.persistenceMode).toBe("in-process");
    } finally {
      if (prevCache === undefined) delete process.env["TAVI_SQLITE_CACHE_KB"];
      else process.env["TAVI_SQLITE_CACHE_KB"] = prevCache;
      if (prevMmap === undefined) delete process.env["TAVI_SQLITE_MMAP_BYTES"];
      else process.env["TAVI_SQLITE_MMAP_BYTES"] = prevMmap;
    }
  });

  it("parses --local-keep-alive, refuses what Ollama would not take, and falls back to TAVI_LOCAL_KEEP_ALIVE", () => {
    const parsed = parseServe(["--local-keep-alive", "-1"]);
    if (parsed.command !== "serve") throw new Error("expected serve");
    expect(parsed.serve?.localKeepAlive).toBe("-1");
    expect(() => parseServe(["--local-keep-alive", "forever"])).toThrow(/--local-keep-alive must be/);

    const prev = process.env["TAVI_LOCAL_KEEP_ALIVE"];
    const base = {
      dataDirectory: "/tmp/tavi-test",
      workspaces: [],
      providers: [],
      credentials: {},
      defaultConnectionId: "local",
      defaultModel: "m",
    };
    try {
      delete process.env["TAVI_LOCAL_KEEP_ALIVE"];
      expect(resolveMemoryProfile(base).localKeepAlive).toBeUndefined();
      process.env["TAVI_LOCAL_KEEP_ALIVE"] = "24h";
      expect(resolveMemoryProfile(base).localKeepAlive).toBe("24h");
      expect(resolveMemoryProfile({ ...base, localKeepAlive: "-1" }).localKeepAlive).toBe("-1");
      process.env["TAVI_LOCAL_KEEP_ALIVE"] = "a day";
      expect(resolveMemoryProfile(base).localKeepAlive).toBeUndefined();
    } finally {
      if (prev === undefined) delete process.env["TAVI_LOCAL_KEEP_ALIVE"];
      else process.env["TAVI_LOCAL_KEEP_ALIVE"] = prev;
    }
  });

  it("takes --motion-controller, the device's actuator controller", () => {
    const parsed = parseServe(["--motion-controller", "/dev/ttyACM0"]);
    if (parsed.command !== "serve") throw new Error("expected serve");
    expect(parsed.serve?.motionController).toBe("/dev/ttyACM0");
    expect(() => parseServe(["--motion-controller", ""])).toThrow(/needs a path/);
  });

  it("takes --motion-baud at a standard rate, and only beside --motion-controller", () => {
    const parsed = parseServe(["--motion-controller", "/dev/ttyUSB0", "--motion-baud", "115200"]);
    if (parsed.command !== "serve") throw new Error("expected serve");
    expect(parsed.serve?.motionBaud).toBe(115_200);
    expect(() => parseServe(["--motion-controller", "/dev/ttyUSB0", "--motion-baud", "12345"])).toThrow(/must be one of 9600/);
    expect(() => parseServe(["--motion-baud", "115200"])).toThrow(/needs --motion-controller/);
  });

  it("takes a screen's board on a port of its own, never the motion controller's port, and its rate only beside it", () => {
    const parsed = parseServe(["--motion-controller", "/dev/ttyACM0", "--display-controller", "/dev/ttyACM1", "--display-baud", "115200"]);
    if (parsed.command !== "serve") throw new Error("expected serve");
    expect(parsed.serve).toMatchObject({ motionController: "/dev/ttyACM0", displayController: "/dev/ttyACM1", displayBaud: 115_200 });
    expect(() => parseServe(["--display-controller", ""])).toThrow(/needs a path/);
    expect(() => parseServe(["--motion-controller", "/dev/ttyACM0", "--display-controller", "/dev/ttyACM0"])).toThrow(/named once/);
    expect(() => parseServe(["--display-controller", "/dev/ttyACM1", "--display-baud", "12345"])).toThrow(/must be one of 9600/);
    expect(() => parseServe(["--display-baud", "115200"])).toThrow(/needs --display-controller/);
  });

  // A link needs a privilege on Windows that CI does not have.
  it.skipIf(process.platform === "win32")("takes a link to the motion controller's port as that port", () => {
    const directory = mkdtempSync(join(tmpdir(), "tavi-ports-"));
    try {
      const port = join(directory, "ttyACM0");
      const byId = join(directory, "usb-Espressif_board-if00");
      writeFileSync(port, "");
      symlinkSync(port, byId);
      expect(() => parseServe(["--motion-controller", port, "--display-controller", byId])).toThrow(/named once/);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("parses --background-model-idle within 0-3600 seconds, and falls back to TAVI_BACKGROUND_MODEL_IDLE", () => {
    const parsed = parseServe(["--background-model-idle", "30"]);
    if (parsed.command !== "serve") throw new Error("expected serve");
    expect(parsed.serve?.backgroundModelIdleSeconds).toBe(30);
    for (const bad of ["-1", "3601", "1.5", "soon"]) {
      expect(() => parseServe(["--background-model-idle", bad])).toThrow(/--background-model-idle must be/);
    }

    const prev = process.env["TAVI_BACKGROUND_MODEL_IDLE"];
    const base = {
      dataDirectory: "/tmp/tavi-test",
      workspaces: [],
      providers: [],
      credentials: {},
      defaultConnectionId: "local",
      defaultModel: "m",
    };
    try {
      delete process.env["TAVI_BACKGROUND_MODEL_IDLE"];
      expect(resolveMemoryProfile(base).backgroundModelIdleMs).toBeUndefined();
      process.env["TAVI_BACKGROUND_MODEL_IDLE"] = "45";
      expect(resolveMemoryProfile(base).backgroundModelIdleMs).toBe(45_000);
      expect(resolveMemoryProfile({ ...base, backgroundModelIdleSeconds: 0 }).backgroundModelIdleMs).toBe(0);
      process.env["TAVI_BACKGROUND_MODEL_IDLE"] = "9999";
      expect(resolveMemoryProfile(base).backgroundModelIdleMs).toBeUndefined();
    } finally {
      if (prev === undefined) delete process.env["TAVI_BACKGROUND_MODEL_IDLE"];
      else process.env["TAVI_BACKGROUND_MODEL_IDLE"] = prev;
    }
  });

  it("takes --profile device or TAVI_PROFILE=device, whose defaults give way to every flag and variable", () => {
    const parsed = parseServe(["--profile", "device"]);
    if (parsed.command !== "serve") throw new Error("expected serve");
    expect(parsed.serve?.profile).toBe("device");
    expect(() => parseServe(["--profile", "desktop"])).toThrow(/--profile must be device/);
    expect(deviceProfileOf(undefined, {})).toBe(false);
    expect(deviceProfileOf(undefined, { TAVI_PROFILE: " device " })).toBe(true);
    expect(deviceProfileOf("device", {})).toBe(true);
    // The background work it turns off; heartbeats, reminders and the memory commands stay.
    expect(DEVICE_PROFILE_OFF).toEqual({ ideasDailyRunEnabled: false, memoryTickEnabled: false, taskSummariesEnabled: false });

    const names = [
      "TAVI_LOW_MEMORY",
      "TAVI_TOOL_PROFILE",
      "TAVI_LOCAL_KEEP_ALIVE",
      "TAVI_BACKGROUND_MODEL_IDLE",
      "TAVI_CHECKPOINT_BLOBS",
    ] as const;
    const prev = Object.fromEntries(names.map((name) => [name, process.env[name]]));
    const base = {
      dataDirectory: "/tmp/tavi-test",
      workspaces: [],
      providers: [],
      credentials: {},
      defaultConnectionId: "local",
      defaultModel: "m",
    };
    try {
      for (const name of names) delete process.env[name];
      expect(resolveMemoryProfile(base)).toMatchObject({ deviceProfile: false, lowMemory: false, checkpointBlobs: false });
      expect(resolveMemoryProfile(base).toolProfileOverride).toBeUndefined();
      expect(resolveMemoryProfile({ ...base, deviceProfile: true })).toMatchObject({
        deviceProfile: true,
        lowMemory: true,
        persistenceMode: "in-process",
        toolProfileOverride: "voice",
        localKeepAlive: "-1",
        backgroundModelIdleMs: 30_000,
        checkpointBlobs: true,
      });
      expect(
        resolveMemoryProfile({ ...base, deviceProfile: true, toolProfile: "full", localKeepAlive: "30m", backgroundModelIdleSeconds: 5 }),
      ).toMatchObject({ toolProfileOverride: "full", localKeepAlive: "30m", backgroundModelIdleMs: 5_000 });
      process.env["TAVI_LOW_MEMORY"] = "0";
      process.env["TAVI_BACKGROUND_MODEL_IDLE"] = "0";
      process.env["TAVI_CHECKPOINT_BLOBS"] = "0";
      expect(resolveMemoryProfile({ ...base, deviceProfile: true })).toMatchObject({
        lowMemory: false,
        backgroundModelIdleMs: 0,
        checkpointBlobs: false,
      });
      process.env["TAVI_CHECKPOINT_BLOBS"] = "1";
      expect(resolveMemoryProfile(base).checkpointBlobs).toBe(true);
    } finally {
      for (const name of names) {
        const value = prev[name];
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
  });

  it("parses --persistence-mode and resolves TAVI_PERSISTENCE_MODE precedence", () => {
    const parsed = parseServe(["--persistence-mode", "in-process"]);
    expect(parsed.command).toBe("serve");
    if (parsed.command !== "serve") throw new Error("expected serve");
    expect(parsed.serve?.persistenceMode).toBe("in-process");
    expect(() => parseServe(["--persistence-mode", "invalid"])).toThrow();

    const prevMode = process.env["TAVI_PERSISTENCE_MODE"];
    const prevLow = process.env["TAVI_LOW_MEMORY"];
    const prevToolProfile = process.env["TAVI_TOOL_PROFILE"];
    const base = {
      dataDirectory: "/tmp/tavi-test",
      workspaces: [],
      providers: [],
      credentials: {},
      defaultConnectionId: "local",
      defaultModel: "m",
    };
    try {
      process.env["TAVI_PERSISTENCE_MODE"] = "in-process";
      expect(resolveMemoryProfile(base).persistenceMode).toBe("in-process");
      expect(resolveMemoryProfile({ ...base, persistenceMode: "worker" }).persistenceMode).toBe("worker");

      delete process.env["TAVI_PERSISTENCE_MODE"];
      process.env["TAVI_LOW_MEMORY"] = "1";
      process.env["TAVI_TOOL_PROFILE"] = "compact";
      const envLow = resolveMemoryProfile(base);
      expect(envLow.lowMemory).toBe(true);
      expect(envLow.persistenceMode).toBe("in-process");
      expect(envLow.sqliteCacheKb).toBe(LOW_MEMORY_SQLITE_CACHE_KB);
      expect(envLow.sqliteMmapBytes).toBe(LOW_MEMORY_SQLITE_MMAP_BYTES);
      expect(envLow.toolProfileOverride).toBe("compact");
    } finally {
      if (prevMode === undefined) delete process.env["TAVI_PERSISTENCE_MODE"];
      else process.env["TAVI_PERSISTENCE_MODE"] = prevMode;
      if (prevLow === undefined) delete process.env["TAVI_LOW_MEMORY"];
      else process.env["TAVI_LOW_MEMORY"] = prevLow;
      if (prevToolProfile === undefined) delete process.env["TAVI_TOOL_PROFILE"];
      else process.env["TAVI_TOOL_PROFILE"] = prevToolProfile;
    }
  });
});
