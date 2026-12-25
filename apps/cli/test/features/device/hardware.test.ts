import { canonicalJson, IPC_PASSWORD_NEEDED, type HardwarePayload } from "@tavi/contracts";
import { sha256Hex } from "@tavi/node-kit";
import { temporaryDirectories } from "@tavi/test-support";
import { afterEach, describe, expect, it } from "vitest";

import { hardwareCommand, type HardwareDependencies } from "../../../src/features/device/hardware.js";
import { hostCaller } from "../../../src/features/people/caller.js";
import { refuseKeyed } from "../../../src/shared/ipc-decisions.js";
import { withDevices } from "../../support/named-devices.js";

const directories = temporaryDirectories({ prefix: "tavi-hardware-" });
afterEach(() => directories.cleanup());

const refusedWith = (key: string, code: string) => ({ ok: false, error: { code, i18n: { key: `error.${key}` } } });
const DIGEST = "5e".repeat(32);

describe("the devices of a home, from a page", () => {
  it("wait for the password of who signed in a while ago, for what lets something in, puts it in force or takes it out", async () => {
    const directory = directories.create();
    await withDevices(directory, async (registry) => {
      await registry.add("hall", "Hall");
      await registry.admit("hall", "ear", DIGEST);
      await registry.describe("hall", "ear", '{"device":{"model":"ear-one"},"manifest":1}');
      const digest = registry.get("hall")?.manifests[0]?.waiting?.digest ?? "";
      const deps: HardwareDependencies = {
        registry,
        dataDirectory: directory,
        platform: "linux",
        answers: async () => true,
        hasSidecar: () => false,
        reports: async () => [],
        unproven: async (password) => (password === "right" ? undefined : refuseKeyed(IPC_PASSWORD_NEEDED, "error.people.passwordAgain")),
        door: async () => "on",
        doorRuns: async () => true,
        pair: async () => ({ ok: true, result: { code: "123456", expiresAt: "", port: 1, addresses: [], running: true } }),
      };
      const ask = async (payload: HardwarePayload) => await hardwareCommand(deps, payload, hostCaller(true));
      const asked: readonly HardwarePayload[] = [
        { action: "pair", id: "hall" },
        { action: "approve", id: "hall", board: "ear", digest },
        { action: "forget", id: "hall", board: "ear" },
        { action: "remove", id: "hall" },
      ];
      for (const payload of asked) {
        const before = registry.get("hall");
        expect(await ask(payload)).toMatchObject(refusedWith("people.passwordAgain", IPC_PASSWORD_NEEDED));
        expect(registry.get("hall")).toEqual(before);
        expect(await ask({ ...payload, password: "right" } as HardwarePayload)).toMatchObject({ ok: true });
      }
      expect(await ask({ action: "add", name: "Hall lamp" })).toMatchObject({ ok: true, result: { device: { id: "hall-lamp" } } });
      expect(await ask({ action: "area", id: "hall-lamp", area: "Hall" })).toMatchObject({ ok: true });
      expect(await ask({ action: "rename", id: "hall-lamp", name: "Lamp" })).toMatchObject({ ok: true });
      expect(await ask({ action: "list" })).toMatchObject({ result: { door: "on", devices: [{ name: "Lamp", area: "Hall" }] } });
      expect(await ask({ action: "approvals", id: "hall-lamp", on: true })).toMatchObject(
        refusedWith("hardware.terminalOnly", "NOT_AUTHORIZED"),
      );
    });
  });

  it("are named by their name alone, in any script, and never by nothing", async () => {
    const directory = directories.create();
    await withDevices(directory, async (registry) => {
      const deps = {
        registry,
        dataDirectory: directory,
        platform: "linux" as const,
        answers: async () => true,
        hasSidecar: () => false,
        reports: async () => [],
        doorRuns: async () => false,
      };
      const add = async (name?: string) =>
        await hardwareCommand(
          { ...deps, unproven: async () => undefined, door: async () => undefined, pair: undefined },
          { action: "add", ...(name === undefined ? {} : { name }) },
          hostCaller(true),
        );
      expect(await add("Оранжерия")).toMatchObject({ result: { device: { id: "device", name: "Оранжерия" } } });
      expect(await add("Мазе")).toMatchObject({ result: { device: { id: "device-2", name: "Мазе" } } });
      // A folder so deep that only a short id leaves room for its socket.
      const deep = `/${"x".repeat(100 - "//devices/device-3/device.sock".length)}`;
      const third = await hardwareCommand(
        { ...deps, dataDirectory: deep, unproven: async () => undefined, door: async () => undefined, pair: undefined },
        { action: "add", name: "Greenhouse on the balcony" },
        hostCaller(true),
      );
      expect(third).toMatchObject({ result: { device: { id: "device-3" } } });
      // An id is another in no case of its letters.
      await registry.add("Kitchen", "Old one");
      expect(await add("Kitchen")).toMatchObject({ result: { device: { id: "kitchen-2" } } });
      expect(await add()).toMatchObject(refusedWith("hardware.badName", "INVALID_INPUT"));
    });
  });

  it("are plugged in at the terminal alone, each on a port of its own", async () => {
    const directory = directories.create();
    await withDevices(directory, async (registry) => {
      await registry.add("hall");
      await registry.add("cellar");
      await registry.admit("hall", "ear", DIGEST);
      const deps: HardwareDependencies = {
        registry,
        dataDirectory: directory,
        platform: "linux",
        answers: async () => true,
        hasSidecar: (id) => id === "cellar",
        reports: async () => [],
        unproven: async () => undefined,
        door: async () => "off",
        doorRuns: async () => true,
        pair: undefined,
      };
      const ask = async (payload: HardwarePayload, over: Partial<HardwareDependencies> = {}, page = false) =>
        await hardwareCommand({ ...deps, ...over }, payload, hostCaller(page));
      const plug = (port: string, board?: string, id = "hall") => ({
        action: "plug" as const,
        id,
        cable: { port, baud: 9_600 },
        ...(board === undefined ? {} : { board }),
      });
      expect(await ask(plug("/dev/ttyACM0"), {}, true)).toMatchObject(refusedWith("hardware.plugAtTerminal", "NOT_AUTHORIZED"));
      expect(await ask(plug("/dev/ttyACM0"), { platform: "win32" })).toMatchObject(refusedWith("hardware.noCables", "UNSUPPORTED"));
      expect(await ask(plug("/dev/ttyACM0", undefined, "cellar"))).toMatchObject(refusedWith("hardware.hasSidecar", "CONFLICT"));
      expect(await ask(plug("/dev/ttyACM0", undefined, "attic"))).toMatchObject(refusedWith("hardware.unknown", "NOT_FOUND"));
      expect(await ask(plug("/dev/ttyACM0", "ear"))).toMatchObject(refusedWith("hardware.boardDials", "CONFLICT"));
      expect(await ask(plug("/dev/ttyACM0", "an ear"))).toMatchObject(refusedWith("hardware.badBoard", "INVALID_INPUT"));
      expect(await ask(plug("/dev/ttyACM0"))).toMatchObject({ ok: true, result: { board: "cable", running: true } });
      expect(await ask(plug("/dev/ttyACM1"))).toMatchObject({ result: { board: "cable-2" } });
      // The one on that port, with another rate.
      expect(await ask({ ...plug("/dev/ttyACM1"), cable: { port: "/dev/ttyACM1", baud: 57_600 } })).toMatchObject({
        result: { board: "cable-2" },
      });
      expect(await ask(plug("/dev/ttyACM1", "cable"))).toMatchObject(refusedWith("hardware.portTaken", "CONFLICT"));
      // Moved to another port, by its name, with what was approved of it.
      const text = canonicalJson({ manifest: 1, device: { model: "uno-room" } });
      await registry.claim("hall", [{ part: "cable", digest: sha256Hex(text), bytes: text.length }]);
      expect(
        await ask({ action: "describe", id: "hall", board: "cable", text: canonicalJson({ manifest: 1, device: { model: "x" } }) }),
      ).toMatchObject(refusedWith("hardware.otherManifest", "CONFLICT"));
      expect(await ask({ action: "describe", id: "hall", board: "cable", text: "{}" })).toMatchObject({ error: { code: "INVALID_INPUT" } });
      expect(await ask({ action: "describe", id: "hall", board: "nose", text })).toMatchObject(
        refusedWith("hardware.noBoard", "NOT_FOUND"),
      );
      expect(await ask({ action: "describe", id: "hall", board: "cable", text })).toMatchObject({ ok: true });
      expect(registry.named("hall")).toEqual([]);
      // What a board named that was taken out is nothing to the next one of its name.
      const other = canonicalJson({ manifest: 1, device: { model: "other" } });
      await ask(plug("/dev/ttyACM2", "bench"));
      await registry.claim("hall", [{ part: "bench", digest: DIGEST, bytes: 9 }]);
      await ask({ action: "forget", id: "hall", board: "bench" });
      expect(registry.named("hall")).toEqual([]);
      await ask(plug("/dev/ttyACM2", "bench"));
      expect(await ask({ action: "describe", id: "hall", board: "bench", text: other })).toMatchObject({ ok: true });
      await ask({ action: "forget", id: "hall", board: "bench" });
      await registry.approve("hall", "cable", sha256Hex(text));
      expect(await ask(plug("/dev/ttyUSB0", "cable"))).toMatchObject({ result: { board: "cable" } });
      expect(
        registry
          .get("hall")
          ?.parts.map(({ part, cable }) => [part, cable?.port, cable?.baud])
          .sort(),
      ).toEqual([
        ["cable", "/dev/ttyUSB0", 9_600],
        ["cable-2", "/dev/ttyACM1", 57_600],
        ["ear", undefined, undefined],
      ]);
      expect(registry.get("hall")?.manifests).toMatchObject([{ part: "cable", waiting: null }]);
      expect([
        await registry.arrived("hall", "cable"),
        await registry.arrived("hall", "ear"),
        await registry.arrived("hall", "nose"),
      ]).toEqual([true, false, false]);
    });
  });
});
