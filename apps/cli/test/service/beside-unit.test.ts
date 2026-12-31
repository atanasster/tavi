import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import { capture, temporaryDirectories } from "@tavi/test-support";
import { afterEach, describe, expect, it } from "vitest";

import { EXIT, main } from "../../src/main.js";
import { renderBesideUnit, type BesideUnitInput } from "../../src/features/service/beside-unit.js";
import { installStepsOf } from "../../src/features/service/unit.js";

/** The units that keep the web UI and the door running beside the owner's, so they answer after a reboot. */

const directories = temporaryDirectories({ prefix: "tavi-ui-unit-" });
afterEach(() => directories.cleanup());

const BASE: BesideUnitInput = {
  which: "ui",
  kind: "systemd",
  nodePath: "/usr/local/bin/node",
  executablePath: "/opt/tavi/dist/executable.mjs",
  dataDirectory: "/var/lib/tavi/data",
  label: "dev.tavi.ui",
  ownerLabel: "dev.tavi.serve",
  systemd: { user: "tavi" },
};

async function unitOf(...args: string[]): Promise<{ code: number; out: string; err: string }> {
  const io = capture();
  const code = await main(["service", "unit", "--ui", "--data-dir", "/var/lib/tavi/data", ...args], { io: io.io });
  return { code, out: io.out(), err: io.err() };
}

describe("the web UI's unit", () => {
  it("runs `tavi ui --service` after the owner's unit, with it, for as long as it takes", () => {
    const lines = renderBesideUnit(BASE).split("\n");
    for (const line of [
      "User=tavi",
      "After=network-online.target dev.tavi.serve.service",
      "Wants=dev.tavi.serve.service",
      "PartOf=dev.tavi.serve.service",
      "StartLimitIntervalSec=0",
      'ExecStart="/usr/local/bin/node" "/opt/tavi/dist/executable.mjs" "ui" "--service" "--data-dir" "/var/lib/tavi/data"',
      'Environment="TAVI_SERVICE=1"',
      "Restart=always",
      "ProtectSystem=strict",
      "PrivateDevices=yes",
      // Started with the owner again after a stop, which PartOf= alone does not do.
      "WantedBy=multi-user.target dev.tavi.serve.service",
    ])
      expect(lines).toContain(line);
    // It writes nothing, so nothing is opened for it to write.
    expect(lines.some((line) => line.startsWith("ReadWritePaths="))).toBe(false);
  });

  it("is a user unit without the directives a user manager cannot give", () => {
    const unit = renderBesideUnit({ ...BASE, systemd: { scope: "user" } });
    expect(unit).toContain("After=dev.tavi.serve.service\n");
    expect(unit).toContain("WantedBy=default.target dev.tavi.serve.service\n");
    expect(unit).not.toMatch(/^(User|ProtectSystem|PrivateTmp|PrivateDevices)=/m);
    expect(installStepsOf(unit)).toContain("systemctl --user daemon-reload && systemctl --user enable --now dev.tavi.ui");
  });

  it("starts at login on a Mac and is kept running", () => {
    const unit = renderBesideUnit({ ...BASE, kind: "launchd", port: 9000, logDirectory: "/var/log/tavi" });
    expect(unit.replace(/\s+/g, "")).toContain(
      "<string>ui</string><string>--service</string><string>--data-dir</string><string>/var/lib/tavi/data</string><string>--port</string><string>9000</string>",
    );
    expect(unit).toContain("<key>KeepAlive</key>");
    expect(unit).toContain("<string>/var/log/tavi/tavi-ui.err</string>");
  });

  it("is a Windows logon task with no window", () => {
    const unit = renderBesideUnit({ ...BASE, kind: "task", windowsUser: "STUDY\\ana" });
    expect(unit).toContain("ui --service --data-dir /var/lib/tavi/data --windowless</Arguments>");
    expect(unit).toContain("<Description>Tavi web UI</Description>");
  });

  it("refuses root, and a value that would add a line of its own", () => {
    expect(() => renderBesideUnit({ ...BASE, systemd: {} })).toThrow(/root/);
    expect(() => renderBesideUnit({ ...BASE, systemd: { user: "root" } })).toThrow(/root/);
    expect(renderBesideUnit({ ...BASE, systemd: { user: "root", allowRoot: true } })).not.toMatch(/^User=/m);
    for (const field of ["nodePath", "executablePath", "dataDirectory", "label", "ownerLabel", "logDirectory"] as const)
      expect(() => renderBesideUnit({ ...BASE, [field]: "/x\nExecStartPre=/bin/evil" }), field).toThrow(/unsafe/);
  });
});

