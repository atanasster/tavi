import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { gunzipSync } from "node:zlib";

import type { HomeSensorFact, ThingHears, ThingTrait, ThingValue } from "@tavi/contracts";
import { needsPosix, temporaryDirectories, THING_PROVIDER_KEEPS, waitFor } from "@tavi/test-support";
import { WebSocket } from "ws";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createMatterProvider, matterSocketOf } from "../src/index.js";
import { openMatterWire } from "../src/wire.js";

const FIXTURES = join(import.meta.dirname, "fixtures");
const WITHIN_MS = 10_000;

/** The Matter server as Tavi runs it, and pretend things on this computer's own network. */
describe.skipIf(needsPosix(import.meta.url))("things that speak Matter, with their server", () => {
  // Short, as a socket's path may be.
  const directories = temporaryDirectories({ prefix: "tavi-matter-" });
  const folder = directories.create();
  const children: ChildProcess[] = [];
  const run = (args: readonly string[]): ChildProcess => {
    const child = spawn(process.execPath, args, { stdio: ["pipe", "pipe", "ignore"] });
    children.push(child);
    return child;
  };
  const make = () => createMatterProvider({ server: "home", at: { socket: matterSocketOf(folder) }, againMs: 200 });
  const pretend = async (index: number, what: string): Promise<{ readonly child: ChildProcess; readonly code: string }> => {
    const child = run([
      ...[join(FIXTURES, "pretend.mjs"), join(folder, `thing-${String(index)}`), String(5600 + index)],
      ...[String(20_202_020 + index), String(3000 + index * 300), what],
    ]);
    if (child.stdout === null) throw new Error("no output");
    for await (const line of createInterface({ input: child.stdout }))
      if (line.startsWith("{")) return { child, code: (JSON.parse(line) as { code: string }).code };
    throw new Error("the pretend thing did not start");
  };
  /** A provider that runs, with what it said. */
  const listening = () => {
    const provider = make();
    const controller = new AbortController();
    const values = new Map<string, ThingValue>();
    const facts = new Map<string, HomeSensorFact>();
    const told: ThingHears = {
      ...{ thing: () => undefined, unsure: () => undefined, pressed: () => undefined, away: () => undefined, gone: () => undefined },
      ...{ down: () => undefined, back: () => undefined },
      value: ({ id, trait }, value) => void values.set(`${id} ${trait}`, value),
      senses: ({ id, part }, fact) => void facts.set(`${id}/${part}`, fact),
    };
    const ran = provider.start(told, controller.signal);
    const how = (id: string, trait: ThingTrait) => values.get(`${id} ${trait}`);
    return { provider, how, facts, signal: controller.signal, ends: async () => (controller.abort(), await ran) };
  };
  let server: ChildProcess;
  let door: ChildProcess;

  beforeAll(async () => {
    server = run([join(FIXTURES, "serve.mjs"), folder]);
    const { provider, signal, ends } = listening();
    const all = await Promise.all([pretend(1, "color"), pretend(2, "white,warmth"), pretend(3, "door")]);
    door = all[2].child;
    for (const { code } of all) {
      const stages: string[] = [];
      const added = await provider.add({ code }, (stage) => stages.push(stage), signal);
      expect(added, JSON.stringify(added)).toMatchObject({ ok: true, things: [{ there: true }] });
      expect([stages[0], stages.at(-1)]).toEqual(["finding", "finishing"]);
    }
    await ends();
  }, 150_000);
  afterAll(() => {
    for (const child of children) child.kill("SIGKILL");
    directories.cleanup();
  });

  for (const { name, holds } of THING_PROVIDER_KEEPS)
    it(name, { timeout: 40_000 }, async () => await holds({ provider: make(), withinMs: WITHIN_MS }));

  it("tells colours and whites as they are shown, and what else a lamp and a door sense", { timeout: 40_000 }, async () => {
    const { provider, how, facts, ends } = listening();
    const [color, white] = ["matter:home/1", "matter:home/2"];
    const within = async (is: () => boolean) => await waitFor(is, WITHIN_MS);
    await within(() => how(white, "colorTemp") === 300 && facts.size >= 2);
    expect(facts.get("matter:home/2/2")).toEqual({ is: "temperature", value: 21.5 });
    expect(facts.get("matter:home/3/1")).toEqual({ is: "contact", open: false });
    door.stdin?.write("open\n");
    await within(() => JSON.stringify(facts.get("matter:home/3/1")) === JSON.stringify({ is: "contact", open: true }));

    expect(await provider.set([{ id: color, part: "1" }], "color", { hue: 170, saturation: 200 })).toEqual([{ id: color, part: "1" }]);
    await within(() => JSON.stringify(how(color, "color")) === JSON.stringify({ hue: 170, saturation: 200 }));
    await provider.set(
      [color, white].map((id) => ({ id, part: "1" })),
      "colorTemp",
      370,
    );
    await within(() => how(color, "colorTemp") === 370 && how(white, "colorTemp") === 370);
    expect(how(color, "color")).toEqual({ hue: 0, saturation: 0 });
    expect(await provider.blink(color)).toBe(true);
    expect((await provider.nodes()).map(({ id }) => id)).toEqual([color, white, "matter:home/3"]);
    await ends();
  });

  it("says that a code is no code", { timeout: 40_000 }, async () => {
    const { provider, signal, ends } = listening();
    expect(await provider.add({ code: "11111111111" }, () => undefined, signal)).toMatchObject({ ok: false, why: "badCode" });
    await ends();
  });

  it("writes the Wi-Fi that a new thing is given to no file", { timeout: 40_000 }, async () => {
    const wire = await openMatterWire({ socket: matterSocketOf(folder) }, () => undefined);
    const password = "correct horse battery";
    await wire.ask("set_wifi_credentials", { id: "tavi-adding", ssid: "Attic", credentials: password });
    expect(await wire.ask("get_all_credentials")).toMatchObject({
      wifi: expect.arrayContaining([{ id: "tavi-adding", ssid: "Attic" }]) as unknown,
    });
    const kept = join(folder, "server");
    const holds = () =>
      readdirSync(kept, { recursive: true, withFileTypes: true })
        .filter((one) => one.isFile())
        .map((one) => join(one.parentPath, one.name))
        .filter((path) => {
          const raw = readFileSync(path);
          return (path.endsWith(".gz") ? gunzipSync(raw) : raw).includes(password);
        });
    expect(holds()).toEqual([]);
    await wire.ask("remove_wifi_credentials", { id: "tavi-adding" });
    expect(JSON.stringify(await wire.ask("get_all_credentials"))).not.toContain("Attic");
    expect(holds()).toEqual([]);
    wire.close();
  });

  it("answers what Tavi asks on its socket alone, and at no port of the network", { timeout: 40_000 }, async () => {
    const listens = execFileSync("lsof", ["-nP", "-a", "-p", String(server.pid), "-iTCP", "-sTCP:LISTEN"], { encoding: "utf8" });
    const ports = [...new Set([...listens.matchAll(/:(\d+) \(LISTEN\)/gu)].map(([, port]) => Number(port)))];
    const addresses = Object.values(networkInterfaces()).flatMap((all) =>
      (all ?? []).flatMap((one) => (one.family === "IPv4" ? [one.address] : [])),
    );
    const answers = async (address: string, port: number): Promise<boolean> =>
      await new Promise((resolve) => {
        const socket = new WebSocket(`ws://${address}:${String(port)}/ws`, { handshakeTimeout: 1_500 });
        const over = (is: boolean) => () => {
          socket.terminate();
          resolve(is);
        };
        socket.on("open", over(true));
        socket.on("error", over(false));
      });
    const tried = await Promise.all(addresses.flatMap((address) => [...ports, 5580].map(async (port) => await answers(address, port))));
    expect(tried.filter(Boolean)).toEqual([]);
  });

  it("lets go of a thing, which then says that it is nobody's", { timeout: 40_000 }, async () => {
    const { provider, ends } = listening();
    expect(await provider.remove("matter:home/3")).toBe(true);
    expect((await provider.nodes()).map(({ id }) => id)).toEqual(["matter:home/1", "matter:home/2"]);
    await ends();
  });
});
