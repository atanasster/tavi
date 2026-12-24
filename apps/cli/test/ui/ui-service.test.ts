import { cpSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { join } from "node:path";

import { DEFAULT_HUB_PORT, IPC_PROTOCOL_VERSION, UI_AUTH_STATE_PATH } from "@tavi/contracts";
import { capture, temporaryDirectories, waitFor } from "@tavi/test-support";
import { afterEach, describe, expect, it } from "vitest";

import { EXIT, main } from "../../src/main.js";
import { parseUi } from "../../src/features/ui/parse.js";
import { runUi, uiStartsAgain, type UiCommandHooks, type UiCommandOptions } from "../../src/features/ui/client.js";
import type { UiBridge } from "../../src/server/ui-bridge.js";
import { hubOwner, PASSWORD } from "../support/hub-owner.js";

/** `tavi ui --service`: the web UI as a service manager runs it, with nobody at a terminal. */

const directories = temporaryDirectories({ prefix: "tavi-ui-service-" });
const running: (() => unknown)[] = [];
afterEach(async () => {
  for (const stop of running.splice(0).reverse()) await stop();
  directories.cleanup();
});

/** A listener on a port of its own: `close` gives the port up. */
async function heldPort(): Promise<{ port: number; close: () => Promise<void> }> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const close = (): Promise<void> => new Promise((resolve) => server.close(() => resolve()));
  return { port: (server.address() as AddressInfo).port, close };
}

function service(dataDirectory: string, options: Partial<UiCommandOptions> = {}, hooks: UiCommandHooks = {}) {
  const io = capture();
  let stop: () => void = () => undefined;
  const stopped = new Promise<void>((resolve) => (stop = resolve));
  const seen: { bridge?: UiBridge } = {};
  const done = runUi(
    { dataDirectory, printUrl: false, service: true, ...options },
    { stdout: io.io.stdout, stderr: io.io.stderr },
    { ok: EXIT.ok, unavailable: EXIT.unavailable },
    {
      stopped,
      ownerCheckMs: 20,
      env: {},
      onListening: (bridge) => (seen.bridge = bridge),
      openBrowser: () => Promise.reject(new Error("no browser")),
      ...hooks,
    },
  );
  const end = async (): Promise<number> => {
    stop();
    return await done;
  };
  running.push(end);
  return { io, seen, done, end };
}