describe("tavi service unit --matter", () => {
  const matterUnit = async (...args: string[]) => {
    const io = capture();
    const code = await main(["service", "unit", "--data-dir", "/var/lib/tavi/data", ...args], { io: io.io });
    return { code, out: io.out(), err: io.err() };
  };

  it("asks nothing of the internet where that is wished", async () => {
    const own = ["--matter", "--kind", "systemd", "--user", "ana"];
    expect((await matterUnit(...own)).out).toContain('"matter" "serve" "--data-dir" "/var/lib/tavi/data"\n');
    expect((await matterUnit(...own, "--offline")).out).toContain('"matter" "serve" "--offline" "--data-dir" "/var/lib/tavi/data"\n');
    const other = await matterUnit("--ui", "--offline");
    expect(other).toMatchObject({ code: EXIT.usage });
    expect(other.err).toContain("--offline is for the Matter server's unit");
  });
});

describe("tavi service unit --door", () => {
  const doorUnit = async (...args: string[]) => {
    const io = capture();
    const code = await main(["service", "unit", "--door", "--data-dir", "/var/lib/tavi/data", ...args], { io: io.io });
    return { code, out: io.out(), err: io.err() };
  };

  it("runs `tavi door serve` beside the owner, on each system", async () => {
    const systemd = await doorUnit("--kind", "systemd", "--user", "ana", "--executable", "/opt/tavi/executable.mjs");
    expect(systemd.code).toBe(EXIT.ok);
    expect(systemd.out).toContain("PartOf=dev.tavi.serve.service");
    expect(systemd.out).toContain("Description=Tavi door for the home's boards");
    expect(systemd.out).toContain('"/opt/tavi/executable.mjs" "door" "serve" "--data-dir" "/var/lib/tavi/data"\n');
    // The ports boards are plugged into are there for it, and no other device of the computer's.
    expect(systemd.out).toContain("\nDevicePolicy=closed\nDeviceAllow=char-ttyACM rw\nDeviceAllow=char-ttyUSB rw\n");
    expect(systemd.out).not.toContain("PrivateDevices");
    // Their drivers are loaded first: systemd leaves out a kind it does not know as the unit starts.
    const drivers = "modprobe@cdc_acm.service modprobe@usbserial.service dev.tavi.serve.service\n";
    expect(systemd.out).toContain(`\nAfter=network-online.target ${drivers}Wants=${drivers}`);
    expect(systemd.err).toContain("save it as dev.tavi.door.service, then install it:");
    const logs = join(directories.create(), "logs");
    const launchd = await doorUnit("--kind", "launchd", "--log-dir", logs);
    expect(launchd.out.replace(/\s+/g, "")).toContain("<string>door</string><string>serve</string>");
    expect(statSync(join(logs, "tavi-door.err")).isFile()).toBe(true);
    const task = await doorUnit("--kind", "task");
    expect(task.out).toContain("door serve --data-dir /var/lib/tavi/data --windowless</Arguments>");
  });

  it("holds memory of its own, and lets the child it starts be confined", async () => {
    const own = (await doorUnit("--kind", "systemd", "--user", "ana")).out;
    expect(own).toContain("\nOOMPolicy=continue\nMemoryMax=4G\n");
    expect(own).not.toMatch(/^ProtectKernelTunables=/m);
    const asked = (await doorUnit("--kind", "systemd", "--user", "ana", "--memory-max", "3G")).out;
    expect(asked.match(/^MemoryMax=.*$/gm)).toEqual(["MemoryMax=3G"]);
  });

  it("may write in the devices' folder alone, for their timers", async () => {
    const own = (await doorUnit("--kind", "systemd", "--user", "ana")).out;
    expect(own).toContain("\nExecStartPre=-+/usr/bin/install -d -o ana -m 0750 /var/lib/tavi/data/devices\n");
    expect(own.match(/^(ReadWritePaths|ProtectHome|ProtectSystem)=.*$/gm)).toEqual([
      "ProtectSystem=strict",
      "ReadWritePaths=-/var/lib/tavi/data/devices",
      "ProtectHome=read-only",
    ]);
    const inHome = renderBesideUnit({ ...BASE, which: "door", dataDirectory: "/home/ana/.tavi" });
    expect(inHome).not.toMatch(/^ProtectHome=/m);
    expect(() => renderBesideUnit({ ...BASE, which: "door", dataDirectory: "/srv/our tavi" })).toThrow(/with a space in it/);
  });

  it("refuses another unit's flags, and a port, which `tavi door on` chooses", async () => {
    for (const args of [
      ["--ui"],
      ["--display"],
      ["--port", "9443"],
      ["--serve-arg", "--profile"],
      ["--credential", "key=/etc/key", "--kind", "systemd"],
    ])
      expect((await doorUnit(...args)).code, args.join(" ")).toBe(EXIT.usage);
    expect((await doorUnit("--kind", "task", "--log-dir", directories.create())).err).toMatch(/what the door says there is not kept/);
  });
});

