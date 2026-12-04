import type { SensorOsProbe } from "@tavi/contracts";

/**
 * What this computer says about the person at it, by the cheapest method each OS has: how long since the last
 * keyboard or mouse input, whether another program uses the microphone (a call), power and heat, and Do Not
 * Disturb. Each probe reads a system tool's output or a file through what it is given (`OsProbeHost`), never on its
 * own, and returns the kind's `data` or undefined when this OS has no cheap answer. Derived states only: no window
 * title, no program name, nothing a person typed.
 */

/** Runs `command` with `args` and answers its standard output; rejects when it is missing, fails or runs too long. */
export type OsCommandRunner = (command: string, args: readonly string[]) => Promise<string>;

/** What a probe may read: a system tool's output, a file, a folder's names. */
export interface OsProbeHost {
  readonly platform: NodeJS.Platform;
  readonly run: OsCommandRunner;
  readonly readText: (path: string) => Promise<string>;
  readonly list: (directory: string) => Promise<readonly string[]>;
}

/** The probes, by setting name (`sensor.os`). */
export type OsProbeName = SensorOsProbe;

/** The kind each probe reports. */
export const OS_PROBE_KINDS: Readonly<Record<OsProbeName, "os.idle" | "os.mic" | "os.power" | "os.focus">> = {
  idle: "os.idle",
  mic: "os.mic",
  power: "os.power",
  focus: "os.focus",
};

export type OsProbeData = Readonly<Record<string, string | number | boolean>>;

/** Thrown when this OS has no cheap way to answer: the probe is unavailable here, and is not asked again. */
export class OsProbeUnsupported extends Error {}

const unsupported = (probe: OsProbeName, platform: NodeJS.Platform): never => {
  throw new OsProbeUnsupported(`${probe} has no cheap probe on ${platform}`);
};

/** Seconds since the last input. */
async function idle(host: OsProbeHost): Promise<OsProbeData> {
  if (host.platform === "darwin") {
    // HIDIdleTime is in nanoseconds.
    const match = /"HIDIdleTime"\s*=\s*(\d+)/.exec(await host.run("ioreg", ["-c", "IOHIDSystem", "-d", "4", "-r", "-k", "HIDIdleTime"]));
    if (match?.[1] === undefined) throw new Error("ioreg gave no HIDIdleTime");
    return { seconds: Math.floor(Number(match[1]) / 1e9) };
  }
  if (host.platform === "linux") {
    // GNOME's idle monitor, in milliseconds ("(uint64 12345,)"); else X11's xprintidle.
    const gnome = await host
      .run("gdbus", [
        "call",
        "--session",
        "--dest",
        "org.gnome.Mutter.IdleMonitor",
        "--object-path",
        "/org/gnome/Mutter/IdleMonitor/Core",
        "--method",
        "org.gnome.Mutter.IdleMonitor.GetIdletime",
      ])
      .then((out) => /uint64\s+(\d+)/.exec(out)?.[1])
      .catch(() => undefined);
    const ms = gnome ?? (await host.run("xprintidle", [])).trim();
    if (!/^\d+$/.test(ms)) throw new Error("no idle time from gdbus or xprintidle");
    return { seconds: Math.floor(Number(ms) / 1000) };
  }
  if (host.platform === "win32") {
    const out = await host.run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", WINDOWS_IDLE_SCRIPT]);
    if (!/^\d+\s*$/.test(out)) throw new Error("PowerShell gave no idle time");
    return { seconds: Math.floor(Number(out.trim()) / 1000) };
  }
  return unsupported("idle", host.platform);
}

/** GetLastInputInfo, through PowerShell: milliseconds since the last input. */
const WINDOWS_IDLE_SCRIPT = [
  "Add-Type -TypeDefinition 'using System;using System.Runtime.InteropServices;",
  "public static class TaviIdle{[StructLayout(LayoutKind.Sequential)]struct L{public uint s;public uint t;}",
  '[DllImport("user32.dll")]static extern bool GetLastInputInfo(ref L l);',
  "public static uint Ms(){L l=new L();l.s=8;GetLastInputInfo(ref l);return (uint)Environment.TickCount-l.t;}}';",
  "[TaviIdle]::Ms()",
].join("");

