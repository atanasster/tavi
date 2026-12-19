import { capture } from "@tavi/test-support";
import { describe, expect, it } from "vitest";

import { EXIT, main } from "../../src/main.js";

/**
 * A spoken device's two units: the owner's, which makes the device folder and
 * joins the sidecar's group, and the sidecar's, which hears and speaks with
 * the sound devices and no network.
 */

async function unitOf(...args: string[]): Promise<{ code: number; out: string; err: string }> {
  const io = capture();
  const code = await main(["service", "unit", "--kind", "systemd", "--data-dir", "/var/lib/tavi/data", ...args], { io: io.io });
  return { code, out: io.out(), err: io.err() };
}

describe("tavi service unit for a spoken device", () => {
  it("renders the sidecar's unit: its own account, the sound and video devices only, no network", async () => {
    const { code, out } = await unitOf("--device");
    expect(code).toBe(EXIT.ok);
    for (const line of [
      "User=tavi-device",
      "Group=tavi-device",
      "SupplementaryGroups=audio video",
      "ExecStart=/usr/local/bin/tavi-device --device-dir /run/tavi-device --models /var/lib/tavi-device/models",
      "After=dev.tavi.serve.service sound.target",
      "PrivateNetwork=yes",
      "RestrictAddressFamilies=AF_UNIX",
      "DevicePolicy=closed",
      "DeviceAllow=char-alsa rw",
      "StateDirectory=tavi-device",
      "ProtectSystem=strict",
      // The audio path is killed last and may run its audio thread in real time.
      "OOMScoreAdjust=-900",
      "LimitRTPRIO=20",
      "CPUWeight=500",
    ])
      expect(out).toContain(line);
    expect(out).toContain("sudo cp dev.tavi.device.service /etc/systemd/system/dev.tavi.device.service");
  });

  it("opens the GPIO chip and a microphone array's USB control interface only when asked, with the udev rules that make them its group's", async () => {
    const plain = await unitOf("--device");
    expect(plain.out).not.toMatch(/gpiochip|usb_device|udev/);
    const { code, out } = await unitOf("--device", "--gpio", "--usb-array", "20B1:4F00");
    expect(code).toBe(EXIT.ok);
    expect(out).toContain(
      "DeviceAllow=char-alsa rw\nDeviceAllow=char-video4linux rw\nDeviceAllow=char-gpiochip rw\nDeviceAllow=char-usb_device rw\n",
    );
    expect(out).toContain('#   SUBSYSTEM=="gpio", KERNEL=="gpiochip*", GROUP:="tavi-device", MODE:="0660"');
    expect(out).toContain(
      '#   SUBSYSTEM=="usb", ENV{DEVTYPE}=="usb_device", ATTR{idVendor}=="20b1", ATTR{idProduct}=="4f00", GROUP:="tavi-device", MODE:="0660"',
    );
    expect(out).toContain("/etc/udev/rules.d/60-dev.tavi.device.rules");
    // The rules go in the header, before the unit's first section.
    expect(out.indexOf("udevadm")).toBeLessThan(out.indexOf("[Unit]"));
    const usbOnly = await unitOf("--device", "--usb-array", "20b1:4f00");
    expect(usbOnly.out).toContain("DeviceAllow=char-usb_device rw");
    // libusb listens for hotplug on netlink; nothing else gets it.
    expect(usbOnly.out).toContain("RestrictAddressFamilies=AF_UNIX AF_NETLINK\n");
    expect(plain.out).toContain("RestrictAddressFamilies=AF_UNIX\n");
    expect(usbOnly.out).not.toContain("gpiochip");
    for (const bad of ["20b1", "20b1:4f0", "20b1:4f00:1", "xyzw:4f00", '20b1:4f00"'])
      expect((await unitOf("--device", "--usb-array", bad)).code, bad).toBe(EXIT.usage);
    // They are the sidecar's, not the owner's.
    expect((await unitOf("--user", "tavi", "--gpio")).code).toBe(EXIT.usage);
    expect((await unitOf("--user", "tavi", "--usb-array", "20b1:4f00")).code).toBe(EXIT.usage);
  });

  it("takes its paths, account and owner from flags, and refuses root and the owner's flags", async () => {
    const custom = await unitOf(
      "--device",
      "--sidecar",
      "/opt/tavi-device/bin/tavi-device",
      "--device-dir",
      "/run/voice",
      "--owner-label",
      "tavi",
    );
    expect(custom.out).toContain("ExecStart=/opt/tavi-device/bin/tavi-device --device-dir /run/voice");
    expect(custom.out).toContain("Wants=tavi.service");
    expect((await unitOf("--device", "--user", "root")).code).toBe(EXIT.usage);
    expect((await unitOf("--device", "--serve-arg", "--low-memory")).code).toBe(EXIT.usage);
    expect((await unitOf("--device", "--sidecar", "relative/path")).code).toBe(EXIT.usage);
    expect((await unitOf("--sidecar", "/usr/bin/x")).code).toBe(EXIT.usage);
    const io = capture();
    expect(await main(["service", "unit", "--kind", "launchd", "--device"], { io: io.io })).toBe(EXIT.usage);
    // Rendered on a laptop for the board, it is a systemd unit without --kind.
    const anywhere = capture();
    expect(await main(["service", "unit", "--device"], { io: anywhere.io })).toBe(EXIT.ok);
    expect(anywhere.out()).toContain("[Service]");
  });

  it("makes the owner's device folder before each start, joins its group, and starts serve with the device profile", async () => {
    const { code, out } = await unitOf("--user", "tavi", "--device-dir", "/run/tavi-device");
    expect(code).toBe(EXIT.ok);
    expect(out).toContain("SupplementaryGroups=tavi-device");
    expect(out).toContain("ExecStartPre=+/usr/bin/install -d -o tavi -g tavi-device -m 0750 /run/tavi-device");
    expect(out).toContain("Environment=TAVI_DEVICE_DIR=/run/tavi-device");
    // Killed after the detector, the web UI and the model server, before the sidecar.
    expect(out).toContain("OOMScoreAdjust=-500");
    expect(out).toContain("CPUWeight=200");
    // The device profile implies low memory, and its unit takes the same caps.
    expect(out).toContain('Environment="NODE_OPTIONS=--max-old-space-size=192 --max-semi-space-size=2"');
    expect(out).toContain("MemoryMax=512M");
    expect(out).toMatch(/ReadWritePaths=[^\n]*\/run\/tavi-device/);
    expect(out).toMatch(/ExecStart=[^\n]* "serve" "--data-dir" "\/var\/lib\/tavi\/data" "--profile" "device"\n/);
    // A profile the operator named is theirs.
    const named = await unitOf("--user", "tavi", "--device-dir", "/run/tavi-device", "--serve-arg=--profile", "--serve-arg=default");
    expect(named.out).not.toContain('"--profile" "device"');
    expect(named.out).not.toContain("MemoryMax=");
    // The profile named in one word is the device's all the same.
    const oneWord = await unitOf("--user", "tavi", "--serve-arg=--profile=device");
    expect(oneWord.out).toContain("MemoryMax=512M");
    expect(oneWord.out).not.toContain('"--low-memory"');
    // An owner that is not a device's keeps the kernel's and the scheduler's defaults.
    const plain = await unitOf("--user", "tavi");
    expect(plain.out).not.toMatch(/OOMScoreAdjust|CPUWeight/);
    // A user unit, or one with no account of its own, has no one to make the folder for.
    expect((await unitOf("--scope", "user", "--device-dir", "/run/tavi-device")).code).toBe(EXIT.usage);
    expect((await unitOf("--allow-root", "--user", "root", "--device-dir", "/run/tavi-device")).code).toBe(EXIT.usage);
    // Root makes the folder the owner's at each start: never a system folder, a home, the data directory, or what systemd expands.
    for (const folder of [
      "/run",
      "/var/lib",
      "/run/../var/lib/tavi",
      "/home/pi/device",
      "/var/lib/tavi/data/device",
      "/var/lib/tavi",
      "/run/tavi-%n",
      "/run/$HOME",
    ]) {
      expect((await unitOf("--user", "tavi", "--device-dir", folder)).code, folder).toBe(EXIT.usage);
      expect((await unitOf("--device", "--device-dir", folder)).code, `--device ${folder}`).toBe(
        folder.startsWith("/var/lib/tavi") && !folder.includes("..") ? EXIT.ok : EXIT.usage,
      );
    }
  });

  it("has a device's owner say when it is ready and ping a watchdog, and start after the model server it names", async () => {
    const device = await unitOf("--user", "tavi", "--device-dir", "/run/tavi-device", "--after-unit", "llama-server.service");
    expect(device.code).toBe(EXIT.ok);
    for (const line of ["Type=notify", "NotifyAccess=all", "WatchdogSec=30", "TimeoutStartSec=5min"]) expect(device.out).toContain(line);
    expect(device.out).toContain("After=network-online.target llama-server.service\nWants=llama-server.service");
    // Any other owner stays a simple unit: nothing in it would say it is ready.
    const plain = await unitOf("--user", "tavi");
    expect(plain.out).toContain("Type=simple");
    expect(plain.out).not.toContain("WatchdogSec");
    expect(plain.out).toContain("After=network-online.target\n");
    expect((await unitOf("--user", "tavi", "--after-unit", "llama server")).code).toBe(EXIT.usage);
    expect((await unitOf("--user", "tavi", "--after-unit", "x.service\nExecStartPre=/bin/sh")).code).toBe(EXIT.usage);
    expect((await unitOf("--device", "--after-unit", "llama-server.service")).code).toBe(EXIT.usage);
  });
});

