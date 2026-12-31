import { X509Certificate } from "node:crypto";
import { Readable } from "node:stream";

import type { JoinTicket } from "@tavi/contracts";
import { freePort } from "@tavi/test-support";
import { afterEach, describe, expect, it } from "vitest";

import { EXIT } from "../../../src/cli/exit.js";
import { checkLinkCommand } from "../../../src/features/device/link-check-command.js";
import type { JoiningHost } from "../../../src/features/device/join-unit.js";
import { parseDevice, type DeviceCliOptions } from "../../../src/features/device/parse.js";
import { JOIN_UNIT } from "../../../../../packages/contracts/test/fixtures/join-vectors.mjs";
import { closeAll, CODE, onNetwork, simulatedUnit } from "../../join/unit.js";
import { benchBoard, type Bench, type Faults } from "../../support/bench-board.js";
import { listens } from "../../support/link-client.js";

const running: (() => void)[] = [];
afterEach(() => {
  for (const stop of running.splice(0)) stop();
  closeAll();
});

const TIMES = { dialMs: 3_000, refusedMs: 100, pingMs: 10, streamMs: 100, soundMs: 100, personMs: 200 };

describe("tavi device check-link", () => {
  /** Runs it, with `typed` at the terminal; `set` sets a board up once stderr says what with. */
  const check = async (
    options: Partial<DeviceCliOptions>,
    typed: readonly string[],
    set: (err: string, port: number) => boolean,
    line: JoiningHost["line"] = async () => expect.fail("no port is opened"),
  ) => {
    const linkPort = await freePort();
    let [out, err] = ["", ""];
    let isSet = false;
    const exit = await checkLinkCommand(
      { action: "check-link", listen: "127.0.0.1", linkPort, ...options },
      {
        stdout: (text) => void (out += text),
        stderr: (text) => {
          err += text;
          if (!isSet) isSet = set(err, linkPort);
        },
        isTty: false,
      },
      {
        input: Readable.from(typed.map((line) => `${line}\n`)),
        line,
        comesMs: 100,
        lookMs: 5,
      },
      TIMES,
    );
    expect(await listens(linkPort)).toBe(false);
    return { exit, out, err };
  };
  const setsUp =
    (bench: Bench, faults: Faults = {}) =>
    (err: string, port: number): boolean => {
      const [, code, root] = /with the code (\d{6}),[\s\S]*?(-----BEGIN[\s\S]+?END CERTIFICATE-----)/.exec(err) ?? [];
      if (code === undefined || root === undefined) return false;
      expect(err).toContain(`wss://127.0.0.1:${String(port)}/link`);
      expect(err).toContain("This waits 10 minutes for it.");
      running.push(benchBoard(port, root, { pair: code }, bench, faults).stop);
      return true;
    };

  it("says what to set a board up with, and then how each thing it has did", async () => {
    const alone = await check({ unattended: true }, [], setsUp({ has: [{ cap: "text" }, { cap: "battery" }] }, { level: false }));
    expect(alone.exit).toBe(EXIT.unavailable);
    expect(alone.out).toMatch(/^ {2}ok {3}certificate: .*\n {2}ok {3}pair: /u);
    expect(alone.out).toMatch(/\n {2}skip text: .*nobody is asked\n/u);
    expect(alone.out).toMatch(/\n {2}FAIL battery: /u);
    const { exit, out } = await check({ format: "json", unattended: true }, [], setsUp({ has: [{ cap: "battery" }] }));
    expect([exit, JSON.parse(out)]).toEqual([
      EXIT.ok,
      { ok: true, checks: expect.arrayContaining([expect.objectContaining({ name: "battery", result: "pass" })]) },
    ]);
  });

  it("asks whoever is at it, takes only a yes for one, and goes on without them once nothing more is typed", async () => {
    const has: Bench["has"] = [{ cap: "cue", confirm: false }, { cap: "clock" }, { cap: "brief" }, { cap: "live" }];
    const { exit, out, err } = await check({}, ["y", ""], setsUp({ has }));
    expect(exit).toBe(EXIT.unavailable);
    expect(err).toContain("Do its lights show that it listens?");
    expect(out).toMatch(/\n {2}ok {3}cue: as the person at it says\n {2}FAIL clock: /u);
    expect(out).toMatch(/\n {2}skip brief: .*nobody answered\n {2}skip live: .*nobody is asked\n/u);
    expect(out).toMatch(/\n {2}ok {3}token refused: /u);
  });

  it("reads a board on a cable, and lets go of its port", async () => {
    const opened: unknown[] = [];
    let destroyed = 0;
    const { exit, out } = await check(
      { port: "/dev/ttyACM0", baud: 57_600 },
      [],
      () => true,
      async (port, baud) => {
        opened.push([port, baud]);
        return { write: () => true, onData: () => undefined, onClose: () => undefined, destroy: () => void (destroyed += 1) };
      },
    );
    expect([exit, opened, destroyed]).toEqual([EXIT.unavailable, [["/dev/ttyACM0", 57_600]], 1]);
    expect(out).toBe("  FAIL hello: no board said who it is in 3 s\n");
  });

  it("does not check a unit that goes back to its home", async () => {
    const unit = simulatedUnit();
    const lost = { ...JOIN_UNIT, state: "joined", network: false };
    Object.assign(unit, { about: { ...unit.about, tavi: lost }, inside: lost, network: ["connected"] });
    const { at } = await onNetwork(unit);
    const { exit, out, err } = await check({ joins: true, unitAddress: at }, [CODE, "2", "open sesame"], () => true);
    expect([exit, out], err).toEqual([EXIT.resumeNotApplicable, ""]);
    expect(err).toContain("it is part of a home, so it was not checked");
  });

  it("says that a unit which did not come is to be reset", async () => {
    const { at } = await onNetwork(simulatedUnit());
    const { exit, err } = await check({ joins: true, unitAddress: at }, [CODE], () => true);
    expect([exit, err.trimEnd().split("\n").at(-1)]).toEqual([
      EXIT.unavailable,
      "the check ended early: reset the unit by its button before it joins a home",
    ]);
  });

  it("joins a unit for the check alone, by its setup code", async () => {
    const unit = simulatedUnit();
    const { at } = await onNetwork(unit);
    const { exit, out, err } = await check({ joins: true, unitAddress: at, unattended: true }, [CODE], (said, port) => {
      if (!said.includes("comes by itself")) return false;
      const { root, token } = unit.given as JoinTicket;
      const pem = new X509Certificate(Buffer.from(root, "base64")).toString();
      const facts = { id: "0a".repeat(16), kind: "bench", store: "open" };
      running.push(benchBoard(port, pem, { ticket: token, unit: facts }, {}).stop);
      return true;
    });
    expect([exit, out], err).toEqual([EXIT.ok, expect.stringMatching(/\n {2}ok {3}join: let in with its ticket\n/u)]);
  });

  it("ends as the join did when the unit was not joined", async () => {
    const unit = simulatedUnit();
    const { at } = await onNetwork(unit);
    const { exit, out, err } = await check({ joins: true, unitAddress: at }, [], () => true);
    expect([exit, out]).toEqual([EXIT.detached, ""]);
    expect(err).toContain("nothing was joined");
  });

  it("takes a cable, an address of a unit, or neither", () => {
    const parsed = (...args: string[]) => parseDevice(["check-link", ...args]);
    expect(parsed("--cable", "/dev/ttyACM0", "--baud", "57600")).toMatchObject({ device: { port: "/dev/ttyACM0", baud: 57_600 } });
    expect(parsed("192.168.1.40", "--join", "--unattended")).toMatchObject({ device: { joins: true, unitAddress: "192.168.1.40" } });
    expect(parsed("--listen", "192.168.1.20", "--port", "9444")).toMatchObject({ device: { listen: "192.168.1.20", linkPort: 9_444 } });
    for (const wrong of [
      ["192.168.1.40"],
      ["--baud", "57600"],
      ["--network", "Home"],
      ["--join", "--cable", "/dev/ttyACM0", "192.168.1.40"],
      ["--cable", "/dev/ttyACM0", "--port", "9444"],
      ["--listen", "0.0.0.0"],
      ["--port", "80"],
    ])
      expect(() => parsed(...wrong), wrong.join(" ")).toThrow();
  });
});
