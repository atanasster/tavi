import { DEFAULT_HUB_PORT, type PeopleLinkResult, type PeopleListResult } from "@tavi/contracts";
import { capture, temporaryDirectories, waitFor } from "@tavi/test-support";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";

import { parseArgs } from "../../src/cli/parse.js";
import { hubCliCommand } from "../../src/features/hub/client.js";
import type { HubCommandOptions } from "../../src/features/hub/parse.js";
import { peopleCliCommand } from "../../src/features/people/client.js";
import { startUiBridge } from "../../src/server/ui-bridge.js";
import { addressOf, connectTo } from "../support/household.js";
import { hubOwner, PASSWORD } from "../support/hub-owner.js";
import { addDevices } from "../support/named-devices.js";

const directories = temporaryDirectories({ prefix: "tavi-hub-command-" });
const running: (() => unknown)[] = [];
afterEach(async () => {
  for (const stop of running.splice(0).reverse()) await stop();
  directories.cleanup();
});

/** An address no computer of a test has: nothing is opened for it. (WSL2 has 10.255.255.254 on each.) */
const LISTEN = ["10.255.254.254"];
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
  it("takes the address of a reverse proxy as a browser says it, and where that proxy is", () => {
    const on = (...flags: string[]) => parseArgs(["hub", "on", ...flags]);
    expect(on("--public-url", "HTTPS://Tavi.Example.com:443/", "--trusted-proxies", "192.168.1.5, fd00::/8")).toMatchObject({
      hub: { publicUrl: "https://tavi.example.com", trustedProxies: ["192.168.1.5", "fd00::/8"] },
    });
    expect(on("--public-url", "", "--trusted-proxies", "")).toMatchObject({ hub: { publicUrl: "", trustedProxies: [] } });
    for (const url of ["http://tavi.example.com", "https://tavi.example.com/home", "https://ana@tavi.example.com", "tavi.example.com"])
      expect(() => on("--public-url", url), url).toThrow("--public-url must be an https address");
    expect(() => on("--trusted-proxies", "nas.local")).toThrow("--trusted-proxies must be addresses");
    expect(() => parseArgs(["hub", "off", "--public-url", ""])).toThrow("hub off does not accept --public-url");
  });

  it("names the home, for the sign-in page", async () => {
    const parsed = parseArgs(["hub", "on", "--home", "The Hill"]);
    expect(parsed).toMatchObject({ command: "hub", hub: { home: "The Hill" } });
    expect(() => parseArgs(["hub", "on", "--home", "two\nlines"])).toThrow("--home must be a name");
    expect(() => parseArgs(["hub", "off", "--home", "The Hill"])).toThrow("hub off does not accept --home");
    const directory = directories.create();
    await hub(directory, { action: "on", home: "The Hill", listen: LISTEN, passwordStdin: true }, PASSWORD);
    expect(JSON.parse((await hub(directory, { action: "status", format: "json" })).out)).toMatchObject({ mode: "hub", home: "The Hill" });
  });

  it.each([true, false])("says what each device becomes, before it asks for anything; with an owner running: %s", async (atOwner) => {
    const directory = directories.create();
    await addDevices(directory, [["kitchen", "Kitchen"]]);
    if (atOwner) await hubOwner(directory, running);
    const { err } = await hub(directory, { action: "on", listen: LISTEN, passwordStdin: true }, PASSWORD);
    expect(err).toContain("Kitchen: shared by everyone at home, with nothing of your memory, reminders or private accounts");
    // On already: nothing changes for them.
    expect((await hub(directory, { action: "on", listen: LISTEN, home: "The Hill" })).err).not.toContain("Kitchen:");
  });

  it.each(["with no owner running", "at a running owner"])("turns on, says where, and turns off, %s", async (where) => {
    const directory = directories.create();
    if (where === "at a running owner") await hubOwner(directory, running);
    expect((await hub(directory, { action: "status" })).out).toContain("The hub is off");
    expect(await hub(directory, { action: "url" })).toMatchObject({ exit: 4, out: "" });

    const on = await hub(directory, { action: "on", name: "Ana", listen: LISTEN, passwordStdin: true }, `${PASSWORD}\r\n`);
    expect(on.exit, on.err).toBe(0);
    expect(on.out).toContain("Ana signs in at");
    expect(on.out).toContain(`http://10.255.254.254:${String(DEFAULT_HUB_PORT)}\n`);
    expect(on.out).toContain(where === "at a running owner" ? "run `tavi ui`" : "run `tavi serve` and `tavi ui`");
    expect(on.out).toContain("The http addresses are not encrypted");
    expect(on.out).not.toContain(PASSWORD);

    // The password is kept: none is asked for again.
    expect((await hub(directory, { action: "on", port: 8800 })).exit).toBe(0);
    const url = await hub(directory, { action: "url" });
    expect(url).toMatchObject({ exit: 0, out: "http://10.255.254.254:8800\n" });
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
    expect(parseArgs(["hub", "tailscale", "on", "--format", "json"])).toMatchObject({
      hub: { action: "tailscale", tailscale: true, format: "json" },
    });
    expect(parseArgs(["hub", "tailscale", "off"])).toMatchObject({ hub: { action: "tailscale", tailscale: false } });
    expect(parseArgs(["hub", "tailscale", "--help"])).toMatchObject({ command: "help" });
    for (const wrong of [
      ["tailscale"],
      ["tailscale", "up"],
      ["tailscale", "on", "off"],
      ["tailscale", "on", "--port", "1"],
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

/** Somebody invited, and in: an account made on a device of their own. */
async function joinAs(directory: string, name: string): Promise<void> {
  const terminal = await connectTo(addressOf(directory), running);
  const { token } = (await terminal.ask("people", { action: "invite", name, role: "member" })).result as PeopleLinkResult;
  const bridge = await connectTo(addressOf(directory), running, "bridge");
  const device = { label: "Safari on iPhone", via: "lan" };
  await bridge.ask("sign-in", { action: "join", token, name, password: OTHER_PASSWORD, keep: true, device });
}

/** `tavi people` with these words, on one data directory. */
const peopleAt =
  (directory: string) =>
  async (...argv: readonly string[]) => {
    const io = capture();
    const parsed = parseArgs(["people", ...argv]);
    if (parsed.people === undefined) throw new Error("not a people command");
    const exit = await peopleCliCommand({ ...parsed.people, dataDirectory: directory }, io.io);
    return { exit, out: io.out(), err: io.err() };
  };

describe("tavi people", () => {
  it.each(["with no owner running", "at a running owner"])("invites, lists, changes and removes, %s", async (where) => {
    const directory = directories.create();
    if (where === "at a running owner") await hubOwner(directory, running);
    const people = peopleAt(directory);
    const refused = await people("invite", "Sam");
    expect(refused.exit).toBe(2);
    expect(refused.err).toContain("tavi hub on");
    await hub(directory, { action: "on", name: "Ana", listen: LISTEN, passwordStdin: true }, PASSWORD);

    const made = await people("invite", "Sam", "--role", "admin");
    expect(made, made.err).toMatchObject({ exit: 0 });
    expect(made.out).toMatch(/An invite for Sam\..*\n {2}http:\/\/10\.255\.254\.254:8790\/#join=[\w-]{43}\n/u);
    expect((await people("list")).out).toMatch(/^Ana · main admin · 0 devices\nSam · invited, until \d{4}-\d\d-\d\d\n$/u);
    expect((await people("cancel-invite", "sam")).exit).toBe(0);
    expect(await people("cancel-invite", "Sam")).toMatchObject({ exit: 4 });
    const json = JSON.parse((await people("invite", "Sam", "--format", "json")).out) as { url: string; token: string };
    expect(json.url).toBe(`http://10.255.254.254:8790/#join=${json.token}`);

    // Nobody is asked about who cannot be removed: the main admin stays, and somebody a channel knows has no account.
    expect((await people("role", "Ana", "member")).err).toContain("stay an admin");
    expect((await people("remove", "Ana", "--yes")).err).toContain("cannot be removed");
    expect((await people("reset-link", "Ana")).err).toContain("tavi people password");
    expect(await people("reset-link", "Leo")).toMatchObject({ exit: 4 });
    const nobody = await people("cancel-invite", "Leo");
    expect([nobody.exit, nobody.err]).toEqual([4, expect.stringContaining("no open invite for Leo")]);
  });

  it.each(["with no owner running", "at a running owner"])("changes and removes somebody with an account, %s", async (where) => {
    const directory = directories.create();
    const owner = await hubOwner(directory, running);
    await hub(directory, { action: "on", name: "Ana", listen: LISTEN, passwordStdin: true }, PASSWORD);
    await joinAs(directory, "Sam");
    if (where === "with no owner running") await owner.stop();
    const people = peopleAt(directory);
    const role = await people("role", "sam", "admin");
    expect(role, role.err).toMatchObject({ exit: 0, out: expect.stringContaining("Sam is an admin now") });
    expect((await people("list")).out).toContain("Sam · admin · 0 devices");
    expect((await people("role", "Sam", "member")).out).toContain("Sam is a member now");
    expect((await people("reset-link", "Sam")).out).toMatch(/\n {2}http:\/\/10\.255\.254\.254:8790\/#reset=[\w-]{43}\n/u);
    expect(await people("remove", "Sam", "--yes")).toMatchObject({ exit: 0, out: expect.stringContaining("Sam is no longer here") });
    const left = (await people("list")).out;
    expect(left).toMatch(/^Ana · main admin · 0 devices\nSam · removed, everything of theirs is erased on \d{4}-\d\d-\d\d · \S+\n$/u);
    // Until then a copy can be made for them, by name or by the id the list shows.
    const id = left.trim().split(" ").at(-1) ?? "";
    const out = join(directories.create(), "copy");
    expect(await people("export", "sam", "--out", out)).toMatchObject({
      exit: 0,
      out: expect.stringContaining("Sam's chats, memory and files are copied to"),
    });
    expect(await people("export", id, "--out", out)).toMatchObject({ exit: 2, err: expect.stringContaining("--force") });
    const again = await people("export", id, "--out", out, "--force", "--format", "json");
    expect(JSON.parse(again.out)).toMatchObject({ name: "Sam", principalId: id, directory: out, chats: 0 });
    expect(await people("export", "Leo", "--out", out)).toMatchObject({ exit: 4 });
  });

  it("copies nobody's data for a name that several had, until it is told which one", async () => {
    const directory = directories.create();
    await hubOwner(directory, running);
    await hub(directory, { action: "on", name: "Ana", listen: LISTEN, passwordStdin: true }, PASSWORD);
    const people = peopleAt(directory);
    await joinAs(directory, "Sam");
    await people("remove", "Sam", "--yes");
    const left = (await people("list")).out.trim().split(" ").at(-1) ?? "";
    await joinAs(directory, "Sam");
    const out = join(directories.create(), "copy");
    const refused = await people("export", "Sam", "--out", out);
    expect(refused).toMatchObject({ exit: 2, err: expect.stringContaining("More than one person") });
    expect(refused.err).toContain(`${left} (`);
    expect(existsSync(out)).toBe(false);
    const made = await people("export", left, "--out", out, "--format", "json");
    expect(JSON.parse(made.out)).toMatchObject({ principalId: left });
  });

  it("does not ask about somebody who cannot be removed, and says why", async () => {
    const directory = directories.create();
    await hubOwner(directory, running);
    await hub(directory, { action: "on", name: "Ana", listen: LISTEN, passwordStdin: true }, PASSWORD);
    const io = capture();
    expect(await peopleCliCommand({ action: "remove", name: "Ana", format: "text", dataDirectory: directory }, io.io)).toBe(2);
    expect(io.err()).toContain("cannot be removed");
  });

  it("asks before it removes somebody, and takes no for an answer", async () => {
    const directory = directories.create();
    const { terminal } = await hubOwner(directory, running);
    await hub(directory, { action: "on", listen: LISTEN, passwordStdin: true }, PASSWORD);
    const here = async () =>
      ((await terminal.request("people", { action: "list" }, `list-${String(Math.random())}`)).result as PeopleListResult).people.length;
    await joinAs(directory, "Sam");
    expect(await here()).toBe(2);
    const command = (typed: object, io: ReturnType<typeof capture>["io"]) =>
      peopleCliCommand({ action: "remove", name: "sam", format: "text", dataDirectory: directory }, io, typed);
    expect((await typing([["Remove Sam?", "n\n"]], command)).exit).toBe(0);
    expect(await here()).toBe(2);
    const io = capture();
    expect(await command({}, io.io)).toBe(2);
    expect(io.err()).toContain("--yes");
    expect((await typing([["Remove Sam?", "y\n"]], command)).out).toContain("Sam is no longer here");
    expect(await here()).toBe(1);
  });

  it("reads a role where one belongs", () => {
    expect(parseArgs(["people", "role", "Ana Maria", "admin"])).toMatchObject({
      people: { action: "role", name: "Ana Maria", role: "admin" },
    });
    expect(parseArgs(["people", "invite", "Leo"])).toMatchObject({ people: { role: "member" } });
    for (const wrong of [
      ["role", "Ana"],
      ["role", "Ana", "owner"],
      ["invite", "Ana", "--role", "owner"],
      ["remove", "Ana", "--role", "admin"],
      ["list", "Ana"],
      ["list", "--yes"],
      ["invite"],
    ])
      expect(() => parseArgs(["people", ...wrong]), wrong.join(" ")).toThrow();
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
      people: { action: "password", name: "Ana Maria", format: "text" },
    });
    for (const wrong of [[], ["add"], ["password"], ["password", "Ana", "Maria"], ["password", "Ana", "--port", "1"]])
      expect(() => parseArgs(["people", ...wrong]), wrong.join(" ")).toThrow();
  });
});