describe("tavi service unit for a spoken device's screen", () => {
  it("renders the screen's unit: its own account in the device folder's group, the panel and the touch screen only", async () => {
    const { code, out, err } = await unitOf("--display");
    expect(code).toBe(EXIT.ok);
    for (const line of [
      "User=tavi-display",
      "Group=tavi-device",
      "SupplementaryGroups=tavi-display",
      "ExecStart=/usr/local/bin/tavi-display --device-dir /run/tavi-device",
      "After=dev.tavi.serve.service",
      "PrivateNetwork=yes",
      "RestrictAddressFamilies=AF_UNIX\n",
      "DevicePolicy=closed",
      "DeviceAllow=char-drm rw\nDeviceAllow=char-input rw\nNoNewPrivileges=yes",
      "ProtectSystem=strict",
      '#   SUBSYSTEM=="drm", KERNEL=="card[0-9]*", GROUP:="tavi-display", MODE:="0660"',
      '#   SUBSYSTEM=="input", KERNEL=="event*", ENV{ID_INPUT_TOUCHSCREEN}=="1", GROUP:="tavi-display", MODE:="0660"',
      "/etc/udev/rules.d/70-dev.tavi.display.rules",
      "--groups tavi-device tavi-display",
    ])
      expect(out).toContain(line);
    // No sound, no camera, no network, nothing to write: not even through a group.
    expect(out).not.toMatch(/char-alsa|video4linux|AF_INET|AF_NETLINK|audio|StateDirectory|ReadWritePaths/);
    expect(out).not.toMatch(/SupplementaryGroups=.*video/);
    expect(out.indexOf("udevadm")).toBeLessThan(out.indexOf("[Unit]"));
    expect(err).toContain("sudo cp dev.tavi.display.service /etc/systemd/system/dev.tavi.display.service");
  });

  it("takes its renderer, account and folder from flags, and refuses what is not the screen's", async () => {
    const custom = await unitOf(
      "--display",
      "--renderer",
      "/opt/tavi-display/bin/tavi-display",
      "--device-dir",
      "/run/voice",
      "--device-group",
      "voice",
      "--user",
      "panel",
      "--owner-label",
      "tavi",
      "--label",
      "screen",
    );
    expect(custom.code).toBe(EXIT.ok);
    for (const line of [
      "ExecStart=/opt/tavi-display/bin/tavi-display --device-dir /run/voice",
      "User=panel",
      "Group=voice",
      "SupplementaryGroups=panel",
      "After=tavi.service",
      "70-screen.rules",
    ])
      expect(custom.out).toContain(line);
    for (const bad of [
      ["--display", "--device"],
      ["--display", "--gpio"],
      ["--display", "--sidecar", "/usr/bin/x"],
      ["--display", "--low-memory"],
      ["--display", "--serve-arg", "--verbose"],
      ["--display", "--renderer", "relative/path"],
      ["--display", "--usb-array", "20b1:4f00"],
      ["--renderer", "/usr/bin/x"],
      ["--owner-label", "tavi"],
      ["--display", "--kind", "launchd"],
    ])
      expect((await unitOf(...bad)).code, bad.join(" ")).toBe(EXIT.usage);
    // The account the renderer is given: never root, and never the folder's group itself.
    for (const user of ["root", "tavi-device"]) {
      const refused = await unitOf("--display", "--user", user);
      expect(refused.code, user).not.toBe(EXIT.ok);
      expect(refused.err, user).toMatch(/never runs as root|a group of its own/);
    }
  });
});