/** Whether another program records from the microphone. */
async function mic(host: OsProbeHost): Promise<OsProbeData> {
  if (host.platform === "linux") {
    // PulseAudio or PipeWire's pulse server: a source output is something recording.
    const out = await host.run("pactl", ["list", "short", "source-outputs"]);
    return { inUse: out.trim() !== "" };
  }
  if (host.platform === "win32") {
    // The consent store: an app whose last use has not stopped (LastUsedTimeStop 0) is using it now.
    const out = await host.run("reg", [
      "query",
      "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\CapabilityAccessManager\\ConsentStore\\microphone",
      "/s",
      "/v",
      "LastUsedTimeStop",
    ]);
    return { inUse: /LastUsedTimeStop\s+REG_QWORD\s+0x0\s*$/im.test(out) };
  }
  // macOS answers only to a helper of its own (CoreAudio); a person's automation can report it instead.
  return unsupported("mic", host.platform);
}

/** On battery or not, how full, and whether the processor is held back by heat. */
async function power(host: OsProbeHost): Promise<OsProbeData> {
  if (host.platform === "darwin") {
    const batt = await host.run("pmset", ["-g", "batt"]);
    const pct = /(\d{1,3})%/.exec(batt)?.[1];
    const therm = await host.run("pmset", ["-g", "therm"]).catch(() => "");
    const limit = /CPU_Speed_Limit\s*=\s*(\d+)/.exec(therm)?.[1];
    return {
      onBattery: batt.includes("'Battery Power'"),
      ...(pct === undefined ? {} : { batteryPct: Number(pct) }),
      ...(limit === undefined ? {} : { throttled: Number(limit) < 100 }),
    };
  }
  if (host.platform === "linux") {
    const supplies = await host.list("/sys/class/power_supply").catch(() => [] as readonly string[]);
    let onBattery: boolean | undefined;
    let batteryPct: number | undefined;
    for (const supply of supplies) {
      const base = `/sys/class/power_supply/${supply}`;
      const type = (await host.readText(`${base}/type`).catch(() => "")).trim();
      if (type === "Mains") {
        const online = (await host.readText(`${base}/online`).catch(() => "")).trim();
        if (online === "1") onBattery = false;
        else if (online === "0" && onBattery === undefined) onBattery = true;
      } else if (type === "Battery" && batteryPct === undefined) {
        const capacity = (await host.readText(`${base}/capacity`).catch(() => "")).trim();
        if (/^\d{1,3}$/.test(capacity)) batteryPct = Math.min(100, Number(capacity));
        const status = (await host.readText(`${base}/status`).catch(() => "")).trim();
        if (onBattery === undefined && status === "Discharging") onBattery = true;
      }
    }
    // A Raspberry Pi says whether it is throttled now (bit 2) or capped (bit 1).
    const throttled = await host
      .run("vcgencmd", ["get_throttled"])
      .then((out) => /throttled=0x([0-9a-f]+)/i.exec(out)?.[1])
      .then((hex) => (hex === undefined ? undefined : (Number.parseInt(hex, 16) & 0b110) !== 0))
      .catch(() => undefined);
    const data = {
      ...(onBattery === undefined ? {} : { onBattery }),
      ...(batteryPct === undefined ? {} : { batteryPct }),
      ...(throttled === undefined ? {} : { throttled }),
    };
    if (Object.keys(data).length === 0) throw new Error("no power supply or throttling to read");
    return data;
  }
  if (host.platform === "win32") {
    const out = await host.run("powershell.exe", [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      '$b = Get-CimInstance Win32_Battery | Select-Object -First 1; if ($b) { "$($b.BatteryStatus) $($b.EstimatedChargeRemaining)" }',
    ]);
    const match = /^(\d+)\s+(\d{1,3})/.exec(out.trim());
    // No battery: a desktop on mains.
    if (match === null) return { onBattery: false };
    // BatteryStatus 1 is discharging.
    return { onBattery: match[1] === "1", batteryPct: Math.min(100, Number(match[2])) };
  }
  return unsupported("power", host.platform);
}

/** Do Not Disturb, where the OS answers cheaply: GNOME's notification banners off. */
async function focus(host: OsProbeHost): Promise<OsProbeData> {
  if (host.platform === "linux") {
    const out = (await host.run("gsettings", ["get", "org.gnome.desktop.notifications", "show-banners"])).trim();
    if (out !== "true" && out !== "false") throw new Error("gsettings gave no show-banners");
    return { on: out === "false" };
  }
  // macOS keeps Focus where no tool reads it cheaply, and Windows only through a native call: a Shortcut or a
  // person's own automation reports it instead (`tavi sensor report os.focus on`).
  return unsupported("focus", host.platform);
}

/** Reads `probe` on `host`: the kind's data. Rejects with `OsProbeUnsupported` where the OS has no cheap probe. */
export async function readOsProbe(probe: OsProbeName, host: OsProbeHost): Promise<OsProbeData> {
  switch (probe) {
    case "idle":
      return await idle(host);
    case "mic":
      return await mic(host);
    case "power":
      return await power(host);
    case "focus":
      return await focus(host);
  }
}
