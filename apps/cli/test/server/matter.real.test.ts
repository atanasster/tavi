import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";

import type { ThingsList } from "@tavi/contracts";
import { capture, delay, needsPosix, temporaryDirectories, waitFor } from "@tavi/test-support";
import { afterAll, describe, expect, it } from "vitest";

import { EXIT } from "../../src/cli/exit.js";
import { resetDataDirectoryAndKey } from "../../src/features/maintenance/reset.js";
import { leaveMatter } from "../../src/features/matter/leave.js";
import { main } from "../../src/main.js";
import { serve } from "../../src/server/serve.js";
import { computer } from "../start/computer.js";
import { fixtureServeOptions } from "../support/serve-fixture.js";

const FIXTURES = join(import.meta.dirname, "../../../../packages/matter/test/fixtures");

/** A light's life in a home: a real owner, the real Matter server beside it, and a pretend lamp on this computer's network. */
describe.skipIf(needsPosix(import.meta.url))("a light that speaks Matter", () => {
  // Short, as a socket's path may be.
  const directories = temporaryDirectories({ prefix: "tavi-light-" });
  const root = directories.create();
  const children: ChildProcess[] = [];
  const run = (...args: readonly string[]): ChildProcess => {
    const child = spawn(process.execPath, args, { stdio: ["pipe", "pipe", "ignore"] });
    children.push(child);
    return child;
  };
  const ends = async (child: ChildProcess): Promise<void> => {
    const ended = new Promise((resolve) => child.once("exit", resolve));
    child.kill();
    await ended;
  };
  /** An owner on `folder`, with the server beside it, and what a person types there. */
  const home = async (folder: string) => {
    mkdirSync(join(folder, "matter"), { recursive: true, mode: 0o700 });
    const server = run(join(FIXTURES, "serve.mjs"), join(folder, "matter"));
    await waitFor(() => existsSync(join(folder, "matter", "matter.sock")));
    const owner = await serve(
      fixtureServeOptions(folder),
      { dataDirectory: folder, drainDeadlineMs: 5_000 },
      { stdout: () => undefined, stderr: () => undefined, isTty: false },
    );
    return {
      types: typing(folder),
      stops: async () => {
        await owner.shutdown("the test is over");
        await ends(server);
      },
    };
  };
  const typing =
    (folder: string) =>
    async (...words: string[]): Promise<string> => {
      const io = capture();
      expect(await main([...words, "--data-dir", folder], { io: io.io }), io.err()).toBe(EXIT.ok);
      return io.out();
    };
  afterAll(() => {
    for (const child of children) child.kill("SIGKILL");
    directories.cleanup();
  });

  it("is added, switched, still there from a backup on another computer, and let go of by a reset", { timeout: 180_000 }, async () => {
    const lamp = run(join(FIXTURES, "pretend.mjs"), join(root, "lamp"), "5641", "20202077", "3300", "white");
    if (lamp.stdout === null) throw new Error("no output");
    let code = "";
    for await (const line of createInterface({ input: lamp.stdout }))
      if (line.startsWith("{")) {
        ({ code } = JSON.parse(line) as { code: string });
        break;
      }
    const [first, second] = [join(root, "one"), join(root, "two")];

    const here = await home(first);
    const added = await here.types("home", "add", code);
    expect(added).toContain("It is added. Say where it is");
    expect(added).toContain("A backup (tavi backup) holds the keys");
    await here.types("home", "place", "matter:home/1", "--room", "Hall", "--name", "Hall lamp");
    expect(await here.types("home", "blink", "matter:home/1")).toBe("It blinks now.\n");
    expect(await here.types("home", "off", "--room", "Hall")).toContain("Hall lamp");
    expect(await here.types("doctor", "--format", "text")).toMatch(/Lights and plugs by matter:home: 1 thing/u);
    const said = await here.types("backup", "--out", join(root, "backup"));
    expect(said).toContain("matter/ holds the keys to your lights and plugs");
    await here.stops();

    expect(await typing(second)("restore", "--from", join(root, "backup"))).toContain("matter/");
    const there = await home(second);
    const lampNow = async () => ((JSON.parse(await there.types("home", "list", "--format", "json")) as ThingsList).things ?? [])[0];
    await waitFor(async () => (await lampNow())?.state === "there", 30_000);
    expect(await lampNow()).toMatchObject({ name: "Hall lamp", room: "Hall" });
    expect(JSON.stringify((await lampNow())?.has)).toContain('"trait":"onOff","value":false');
    await there.types("home", "on", "Hall lamp");
    expect(JSON.stringify((await lampNow())?.has)).toContain('"trait":"onOff","value":true');
    await there.stops();

    // As `tavi reset` does it once nothing runs: it starts the server for as long as the light needs to be told.
    const { system } = computer("linux", second);
    const entryPath = join(import.meta.dirname, "../fixtures/matter-serve.mjs");
    const { things } = await resetDataDirectoryAndKey(second, [], undefined, async (folder) =>
      leaveMatter(folder, { ...system, nodePath: process.execPath, entryPath, sleep: delay }),
    );
    expect(things).toEqual({ left: ["Pretend 3300"], notReached: [] });
    expect(existsSync(join(second, "matter"))).toBe(false);
  });
});
