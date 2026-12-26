import { existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { createConnection, type Socket } from "node:net";
import { dirname } from "node:path";

import { LINK_TUNNEL_MAX_BYTES, type LinkServerMessage } from "@tavi/contracts";
import { needsPosix, temporaryDirectories, waitFor } from "@tavi/test-support";
import { afterEach, describe, expect, it } from "vitest";

import { startSimulatedController } from "../../src/features/device/motion-sim.js";
import { namedDeviceFolder } from "../../src/features/device/named.js";
import { controllerCheckSocket, controllerSocket, openControllerTunnels } from "../../src/features/door/motion-tunnel.js";
import { movingHome, SPEAKS } from "../support/moving-home.js";

const directories = temporaryDirectories({ prefix: "tavi-mt-" });
const running: (() => unknown)[] = [];
afterEach(async () => {
  for (const undo of running.splice(0).reverse()) await undo();
  directories.cleanup();
});

describe.skipIf(needsPosix(import.meta.url))("a motion controller behind a board", () => {
  const place = (options: Partial<Parameters<typeof openControllerTunnels>[0]> = {}) => {
    const folder = directories.create();
    const log: string[] = [];
    const tunnels = openControllerTunnels({ log: (line) => log.push(line), ...options });
    const opened = () => {
      const sent: LinkServerMessage[] = [];
      const tunnel = tunnels.open({ folder, board: "pi", id: "wheels" }, (message) => sent.push(message) > 0);
      running.push(tunnel.close);
      return { ...tunnel, sent };
    };
    return { log, opened, owner: controllerSocket(folder, "pi", "wheels"), check: controllerCheckSocket(folder, "pi", "wheels") };
  };
  const dialled = async (path: string) => {
    await waitFor(() => existsSync(path));
    const socket: Socket = createConnection(path);
    running.push(() => socket.destroy());
    const heard: string[] = [];
    let closed = false;
    socket.on("data", (data) => heard.push(String(data)));
    socket.on("error", () => undefined);
    socket.on("close", () => (closed = true));
    return { socket, heard: () => heard.join(""), closed: () => closed };
  };

  it("is the owner's only while a check that passed is on record, and is one end's at a time", async () => {
    const { opened, owner, check, log } = place();
    const tunnel = opened();
    const checking = await dialled(check);
    checking.socket.write("one\r\ntw");
    await waitFor(() => tunnel.sent.length === 1);
    checking.socket.write("o\n\n");
    await waitFor(() => tunnel.sent.length === 2);
    expect(tunnel.sent).toEqual(["one", "two"].map((text) => ({ type: "line", id: "wheels", text })));
    tunnel.line("back");
    await waitFor(() => checking.heard() === "back\n");
    expect([existsSync(owner), statSync(check).mode & 0o777]).toEqual([false, 0o600]);

    // While it is checked nobody moves it, and while it is moved nobody checks it.
    tunnel.passed(true);
    const early = await dialled(owner);
    await waitFor(early.closed);
    checking.socket.destroy();
    await waitFor(() => tunnel.sent.at(-1)?.type === "closed");
    const moving = await dialled(owner);
    moving.socket.write("three\n");
    await waitFor(() => tunnel.sent.at(-1)?.type === "line");
    const late = await dialled(check);
    await waitFor(late.closed);
    expect(moving.closed()).toBe(false);

    // A check that failed takes it away, and the owner with it.
    tunnel.passed(false);
    await waitFor(moving.closed);
    expect(existsSync(owner)).toBe(false);
    expect(tunnel.sent.at(-1)).toEqual({ type: "closed", id: "wheels" });
    expect(log).toHaveLength(2);
  });

  it("is served again where it was by the board's next connection, whichever of the two ends first", async () => {
    const { opened, owner, check } = place();
    const before = opened();
    before.passed(true);
    const moving = await dialled(owner);
    const after = opened();
    after.passed(true);
    await waitFor(moving.closed);
    before.close();
    const again = await dialled(owner);
    again.socket.write("one\n");
    await waitFor(() => after.sent.length === 1);
    expect(before.sent).toEqual([]);
    after.close();
    await waitFor(again.closed);
    expect([existsSync(owner), existsSync(check)]).toEqual([false, false]);
    expect(after.sent).toHaveLength(1);
  });

  it("lets go of a check that does not end, and of an end whose line the link does not take", async () => {
    const { opened, check, log } = place({ checkMaxMs: 100 });
    const tunnel = opened();
    const forgotten = await dialled(check);
    await waitFor(forgotten.closed);
    expect(log.at(-1)).toContain("the check is closed");
    const long = await dialled(check);
    long.socket.write(`${"x".repeat(LINK_TUNNEL_MAX_BYTES + 1)}\nafter\n`);
    await waitFor(long.closed);
    expect(tunnel.sent.map(({ type }) => type)).toEqual(["closed", "closed"]);
  });

  it("does not take the place of a file that is no socket, and serves nothing on Windows", async () => {
    const mine = place();
    writeFileSync(mine.check, "kept");
    mine.opened();
    await waitFor(() => mine.log.length > 0);
    expect(statSync(mine.check).isFile()).toBe(true);
    const windows = place({ platform: "win32" });
    const tunnel = windows.opened();
    tunnel.passed(true);
    tunnel.line("nobody's");
    expect([existsSync(windows.check), existsSync(windows.owner), windows.log.length]).toEqual([false, false, 1]);
  });
});

const HEAD = {
  manifest: 1,
  device: { model: "desk-head" },
  style: { channel: "speech" },
  capabilities: { moves: { kind: "head", goals: ["look_at"], limits: { panDeg: 60, tiltDeg: 20 }, stopMs: 300 }, speaks: SPEAKS },
  events: [{ id: "lifted", kind: "motion.pickup" }],
};
describe.skipIf(needsPosix(import.meta.url))("a head that a chat in another room points", () => {
  it("points its head by name, once it was said there, and stops it with the turn", async () => {
    let input: object = { panDeg: 25 };
    const { directory, runtime, asks, statusIs, approves, terminal, desk, tells, told } = await movingHome(
      () => ({ device: "desk", tool: "look_at", input }),
      HEAD,
    );
    const socketPath = controllerSocket(namedDeviceFolder(directory, "desk"), "pi", "head");
    mkdirSync(dirname(socketPath), { recursive: true });
    const said: string[] = [];
    const controller = await startSimulatedController({ socketPath, msPer: 40, log: (line) => said.push(line) });
    running.push(controller.close);
    const goals = () => said.filter((line) => line.startsWith("look"));

    // Its controller passed no check: it has no head that anybody may point.
    await statusIs(await asks("move-0"), "completed");
    expect(told()).toMatch(/desk has no [^a-z]+look_at/);
    expect(await runtime.devices.controllerChecked("desk", "pi", "head", true)).toEqual({ stopMs: 300 });

    const chat = await asks("move-1");
    await statusIs(chat, "waiting");
    expect(goals()).toEqual([]);
    await approves(chat, "once");
    await waitFor(() => desk.said().length === 1);
    expect(desk.said()[0]).toMatchObject({ text: "Careful, please. I am about to move." });
    expect(goals()).toEqual([]);
    await tells({ action: "result", id: desk.said()[0]?.id, outcome: "done" });
    await waitFor(() => goals().length > 0);
    await statusIs(chat, "completed");
    expect(told()).toContain("the device measured that it was");

    // A turn that is taken back takes its movement with it, sooner than the line would by falling silent.
    input = { panDeg: -60 };
    const second = await asks("move-2");
    await statusIs(second, "waiting");
    await approves(second, "once");
    await waitFor(() => desk.said().length === 2);
    said.splice(0);
    await tells({ action: "result", id: desk.said()[1]?.id, outcome: "done" });
    await waitFor(() => goals().length > 0);
    const from = performance.now();
    expect(await terminal.ask("cancel", { taskId: second, reason: "not now", operator: "operator" })).toMatchObject({ ok: true });
    await waitFor(() => said.some((line) => line.includes("stopped")));
    expect(performance.now() - from).toBeLessThan(500);
  }, 40_000);

  it("holds still as it is lifted, and as somebody stops it, where the owner itself holds its line", async () => {
    const pathOf = (directory: string) => controllerSocket(namedDeviceFolder(directory, "desk"), "pi", "head");
    const { directory, runtime, asks, statusIs, approves, desk, tells, told } = await movingHome(
      () => ({ device: "desk", tool: "look_at", input: { panDeg: -60 } }),
      HEAD,
      pathOf,
    );
    const socketPath = pathOf(directory);
    mkdirSync(dirname(socketPath), { recursive: true });
    const said: string[] = [];
    const controller = await startSimulatedController({ socketPath, msPer: 60, log: (line) => said.push(line) });
    running.push(controller.close);
    await runtime.devices.controllerChecked("desk", "pi", "head", true);
    const goals = () => said.filter((line) => line.startsWith("look"));
    for (const [at, ends] of [
      () => controller.pickup(),
      async () => await tells({ action: "utterance", text: "stop", utteranceId: "s" }),
    ].entries()) {
      said.splice(0);
      const chat = await asks(`own-${String(at)}`);
      await statusIs(chat, "waiting");
      await approves(chat, "once");
      await waitFor(() => desk.said().length === at + 1);
      await tells({ action: "result", id: desk.said().at(-1)?.id, outcome: "done" });
      await waitFor(() => goals().length > 0);
      await ends();
      await statusIs(chat, "completed");
      expect(told()).toContain("It was stopped before its end.");
    }
  }, 40_000);
});