describe("tavi service unit for the board's model server", () => {
  it("renders llama-server's unit: its own account, on loopback at the preset's port, restarted, and before the owner", async () => {
    const { code, out, err } = await unitOf(
      "--model-server",
      "llama",
      "--model-file",
      "/var/lib/models/qwen.gguf",
      "--server-arg=--mmproj",
      "--server-arg=/var/lib/models/mmproj.gguf",
      "--server-arg=-c",
      "--server-arg=16384",
    );
    expect(code, err).toBe(EXIT.ok);
    for (const line of [
      "User=tavi-model",
      "ExecStart=/usr/local/bin/llama-server -m /var/lib/models/qwen.gguf --host 127.0.0.1 --port 9931 --mmproj /var/lib/models/mmproj.gguf -c 16384",
      "Before=dev.tavi.serve.service",
      "StartLimitIntervalSec=600",
      "StartLimitBurst=5",
      "Restart=always",
      "OOMScoreAdjust=0",
      "IPAddressDeny=any",
      "ProtectSystem=strict",
      "tavi service unit --after-unit dev.tavi.llama.service",
      "tavi setup --preset llamacpp",
    ])
      expect(out).toContain(line);
    expect(out).toContain("sudo cp dev.tavi.llama.service /etc/systemd/system/dev.tavi.llama.service");
    // The owner's unit names it, and starts after it.
    const owner = await unitOf("--after-unit", "dev.tavi.llama.service");
    expect(owner.out).toContain("After=network-online.target dev.tavi.llama.service");
  });

  it("refuses a --server-arg that moves the port or host the unit and the setup preset name (INST-16)", async () => {
    for (const args of [
      ["--server-arg=--port", "--server-arg=1234"],
      ["--server-arg=--host", "--server-arg=0.0.0.0"],
      ["--server-arg=--port=1234"],
    ]) {
      const { code, err } = await unitOf("--model-server", "llama", "--model-file", "/var/lib/models/m.gguf", ...args);
      expect(code, args.join(" ")).toBe(EXIT.usage);
      expect(err).toMatch(/--server-arg --(?:port|host) is refused: the unit listens on 127\.0\.0\.1:9931/);
    }
    // A port-shaped argument of another flag is the operator's.
    expect(
      (await unitOf("--model-server", "llama", "--model-file", "/var/lib/models/m.gguf", "--server-arg=--parallel", "--server-arg=2")).code,
    ).toBe(EXIT.ok);
  });

  it("warns of a model in a home folder its account cannot read, and names the projector a vision model needs (DEV-19)", async () => {
    const home = await unitOf("--model-server", "llama", "--model-file", "/home/atana/models/qwen.gguf");
    expect(home.code).toBe(EXIT.ok);
    expect(home.out).toContain("# WARNING: /home/atana/models/qwen.gguf is in a home folder, which tavi-model usually cannot read");
    expect(home.out).toContain("--server-arg=--mmproj");
    const placed = await unitOf("--model-server", "llama", "--model-file", "/var/lib/models/qwen.gguf");
    expect(placed.out).not.toContain("WARNING");
    // A path given as a flag's value counts too.
    const projector = await unitOf(
      "--model-server",
      "llama",
      "--model-file",
      "/var/lib/models/qwen.gguf",
      "--server-arg=--mmproj=/home/atana/models/mmproj.gguf",
    );
    expect(projector.out).toContain("# WARNING: /home/atana/models/mmproj.gguf is in a home folder");
  });

  it("renders Ollama's: its models in its own state folder, the network it pulls them over, and the owner it starts before", async () => {
    const { code, out, err } = await unitOf("--model-server", "ollama", "--owner-label", "dev.tavi.kitchen", "--label", "ollama-kitchen");
    expect(code, err).toBe(EXIT.ok);
    for (const line of [
      "ExecStart=/usr/local/bin/ollama serve",
      "Environment=OLLAMA_HOST=127.0.0.1:11434",
      "Environment=OLLAMA_MODELS=/var/lib/ollama-kitchen/models",
      "StateDirectory=ollama-kitchen",
      "Before=dev.tavi.kitchen.service",
      "Restart=always",
    ])
      expect(out).toContain(line);
    expect(out).not.toContain("IPAddressDeny");
  });

  it("refuses what the model server's unit does not take", async () => {
    for (const [args, reason] of [
      [["--model-server", "llama"], /needs its model: --model-file/],
      [["--model-server", "ollama", "--model-file", "/m.gguf"], /Ollama pulls its models/],
      [["--model-server", "vllm"], /must be one of llama, ollama/],
      [["--model-server", "llama", "--model-file", "m.gguf"], /absolute path/],
      [["--model-server", "llama", "--model-file", "/m.gguf", "--server-arg=a b"], /one word/],
      [["--model-server", "llama", "--model-file", "/m.gguf", "--display"], /render different units/],
      [
        ["--model-server", "llama", "--model-file", "/m.gguf", "--after-unit", "x.service"],
        /is for the owner's unit, not the model server's/,
      ],
      [["--model-server", "ollama", "--device-dir", "/run/tavi-device"], /is not for the model server's unit/],
      [["--model-file", "/m.gguf"], /are for the model server's unit/],
      [["--model-server", "llama", "--model-file", '/m"x.gguf'], /--model-file must be an absolute path/],
      [["--model-server", "ollama", "--server", "/opt/o\\llama"], /--server must be an absolute path/],
      [["--model-server", "ollama", "--user", "root"], /never runs as root/],
    ] as const) {
      const refused = await unitOf(...args);
      expect(refused.code, args.join(" ")).toBe(EXIT.usage);
      expect(refused.err, args.join(" ")).toMatch(reason);
    }
    // A systemd unit only: never one rendered for launchd under its name.
    const io = capture();
    expect(await main(["service", "unit", "--kind", "launchd", "--model-server", "ollama"], { io: io.io })).toBe(EXIT.usage);
    expect(io.err()).toMatch(/systemd units/);
  });
});