describe("tavi ui --service", () => {
  it("waits for the owner, then answers with the sign-in page's state, and never shows a link", async () => {
    const directory = directories.create();
    const held = await heldPort();
    await held.close();
    const ui = service(directory, { port: held.port });
    await waitFor(() => ui.io.err().includes("waiting for `tavi serve`"));
    expect(ui.seen.bridge).toBeUndefined();
    const owner = await hubOwner(directory, running);
    await owner.setPassword(PASSWORD);
    await waitFor(() => ui.seen.bridge !== undefined);
    const origin = `http://127.0.0.1:${String(held.port)}`;
    const state = await fetch(`${origin}${UI_AUTH_STATE_PATH}`, {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: "{}",
    });
    expect(state.status).toBe(200);
    expect(await state.json()).toMatchObject({ mode: "hub" });
    expect(ui.io.out()).toBe("");
    expect(ui.io.err()).not.toContain("#");
    // Said once, however long it waited.
    expect(ui.io.err().split("waiting for `tavi serve`")).toHaveLength(2);
    expect(await ui.end()).toBe(EXIT.ok);
  });

  it("stops while it waits for an owner", async () => {
    const ui = service(directories.create());
    await waitFor(() => ui.io.err().includes("waiting"));
    expect(await ui.end()).toBe(EXIT.ok);
  });

  it("ends rather than take another port than its own", async () => {
    const directory = directories.create();
    await hubOwner(directory, running);
    const held = await heldPort();
    running.push(held.close);
    const ui = service(directory, { port: held.port });
    expect(await ui.done).toBe(EXIT.unavailable);
    expect(ui.seen.bridge).toBeUndefined();
  });

  it("ends when the owner comes back as another version, for the installed one to be started", async () => {
    const directory = directories.create();
    const owner = await hubOwner(directory, running);
    const held = await heldPort();
    await held.close();
    const ui = service(directory, { port: held.port });
    await waitFor(() => ui.seen.bridge !== undefined);
    const discovery = join(directory, "runtime", "ipc.json");
    const published = JSON.parse(readFileSync(discovery, "utf8")) as Record<string, unknown>;
    owner.terminal.close();
    await owner.stop();
    const next = { ...published, protocolVersion: IPC_PROTOCOL_VERSION + 1, sessionId: "upgraded" };
    writeFileSync(join(directory, "runtime", "ipc.token"), "token", { mode: 0o600 });
    writeFileSync(discovery, JSON.stringify(next), { mode: 0o600 });
    expect(await ui.done).toBe(EXIT.unavailable);
    expect(ui.io.err()).toContain("another version");
    // Started again before Tavi is upgraded here too, it waits, and says for what.
    const again = service(directory, { port: held.port });
    await waitFor(() => again.io.err().includes("another version of Tavi; waiting"));
  }, 20_000);

  it("takes the hub's port", async () => {
    const directory = directories.create();
    const owner = await hubOwner(directory, running);
    const held = await heldPort();
    await held.close();
    expect(held.port).not.toBe(DEFAULT_HUB_PORT);
    const on = await owner.terminal.request(
      "hub",
      { action: "on", password: PASSWORD, port: held.port, listen: ["10.255.255.254"] },
      "on-1",
    );
    expect(on.ok).toBe(true);
    const ui = service(directory);
    await waitFor(() => ui.seen.bridge !== undefined);
    expect(ui.seen.bridge?.port).toBe(held.port);
  });

  it("waits for an owner that answers, not for the record a power cut left, and takes the hub's port then", async () => {
    const directory = directories.create();
    const owner = await hubOwner(directory, running);
    const held = await heldPort();
    await held.close();
    const hub = { action: "on", password: PASSWORD, port: held.port, listen: ["10.255.255.254"] };
    expect((await owner.terminal.request("hub", hub, "on-1")).ok).toBe(true);
    const left = directories.create();
    for (const name of ["ipc.json", "ipc.token"]) cpSync(join(directory, "runtime", name), join(left, name));
    owner.terminal.close();
    await owner.stop();
    for (const name of ["ipc.json", "ipc.token"]) cpSync(join(left, name), join(directory, "runtime", name));
    const ui = service(directory);
    await waitFor(() => ui.io.err().includes("waiting for `tavi serve`"));
    expect(ui.seen.bridge).toBeUndefined();
    await hubOwner(directory, running);
    await waitFor(() => ui.seen.bridge !== undefined);
    expect(ui.seen.bridge?.port).toBe(held.port);
  }, 20_000);

  it("is what the unit's command line asks for, and a Windows task starts it again but for a wrong command line", () => {
    expect(parseUi(["--service", "--windowless", "--port", "9000", "--data-dir", "D"])).toMatchObject({
      command: "ui",
      ui: { service: true, windowless: true, port: 9000, printUrl: false },
    });
    expect([EXIT.unavailable, EXIT.internal, EXIT.usage].map(uiStartsAgain)).toEqual([true, true, false]);
  });

  it("refuses a link, an end of its own, and a window it does not have", async () => {
    for (const args of [["--service", "--print-url"], ["--service", "--idle-exit", "5"], ["--windowless"]]) {
      const io = capture();
      expect(await main(["ui", ...args], { io: io.io }), args.join(" ")).toBe(EXIT.usage);
    }
    if (process.platform === "win32") return;
    const io = capture();
    expect(await main(["ui", "--service", "--windowless"], { io: io.io })).toBe(EXIT.usage);
    expect(io.err()).toContain("Windows");
  });
});
