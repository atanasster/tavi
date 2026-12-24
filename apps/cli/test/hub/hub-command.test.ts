import { DEFAULT_HUB_PORT } from "@tavi/contracts";
import { capture, temporaryDirectories, waitFor } from "@tavi/test-support";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";

import { parseArgs } from "../../src/cli/parse.js";
import { hubCliCommand } from "../../src/features/hub/client.js";
import type { HubCommandOptions } from "../../src/features/hub/parse.js";
import { peopleCliCommand } from "../../src/features/people/client.js";
import { startUiBridge } from "../../src/server/ui-bridge.js";
import { hubOwner, PASSWORD } from "../support/hub-owner.js";

const directories = temporaryDirectories({ prefix: "tavi-hub-command-" });
const running: (() => unknown)[] = [];
afterEach(async () => {
  for (const stop of running.splice(0).reverse()) await stop();
  directories.cleanup();
});

/** An address no computer of a test has: nothing is opened for it. */
const LISTEN = ["10.255.255.254"];
const OTHER_PASSWORD = "four wooden garden chairs";

async function hub(dataDirectory: string, options: Partial<HubCommandOptions> & Pick<HubCommandOptions, "action">, stdin = "") {
  const io = capture();
  const exit = await hubCliCommand({ passwordStdin: false, format: "text", ...options, dataDirectory }, io.io, { readStdin: () => stdin });
  return { exit, out: io.out(), err: io.err() };
}

/** Each answer typed once its question shows, at a stand-in terminal. */
async function typing(
  answers: readonly (readonly [question: string, answer: string])[],
  command: (typed: { input: PassThrough }, io: ReturnType<typeof capture>["io"]) => Promise<number>,
) {
  const input = Object.assign(new PassThrough(), { isTTY: true, setRawMode: () => undefined });
  const io = capture(true);
  const done = command({ input }, io.io);
  let seen = 0;
  for (const [question, answer] of answers) {
    await waitFor(() => io.out().includes(question, seen), 5_000);
    seen = io.out().indexOf(question, seen) + question.length;
    input.write(answer);
  }
  return { exit: await done, out: io.out(), err: io.err() };
}