describe("tavi service unit --matter", () => {
  const matterUnit = async (...args: string[]) => {
    const io = capture();
    const code = await main(["service", "unit", "--matter", "--data-dir", "/var/lib/tavi/data", ...args], { io: io.io });
    return { code, out: io.out(), err: io.err() };
  };

  it("runs `tavi matter serve` beside the owner, which may write its own folder alone", async () => {
    const { code, out } = await matterUnit("--kind", "systemd", "--user", "ana", "--executable", "/opt/tavi/executable.mjs");
    expect(code).toBe(EXIT.ok);
    expect(out).toContain('"/opt/tavi/executable.mjs" "matter" "serve" "--data-dir" "/var/lib/tavi/data"\n');
    expect(out).toContain("\nReadWritePaths=-/var/lib/tavi/data/matter\n");
    expect(out).toContain("\nPrivateDevices=yes\n");
    // The keys of the home's things are nobody else's to read.
    expect(out).toContain("install -d -o ana -m 0700 /var/lib/tavi/data/matter\n");
    expect(out).toContain("\nMemoryMax=1G\n");
    expect((await matterUnit("--kind", "launchd")).out.replace(/\s+/g, "")).toContain("<string>matter</string><string>serve</string>");
  });

  it("is not for Windows, whose Tavi reaches a server that the home runs", async () => {
    expect((await matterUnit("--kind", "task")).code).toBe(EXIT.usage);
  });
});

describe("tavi service unit --ui", () => {
  it("prints the unit and how to install it, with no word of what only the owner needs", async () => {
    const { code, out, err } = await unitOf(
      "--kind",
      "systemd",
      "--user",
      "ana",
      "--port",
      "8800",
      "--owner-label",
      "tavi",
      "--node",
      "/usr/bin/node",
    );
    expect(code).toBe(EXIT.ok);
    expect(out).toContain('"--port" "8800"');
    expect(out).toContain("PartOf=tavi.service");
    expect(out).toContain("User=ana");
    expect(err).toContain("save it as dev.tavi.ui.service, then install it:");
    expect(err).not.toContain("--messaging-allow-destination");
  });

  it("makes its own log files, readable to the account alone", async () => {
    const logs = join(directories.create(), "logs");
    const out = join(directories.create(), "ui.plist");
    expect((await unitOf("--kind", "launchd", "--log-dir", logs, "--out", out)).code).toBe(EXIT.ok);
    expect(readFileSync(out, "utf8")).toContain("tavi-ui.log");
    expect(statSync(join(logs, "tavi-ui.log")).isFile()).toBe(true);
    if (process.platform !== "win32") expect(statSync(join(logs, "tavi-ui.err")).mode & 0o777).toBe(0o600);
  });

  it("says what a Windows task does not keep, and what another account may not reach", async () => {
    const task = await unitOf("--kind", "task", "--log-dir", directories.create());
    expect([task.code, task.err]).toEqual([EXIT.usage, expect.stringMatching(/^a Windows task .* is not kept\n$/)]);
    const { code, err } = await unitOf("--kind", "systemd", "--user", "bob", "--executable", "/home/alice/tavi.mjs");
    expect(code).toBe(EXIT.ok);
    expect(err).toMatch(/warning: .*\/home\/alice/);
  });

  it("refuses what is the owner's, another unit's, and a port no account may take", async () => {
    for (const args of [
      ["--serve-arg", "--profile"],
      ["--device-dir", "/run/tavi-device", "--kind", "systemd"],
      ["--after-unit", "a.service", "--kind", "systemd"],
      ["--credential", "key=/etc/key", "--kind", "systemd"],
      ["--display"],
      ["--port", "80"],
      ["--port", "70000"],
      ["--port", "http"],
    ])
      expect((await unitOf(...args)).code, args.join(" ")).toBe(EXIT.usage);
    const io = capture();
    expect(await main(["service", "unit", "--port", "8800"], { io: io.io })).toBe(EXIT.usage);
    expect(io.err()).toContain("--ui");
  });
});
