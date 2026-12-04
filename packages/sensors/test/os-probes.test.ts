import { describe, expect, it } from "vitest";

import { createOsProbes, readOsProbe, type OsProbeHost } from "../src/os/index.js";

/** A host that answers each command from `outputs` (by the command's name) and each file from `files`; nothing is run. */
function hostOf(
  platform: NodeJS.Platform,
  outputs: Readonly<Record<string, string>>,
  files: Readonly<Record<string, string>> = {},
): OsProbeHost & { readonly ran: string[] } {
  const ran: string[] = [];
  return {
    platform,
    ran,
    run: async (command, args) => {
      ran.push([command, ...args].join(" "));
      const out = outputs[command];
      if (out === undefined) throw new Error(`spawn ${command} ENOENT`);
      return out;
    },
    readText: async (path) => {
      const text = files[path];
      if (text === undefined) throw new Error(`ENOENT ${path}`);
      return text;
    },
    list: async (directory) => {
      const names = Object.keys(files)
        .filter((path) => path.startsWith(`${directory}/`))
        .map((path) => path.slice(directory.length + 1).split("/")[0] ?? "");
      return [...new Set(names)];
    },
  };
}

describe("the OS probes", () => {
  it("read idle seconds on macOS, Linux and Windows", async () => {
    expect(await readOsProbe("idle", hostOf("darwin", { ioreg: '    "HIDIdleTime" = 42000000000\n' }))).toEqual({ seconds: 42 });
    expect(await readOsProbe("idle", hostOf("linux", { gdbus: "(uint64 125000,)\n" }))).toEqual({ seconds: 125 });
    expect(await readOsProbe("idle", hostOf("linux", { xprintidle: "9000\n" }))).toEqual({ seconds: 9 });
    expect(await readOsProbe("idle", hostOf("win32", { "powershell.exe": "61000\r\n" }))).toEqual({ seconds: 61 });
    await expect(readOsProbe("idle", hostOf("linux", {}))).rejects.toThrow(/ENOENT/);
  });

  it("read whether the microphone is in use where the OS says cheaply, and say macOS cannot", async () => {
    expect(await readOsProbe("mic", hostOf("linux", { pactl: "42\t1\t7\tprotocol-native.c\tfloat32le 1ch 48000Hz\n" }))).toEqual({
      inUse: true,
    });
    expect(await readOsProbe("mic", hostOf("linux", { pactl: "" }))).toEqual({ inUse: false });
    const store = [
      "HKEY_CURRENT_USER\\...\\microphone\\NonPackaged\\C:#Program Files#Zoom#bin#Zoom.exe",
      "    LastUsedTimeStop    REG_QWORD    0x0",
      "",
      "HKEY_CURRENT_USER\\...\\microphone\\NonPackaged\\C:#Tools#rec.exe",
      "    LastUsedTimeStop    REG_QWORD    0x1d9c0a1b2c3d4e5",
    ].join("\r\n");
    expect(await readOsProbe("mic", hostOf("win32", { reg: store }))).toEqual({ inUse: true });
    await expect(readOsProbe("mic", hostOf("darwin", {}))).rejects.toThrow(/no cheap probe on darwin/);
  });

  it("read power and heat", async () => {
    const batt = "Now drawing from 'Battery Power'\n -InternalBattery-0 (id=1)\t57%; discharging; 3:12 remaining present: true\n";
    expect(await readOsProbe("power", hostOf("darwin", { pmset: batt }))).toEqual({ onBattery: true, batteryPct: 57 });
    const linux = hostOf(
      "linux",
      { vcgencmd: "throttled=0x50004\n" },
      {
        "/sys/class/power_supply/AC/type": "Mains\n",
        "/sys/class/power_supply/AC/online": "1\n",
        "/sys/class/power_supply/BAT0/type": "Battery\n",
        "/sys/class/power_supply/BAT0/capacity": "88\n",
        "/sys/class/power_supply/BAT0/status": "Charging\n",
      },
    );
    expect(await readOsProbe("power", linux)).toEqual({ onBattery: false, batteryPct: 88, throttled: true });
    expect(await readOsProbe("power", hostOf("win32", { "powershell.exe": "1 34\r\n" }))).toEqual({ onBattery: true, batteryPct: 34 });
    expect(await readOsProbe("power", hostOf("win32", { "powershell.exe": "" }))).toEqual({ onBattery: false });
  });

  it("read Do Not Disturb on GNOME only", async () => {
    expect(await readOsProbe("focus", hostOf("linux", { gsettings: "false\n" }))).toEqual({ on: true });
    expect(await readOsProbe("focus", hostOf("linux", { gsettings: "true\n" }))).toEqual({ on: false });
    await expect(readOsProbe("focus", hostOf("darwin", {}))).rejects.toThrow(/no cheap probe/);
  });

  it("marks a probe that fails unavailable once, and reads it no more until started again", async () => {
    const host = hostOf("linux", { gsettings: "false\n" });
    const emitted: [string, unknown][] = [];
    const probes = createOsProbes({ host, emit: (kind, data) => emitted.push([kind, data]), intervalMs: 3_600_000 });
    probes.start(["focus", "mic"]);
    await probes.poll();
    expect(probes.status()).toEqual([
      { probe: "focus", state: "on" },
      { probe: "mic", state: "unavailable", reason: "its tool failed: spawn pactl ENOENT" },
    ]);
    const asked = host.ran.length;
    await probes.poll();
    expect(host.ran.filter((line) => line.startsWith("pactl"))).toHaveLength(1);
    expect(host.ran.length).toBe(asked + 1);
    expect(emitted).toEqual([
      ["os.focus", { on: true }],
      ["os.focus", { on: true }],
    ]);
    probes.start([]);
    expect(probes.status()).toEqual([]);
    probes.stop();
  });

  it("reads the new set at once when the probes change during a slow read, and drops what the old set read", async () => {
    let release: (() => void) | undefined;
    const slow = hostOf("linux", { gsettings: "false\n" });
    const host: OsProbeHost = {
      ...slow,
      run: async (command, args) => {
        if (command === "pactl") await new Promise<void>((resolve) => (release = resolve));
        return await slow.run(command, args);
      },
    };
    const emitted: string[] = [];
    const probes = createOsProbes({ host, emit: (kind) => emitted.push(kind), intervalMs: 3_600_000 });
    probes.start(["mic"]);
    probes.start(["focus"]);
    const polled = probes.poll();
    release?.();
    await polled;
    expect(emitted).toEqual(["os.focus"]);
    expect(probes.status()).toEqual([{ probe: "focus", state: "on" }]);
    probes.stop();
  });
});
