import type { HardwarePayload, HardwareUnit } from "@tavi/contracts";
import { describe, expect, it } from "vitest";

import type { AskOwner } from "../../../src/features/device/join-unit.js";
import type { DeviceCliOptions } from "../../../src/features/device/parse.js";
import { listenOnPort } from "../../../src/features/device/plug-port.js";
import { freePorts, samePort, type PortFolders } from "../../../src/features/device/ports.js";

/** A computer whose folders hold these, and whose links lead there. */
const folders = (held: Readonly<Record<string, readonly string[]>>, links: Readonly<Record<string, string>> = {}): PortFolders => ({
  readdir: async (folder) => held[folder] ?? Promise.reject(new Error("no such folder")),
  realpath: async (path) => links[path] ?? path,
});

describe("the ports a new board may be on", () => {
  it("are those of USB boards, each once, by the link that stays, without any that is taken by either name", async () => {
    const [uno, nano] = ["/dev/serial/by-id/usb-Arduino_Uno_7573-if00", "/dev/serial/by-id/usb-Nano-if00"];
    const linux = folders(
      {
        "/dev": ["ttyS0", "ttyACM1", "ttyACM0", "ttyUSB0", "tty1", "null"],
        "/dev/serial/by-id": ["usb-Nano-if00", "usb-Arduino_Uno_7573-if00"],
      },
      { [uno]: "/dev/ttyACM0", [nano]: "/dev/ttyUSB0" },
    );
    expect(await freePorts([], "linux", linux)).toEqual([uno, nano, "/dev/ttyACM1"]);
    expect(await freePorts(["/dev/ttyACM0"], "linux", linux)).toEqual([nano, "/dev/ttyACM1"]);
    expect(await freePorts([uno, "/dev/ttyACM1"], "linux", linux)).toEqual([nano]);
    // No board with an id is plugged in: the folder is not there.
    expect(await freePorts([], "linux", folders({ "/dev": ["ttyACM0"] }))).toEqual(["/dev/ttyACM0"]);
    const mac = folders({
      "/dev": ["cu.Bluetooth-Incoming-Port", "cu.usbmodem1101", "tty.usbmodem1101", "cu.wlan-debug", "cu.usbserial-10"],
    });
    expect(await freePorts([], "darwin", mac)).toEqual(["/dev/cu.usbmodem1101", "/dev/cu.usbserial-10"]);
    expect(await freePorts([], "win32", mac)).toEqual([]);
  });

  it("are one under either of its names, and none that is not there", async () => {
    const link = "/dev/serial/by-id/usb-Uno";
    const linux = folders({}, { [link]: "/dev/ttyACM0" });
    expect(await samePort("/dev/ttyACM0", ["/dev/ttyACM1", link], linux)).toBe(link);
    expect(await samePort(link, ["/dev/ttyACM0"], linux)).toBe("/dev/ttyACM0");
    expect(await samePort("/dev/ttyACM1", [link], linux)).toBeUndefined();
  });
});

describe("tavi device plug <port>", () => {
  const UNO = {
    id: "0a".repeat(16),
    client: "uno-room",
    cable: { port: "/dev/ttyACM0", baud: 57_600 },
  } as unknown as HardwareUnit;

  async function listened(over: Partial<DeviceCliOptions> = {}, { comesAt = 2, refuses = false, knownAs = "/dev/ttyACM0" } = {}) {
    const asked: HardwarePayload[] = [];
    let [out, err, looks] = ["", "", 0];
    const owner: AskOwner = async <T>(payload: HardwarePayload) => {
      asked.push(payload);
      if (payload.action === "listen") return refuses ? { exit: 4 } : { result: { port: knownAs } as T };
      looks += 1;
      // One with no cable, and one that waited there at another rate.
      const others = [
        { ...UNO, cable: null },
        { ...UNO, cable: { port: knownAs, baud: 300 } },
      ];
      return { result: { units: looks >= comesAt ? [...others, UNO] : others } as T };
    };
    const exit = await listenOnPort(
      { action: "plug", port: "/dev/ttyACM0", ...over },
      { stdout: (text) => void (out += text), stderr: (text) => void (err += text), isTty: false },
      owner,
      ({ client }) => `${client} waits\n`,
      "its link is better\n",
      { speaksMs: 20, lookMs: 1 },
    );
    return { exit, out, err, asked };
  }

  it("says which board is there, once it said who it is", async () => {
    const { exit, out, asked } = await listened({ baud: 57_600 });
    expect([exit, out]).toEqual([0, "uno-room waits\n"]);
    expect(asked).toEqual([{ action: "listen", cable: { port: "/dev/ttyACM0", baud: 57_600 } }, { action: "units" }, { action: "units" }]);
    const link = { baud: 57_600, port: "/dev/serial/by-id/usb-Uno" };
    expect(JSON.parse((await listened({ ...link, format: "json" })).out)).toEqual({ unit: UNO });
  });

  it("says what may be wrong when nothing speaks there, and ends with a refusal", async () => {
    const silent = await listened({}, { comesAt: Number.POSITIVE_INFINITY });
    expect(silent).toMatchObject({ exit: 8, out: "" });
    expect(silent.err).toMatch(/nothing on \/dev\/ttyACM0 .*115200 baud.*ten minutes.*\nits link is better\n$/u);
    const carried = await listened({ port: "hall/pi/uno" }, { comesAt: Number.POSITIVE_INFINITY, knownAs: "hall/pi/uno" });
    expect(carried.err).toMatch(/nothing on hall\/pi\/uno .*is hall\/pi, which carries it, connected, and is the door on\?/u);
    expect(carried.err).not.toContain("baud");
    expect(await listened({}, { refuses: true })).toMatchObject({ exit: 4, out: "", err: "", asked: [{ action: "listen" }] });
  });
});