describe("tavi hub", () => {
  it("names the home, for the sign-in page", async () => {
    const parsed = parseArgs(["hub", "on", "--home", "The Hill"]);
    expect(parsed).toMatchObject({ command: "hub", hub: { home: "The Hill" } });
    expect(() => parseArgs(["hub", "on", "--home", "two\nlines"])).toThrow("--home must be a name");
    expect(() => parseArgs(["hub", "off", "--home", "The Hill"])).toThrow("hub off does not accept --home");
    const directory = directories.create();
    await hub(directory, { action: "on", home: "The Hill", listen: LISTEN, passwordStdin: true }, PASSWORD);
    expect(JSON.parse((await hub(directory, { action: "status", format: "json" })).out)).toMatchObject({ mode: "hub", home: "The Hill" });
  });

  it.each(["with no owner running", "at a running owner"])("turns on, says where, and turns off, %s", async (where) => {
    const directory = directories.create();
    if (where === "at a running owner") await hubOwner(directory, running);
    expect((await hub(directory, { action: "status" })).out).toContain("The hub is off");
    expect(await hub(directory, { action: "url" })).toMatchObject({ exit: 4, out: "" });

    const on = await hub(directory, { action: "on", name: "Ana", listen: LISTEN, passwordStdin: true }, `${PASSWORD}\r\n`);
    expect(on.exit, on.err).toBe(0);
    expect(on.out).toContain("Ana signs in at");
    expect(on.out).toContain(`http://10.255.255.254:${String(DEFAULT_HUB_PORT)}\n`);
    expect(on.out).toContain(where === "at a running owner" ? "run `tavi ui`" : "run `tavi serve` and `tavi ui`");
    expect(on.out).toContain("plain http");
    expect(on.out).not.toContain(PASSWORD);

    // The password is kept: none is asked for again.
    expect((await hub(directory, { action: "on", port: 8800 })).exit).toBe(0);
    const url = await hub(directory, { action: "url" });
    expect(url).toMatchObject({ exit: 0, out: "http://10.255.255.254:8800\n" });
    expect(url.err).toContain("Nothing answers there yet");
    expect(JSON.parse((await hub(directory, { action: "status", format: "json" })).out)).toMatchObject({
      mode: "hub",
      port: 8800,
      listen: LISTEN,
      admin: { name: "Ana", hasPassword: true },
    });
    const off = (await hub(directory, { action: "off" })).out;
    expect(off).toContain("everybody is signed out");
    // Nobody told a `tavi ui` left running.
    expect(off.includes("within a minute")).toBe(where === "with no owner running");
  });

  it("asks for a name and a password the first time, the password twice and unseen", async () => {
    const directory = directories.create();
    const asked = await typing(
      [
        ["Your name", "Ana\n"],
        ["New password for Ana", "ana\r"],
        ["at least", " spaced out boats \r"],
        ["Again", "spaced out boats\r"],
        ["not the same", " spaced out boats \r"],
        ["Again", " spaced out boats \r"],
      ],
      async (typed, io) =>
        await hubCliCommand({ action: "on", listen: LISTEN, passwordStdin: false, format: "text", dataDirectory: directory }, io, typed),
    );
    expect(asked.exit, asked.err).toBe(0);
    expect(asked.out).toContain("Ana signs in at");
    expect(asked.out).not.toContain("spaced out");
  });

  it("gives the directory back while it asks: an owner that starts meanwhile is the one it turns on", async () => {
    const directory = directories.create();
    const input = Object.assign(new PassThrough(), { isTTY: true, setRawMode: () => undefined });
    const io = capture(true);
    const done = hubCliCommand({ action: "on", listen: LISTEN, passwordStdin: false, format: "text", dataDirectory: directory }, io.io, {
      input,
    });
    await waitFor(() => io.out().includes("Your name"), 5_000);
    const owner = await hubOwner(directory, running);
    input.write("Ana\n");
    await waitFor(() => io.out().includes("New password"), 5_000);
    input.write(`${PASSWORD}\r`);
    await waitFor(() => io.out().includes("Again"), 5_000);
    input.write(`${PASSWORD}\r`);
    expect(await done, io.err()).toBe(0);
    expect((await owner.terminal.request("hub", { action: "status" }, "meanwhile")).result).toMatchObject({
      mode: "hub",
      admin: { name: "Ana", hasPassword: true },
    });
  });

  it("says a running `tavi ui` could not open the addresses, rather than to run it", async () => {
    const directory = directories.create();
    await hubOwner(directory, running);
    const bridge = await startUiBridge({ dataDirectory: directory, followsHub: true });
    running.push(() => bridge.close());
    const on = async () => await hub(directory, { action: "on", listen: LISTEN, passwordStdin: true }, `${PASSWORD}\n`);
    await on();
    await waitFor(async () => (await hub(directory, { action: "status" })).out.includes("could not open"), 5_000);
    expect((await on()).out).toContain(`may have port ${String(DEFAULT_HUB_PORT)}`);
    expect((await hub(directory, { action: "url" })).err).toContain("could not open");
  });

  it("changes nothing when it is stopped at a question", async () => {
    const directory = directories.create();
    const stopped = await typing(
      [
        ["Your name", "Ana\n"],
        ["New password", String.fromCharCode(3)],
      ],
      async (typed, io) => await hubCliCommand({ action: "on", passwordStdin: false, format: "text", dataDirectory: directory }, io, typed),
    );
    expect(stopped.exit).toBe(130);
    expect((await hub(directory, { action: "status" })).out).toContain("The hub is off");
  });

  it("needs a password it can be given: with no terminal, on standard input", async () => {
    const directory = directories.create();
    expect(await hub(directory, { action: "on" })).toMatchObject({ exit: 2, err: expect.stringContaining("--password-stdin") });
    expect(await hub(directory, { action: "on", passwordStdin: true }, "\n")).toMatchObject({
      exit: 2,
      err: expect.stringContaining("read no password"),
    });
    expect(await hub(directory, { action: "on", passwordStdin: true }, "short\n")).toMatchObject({ exit: 2 });
  });

  it("reads its flags, and refuses one of another action", () => {
    expect(parseArgs(["hub", "on", "--name", "Ana", "--listen", "10.0.0.7, fd00::7", "--port", "8800", "--password-stdin"])).toEqual({
      command: "hub",
      hub: { action: "on", name: "Ana", listen: ["10.0.0.7", "fd00::7"], port: 8800, passwordStdin: true, format: "text" },
    });
    expect(parseArgs(["hub", "on", "--listen=auto"])).toMatchObject({ hub: { listen: "auto" } });
    for (const wrong of [
      [],
      ["up"],
      ["off", "--port", "1"],
      ["on", "--listen", "study.local"],
      ["on", "--port", "0"],
      ["on", "--name", " "],
      ["url", "x"],
    ])
      expect(() => parseArgs(["hub", ...wrong]), wrong.join(" ")).toThrow();
  });
});

describe("tavi people password", () => {
  it.each(["with no owner running", "at a running owner"])("gives somebody a new password, %s", async (where) => {
    const directory = directories.create();
    if (where === "at a running owner") await hubOwner(directory, running);
    const change = async (name: string, password: string) => {
      const io = capture();
      const exit = await peopleCliCommand(
        { action: "password", name, passwordStdin: true, format: "text", dataDirectory: directory },
        io.io,
        { readStdin: () => `${password}\n` },
      );
      return { exit, out: io.out(), err: io.err() };
    };
    expect(await change("admin", OTHER_PASSWORD)).toMatchObject({ exit: 0, out: expect.stringContaining("new password") });
    expect((await change("nobody", OTHER_PASSWORD)).exit).toBe(4);
    expect((await change("admin", "short")).exit).toBe(2);
    expect((await hub(directory, { action: "on", listen: LISTEN })).exit).toBe(0);
  });

  it("reads one name", () => {
    expect(parseArgs(["people", "password", "Ana Maria"])).toEqual({
      command: "people",
      people: { action: "password", name: "Ana Maria", passwordStdin: false, format: "text" },
    });
    for (const wrong of [[], ["add"], ["password"], ["password", "Ana", "Maria"], ["password", "Ana", "--port", "1"]])
      expect(() => parseArgs(["people", ...wrong]), wrong.join(" ")).toThrow();
  });
});
