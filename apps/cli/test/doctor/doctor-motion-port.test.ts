import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";

import { temporaryDirectories } from "@tavi/test-support";
import { afterEach, describe, expect, it } from "vitest";

import { doctorSummary } from "../../src/features/doctor/client.js";
import { motionPortReport } from "../../src/features/doctor/motion-port.js";
import type { DoctorDocument } from "../../src/features/doctor/reports.js";

const directories = temporaryDirectories();
afterEach(() => directories.cleanup());

/** A stand-in `/dev`: a `ttyACM0` and a `/dev/serial/by-id` link to it. */
function fakeDev() {
  const dev = directories.create();
  const port = join(dev, "ttyACM0");
  writeFileSync(port, "");
  const byIdFolder = join(dev, "serial-by-id");
  mkdirSync(byIdFolder);
  const byId = join(byIdFolder, "usb-Raspberry_Pi_Pico_E6614103-if00");
  symlinkSync(port, byId);
  return { port, byIdFolder, byId };
}

describe("the motion controller's port in tavi doctor", () => {
  it("on Linux, points at the by-id link and warns of ModemManager beside a ttyACM port", async () => {
    const { port, byIdFolder, byId } = fakeDev();
    const asked: string[][] = [];
    const run = async (command: string, args: readonly string[]) => {
      asked.push([command, ...args]);
      return "active\n";
    };
    expect(await motionPortReport(port, { platform: "linux", run, byIdFolder })).toEqual({
      path: port,
      stable: false,
      byId,
      modemManager: true,
    });
    expect(asked).toEqual([["systemctl", "is-active", "ModemManager"]]);
    // Named by its by-id link already, and ModemManager off: nothing to say against it.
    expect(await motionPortReport(byId, { platform: "linux", run: async () => "inactive\n", byIdFolder })).toEqual({
      path: byId,
      stable: true,
    });
    // A link a udev rule made names the board as well.
    const named = join(byIdFolder, "..", "tavi-motion");
    symlinkSync(port, named);
    expect(await motionPortReport(named, { platform: "linux", run: async () => "inactive\n", byIdFolder })).toMatchObject({
      stable: true,
    });
    // Nothing there: said so, not advised on.
    expect(await motionPortReport(join(byIdFolder, "gone"), { platform: "linux", byIdFolder })).toEqual({
      path: join(byIdFolder, "gone"),
      missing: true,
    });
  });

  it("asks macOS for the call-out device, and says nothing of a socket", async () => {
    const dev = directories.create();
    for (const name of ["tty.usbmodem1", "cu.usbmodem1"]) writeFileSync(join(dev, name), "");
    expect(await motionPortReport(join(dev, "tty.usbmodem1"), { platform: "darwin" })).toEqual({
      path: join(dev, "tty.usbmodem1"),
      callOut: join(dev, "cu.usbmodem1"),
    });
    expect(await motionPortReport(join(dev, "cu.usbmodem1"), { platform: "darwin" })).toEqual({ path: join(dev, "cu.usbmodem1") });
    const socketPath = join(directories.create(), "motion.sock");
    const server = createServer();
    await new Promise<void>((resolve) => server.listen(socketPath, resolve));
    try {
      expect(await motionPortReport(socketPath, { platform: "linux" })).toEqual({ path: socketPath, socket: true });
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("says in the summary what to change, or that the port is fine", () => {
    const summary = (motionController: unknown) =>
      doctorSummary({
        buildId: "test",
        runtime: { engine: "node", version: "v22", persistenceMode: "in-process", motionController },
      } as unknown as DoctorDocument)
        .split("\n")
        .filter((line) => line.includes("Motion controller"));
    expect(summary({ path: "/dev/ttyACM0", stable: false, byId: "/dev/serial/by-id/usb-pico", modemManager: true })).toEqual([
      '– Motion controller: ModemManager is running and probes /dev/ttyACM0 as a modem; mask it (sudo systemctl mask ModemManager), or add a udev rule with ENV{ID_MM_DEVICE_IGNORE}="1" for the board',
      "– Motion controller: /dev/ttyACM0 may change name when the board is replugged or the device reboots; use /dev/serial/by-id/usb-pico",
    ]);
    expect(summary({ path: "/dev/ttyUSB0", stable: false })).toEqual([
      "– Motion controller: /dev/ttyUSB0 may change name when the board is replugged or the device reboots; use its /dev/serial/by-id/ path, or a udev rule that names it",
    ]);
    expect(summary({ path: "/dev/tty.usbmodem1", callOut: "/dev/cu.usbmodem1" })).toEqual([
      "– Motion controller: /dev/tty.usbmodem1 waits for a carrier on macOS; use /dev/cu.usbmodem1",
    ]);
    expect(summary({ path: "/dev/serial/by-id/usb-pico", stable: true })).toEqual(["✓ Motion controller: /dev/serial/by-id/usb-pico"]);
    expect(summary({ path: "/run/motion.sock", socket: true })).toEqual(["✓ Motion controller: the socket /run/motion.sock"]);
    expect(summary({ path: "/run/motion.sock", missing: true })).toEqual([
      "✗ Motion controller: nothing is at /run/motion.sock; plug the board in, start the simulator, or check the path",
    ]);
    expect(summary(undefined)).toEqual([]);
  });

  it("checks a screen's board on a port of its own as it checks the motion controller's, and says which is which", () => {
    const lines = doctorSummary({
      buildId: "test",
      runtime: {
        engine: "node",
        version: "v22",
        persistenceMode: "in-process",
        motionController: { path: "/dev/serial/by-id/usb-pico", stable: true },
        displayController: { path: "/dev/ttyACM1", stable: false },
      },
    } as unknown as DoctorDocument)
      .split("\n")
      .filter((line) => line.includes("Motion controller") || line.includes("Screen board"));
    expect(lines).toEqual([
      "✓ Motion controller: /dev/serial/by-id/usb-pico",
      "– Screen board: /dev/ttyACM1 may change name when the board is replugged or the device reboots; use its /dev/serial/by-id/ path, or a udev rule that names it",
    ]);
  });
});
