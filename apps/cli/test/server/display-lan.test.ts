import {
  DISPLAY_LAN_PATH,
  DISPLAY_MAX_SINKS,
  type DisplayCapabilities,
  type DisplayLanServerMessage,
  type DisplayResult,
} from "@tavi/contracts";
import { capture, delay, temporaryDirectories, waitFor } from "@tavi/test-support";
import { createFixtureModel } from "@tavi/test-support/fakes";
import { afterEach, describe, expect, it } from "vitest";
import { mkdirSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { connect } from "node:net";
import { join } from "node:path";

import { WebSocket } from "ws";

import { connectLiveOwner } from "../../src/cli/owner-connection.js";
import { displayCliCommand } from "../../src/features/display/client.js";
import { serve, type ServeHandle } from "../../src/server/serve.js";
import { startUiBridge, type UiBridge } from "../../src/server/ui-bridge.js";
import { fixtureRuntimeOptions } from "../support/serve-fixture.js";

/**
 * A screen on the LAN connects to the web bridge's `/display/socket`. Unpaired, it is sent nothing but its refusal;
 * paired with a code from `tavi display pair`, it is sent the face and the state, and may wake, stop and answer a
 * question, never an approval.
 */

const TABLET: DisplayCapabilities = {
  catalog: ["face", "caption", "card.approval", "card.choice", "card.message", "status"],
  face: "procedural",
  width: 1024,
  height: 768,
  shape: "rect",
  color: "rgb888",
  update: "fast",
  pointer: "coarse",
  buttons: 0,
  text: { scripts: ["latin", "cyrillic"], lines: 4, columns: 40 },
};

const directories = temporaryDirectories({ prefix: "tavi-display-lan-" });
const running: (() => unknown)[] = [];
afterEach(async () => {
  for (const undo of running.splice(0).reverse()) await undo();
  directories.cleanup();
});

async function owner(
  deviceProfile = true,
  display: { readonly helloMs?: number; readonly checkMs?: number } = {},
): Promise<{ readonly directory: string; readonly handle: ServeHandle; readonly bridge: UiBridge }> {
  const directory = directories.create();
  const handle = await serve(
    fixtureRuntimeOptions(directory, { deviceProfile }),
    { dataDirectory: directory, drainDeadlineMs: 2_000 },
    { stdout: () => {}, stderr: () => {}, isTty: false },
    { modelOverride: createFixtureModel({ turns: [{ text: "Hello." }] }) },
  );
  running.push(() => handle.shutdown("test cleanup"));
  const bridge = await startUiBridge({ dataDirectory: directory, display });
  running.push(() => bridge.close());
  return { directory, handle, bridge };
}

/** `tavi display <action>`, as the person runs it. */
async function person(directory: string, payload: unknown): Promise<{ readonly ok: boolean; readonly result?: DisplayResult }> {
  const client = await connectLiveOwner(directory, ["display"]);
  if (client === undefined) throw new Error("no owner");
  try {
    const answer = await client.request("display", payload, `display-${String(Math.random())}`);
    return { ok: answer.ok, ...(answer.ok ? { result: answer.result as DisplayResult } : {}) };
  } finally {
    client.close();
  }
}

interface Screen {
  readonly said: DisplayLanServerMessage[];
  readonly closed: Promise<number>;
  send(message: unknown): void;
}

async function screen(bridge: UiBridge, headers: Record<string, string> = {}): Promise<Screen> {
  const socket = new WebSocket(`ws://127.0.0.1:${String(bridge.port)}${DISPLAY_LAN_PATH}`, { headers });
  running.push(() => socket.close());
  const said: DisplayLanServerMessage[] = [];
  socket.on("message", (data: Buffer) => said.push(JSON.parse(data.toString("utf8")) as DisplayLanServerMessage));
  const closed = new Promise<number>((done) => socket.on("close", (code) => done(code)));
  await new Promise<void>((resolve, reject) => {
    socket.once("open", () => resolve());
    socket.once("error", reject);
  });
  return { said, closed, send: (message) => socket.send(JSON.stringify(message)) };
}

async function pairedScreen(
  directory: string,
  bridge: UiBridge,
  name = "kitchen",
): Promise<{ readonly screen: Screen; readonly token: string }> {
  const pair = await person(directory, { action: "pair", name });
  const code = (pair.result as Extract<DisplayResult, { action: "pair" }>).code;
  const lan = await screen(bridge);
  lan.send({ type: "pair", code });
  await waitFor(() => lan.said.some((message) => message.type === "paired"));
  const paired = lan.said.find((message) => message.type === "paired") as { readonly token: string };
  lan.send({ type: "hello", token: paired.token, capabilities: TABLET });
  await waitFor(() => lan.said.some((message) => message.type === "scene"));
  return { screen: lan, token: paired.token };
}

describe("a screen on the LAN", () => {
  it("is sent nothing unpaired: neither a frame before it speaks, nor anything but its refusal after", async () => {
    const { bridge } = await owner();
    const silent = await screen(bridge);
    await delay(300);
    expect(silent.said).toEqual([]);
    const stranger = await screen(bridge);
    stranger.send({ type: "hello", token: "t".repeat(43), capabilities: TABLET });
    expect(await stranger.closed).toBe(4401);
    expect(stranger.said).toEqual([expect.objectContaining({ type: "refused", reason: "unpaired" })]);
    // Only one that a board at the door carries may come without a token.
    const nobodys = await screen(bridge);
    nobodys.send({ type: "hello", capabilities: TABLET });
    expect(await nobodys.closed).toBe(4401);
    expect(nobodys.said).toEqual([expect.objectContaining({ type: "refused", reason: "unpaired" })]);
    const guesser = await screen(bridge);
    guesser.send({ type: "pair", code: "000000" });
    await waitFor(() => guesser.said.length > 0);
    expect(guesser.said).toEqual([expect.objectContaining({ type: "refused", reason: "bad-code" })]);
  });

  it("refuses a page of another site, and one that sends what is not a screen's", async () => {
    const { bridge } = await owner();
    await expect(screen(bridge, { origin: "http://evil.example" })).rejects.toThrow(/403/);
    const garbled = await screen(bridge);
    garbled.send({ type: "approve", approvalId: "a" });
    expect(await garbled.closed).toBe(1008);
  });

  it("paired, is sent the face and the state alone, may stop the device and may not accept a card", async () => {
    const { directory, bridge } = await owner();
    const { screen: lan } = await pairedScreen(directory, bridge);
    expect(lan.said[0]).toEqual({ type: "paired", name: "kitchen", token: expect.any(String) });
    expect(lan.said[1]).toEqual({ type: "attached", name: "kitchen" });
    const scene = lan.said.find((message) => message.type === "scene");
    expect(scene).toMatchObject({ type: "scene", scene: { cards: [] } });
    expect(scene?.type === "scene" ? scene.scene.caption : "none").toBeUndefined();
    lan.send({ type: "input", input: { inputId: "i1", rev: 0, action: "accept", cardId: "approval-1" } });
    lan.send({ type: "input", input: { inputId: "i2", rev: 0, action: "stop" } });
    await waitFor(() => lan.said.filter((message) => message.type === "answer").length === 2);
    expect(lan.said.filter((message) => message.type === "answer")).toEqual([
      { type: "answer", inputId: "i1", accepted: false, reason: "not-allowed" },
      { type: "answer", inputId: "i2", accepted: true },
    ]);
    // Beaten while attached, so that silence means the owner was lost.
    await waitFor(() => lan.said.some((message) => message.type === "beat"));
    expect((await person(directory, { action: "list" })).result).toEqual({
      action: "list",
      screens: [{ name: "kitchen", pairedAt: expect.any(Number), captions: false, cards: false, attached: true }],
    });
  });

  it("lists a screen whose pairing code waits to be typed, never the code itself (SER8 DEV-18)", async () => {
    const { directory } = await owner();
    const pair = await person(directory, { action: "pair", name: "hall" });
    const code = (pair.result as Extract<DisplayResult, { action: "pair" }>).code;
    const listed = capture();
    expect(await displayCliCommand({ action: "list", dataDirectory: directory }, listed.io)).toBe(0);
    expect(listed.stdout()).toMatch(/^hall: a pairing code is waiting to be typed on the screen \(\d+ min left\)\n$/u);
    expect(listed.stdout()).not.toContain(code);
  });

  it("is let go when it is removed, and its token no longer attaches it", async () => {
    const { directory, bridge } = await owner();
    const { screen: lan, token } = await pairedScreen(directory, bridge);
    expect((await person(directory, { action: "remove", name: "kitchen" })).result).toEqual({ action: "remove", removed: true });
    lan.send({ type: "input", input: { inputId: "i1", rev: 0, action: "wake" } });
    expect(await lan.closed).toBe(4401);
    const again = await screen(bridge);
    again.send({ type: "hello", token, capabilities: TABLET });
    expect(await again.closed).toBe(4401);
  });

  it("is attached again with what it may now show when it is set", async () => {
    const { directory, bridge } = await owner();
    const { screen: lan } = await pairedScreen(directory, bridge);
    const scenes = () => lan.said.filter((message) => message.type === "scene").length;
    expect(scenes()).toBe(1);
    const set = await person(directory, { action: "set", name: "kitchen", captions: true });
    expect(set.result).toMatchObject({ action: "set", screen: { name: "kitchen", captions: true, cards: false, attached: true } });
    await waitFor(() => scenes() === 2);
  });

  it("is not paired, listed or set from a page through the web bridge", async () => {
    const { directory } = await owner();
    const { discoveryDialer } = await import("../../src/server/owner-dialer.js");
    const page = await discoveryDialer(directory)();
    if (page === undefined) throw new Error("no owner");
    running.push(() => page.close());
    for (const payload of [{ action: "pair", name: "kitchen" }, { action: "list" }, { action: "set", name: "kitchen", cards: true }]) {
      const answer = await page.request("display", payload, `page-${payload.action}`);
      expect(answer).toMatchObject({ ok: false, error: { code: "NOT_AUTHORIZED" } });
    }
  });

  it("is refused by an owner that is not a device", async () => {
    const { directory, bridge } = await owner(false);
    const pair = await person(directory, { action: "pair", name: "kitchen" });
    const lan = await screen(bridge);
    lan.send({ type: "pair", code: (pair.result as Extract<DisplayResult, { action: "pair" }>).code });
    await waitFor(() => lan.said.some((message) => message.type === "paired"));
    const paired = lan.said.find((message) => message.type === "paired") as { readonly token: string };
    lan.send({ type: "hello", token: paired.token, capabilities: TABLET });
    expect(await lan.closed).toBe(4401);
    expect(lan.said.at(-1)).toMatchObject({ type: "refused", reason: "unavailable" });
  });

  it("is closed after three wrong codes, and when it says nothing in time", async () => {
    const { bridge } = await owner(true, { helloMs: 300 });
    const guesser = await screen(bridge);
    for (const code of ["000001", "000002", "000003"]) guesser.send({ type: "pair", code });
    expect(await guesser.closed).toBe(4401);
    expect(guesser.said.filter((message) => message.type === "refused")).toHaveLength(3);
    const silent = await screen(bridge);
    expect(await silent.closed).toBe(4401);
    expect(silent.said).toEqual([]);
  });

  it("takes at most eight sockets, never counting a handshake that failed", async () => {
    const { bridge } = await owner();
    // A handshake with no key fails before it opens: it must not take a place.
    for (let failed = 0; failed < 9; failed += 1)
      await new Promise<void>((resolve) => {
        const raw = connect(bridge.port, "127.0.0.1", () => {
          raw.end(
            `GET ${DISPLAY_LAN_PATH} HTTP/1.1\r\nHost: 127.0.0.1:${String(bridge.port)}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n`,
          );
        });
        raw.on("close", () => resolve());
        raw.on("error", () => resolve());
        raw.resume();
      });
    const open: Screen[] = [];
    for (let place = 0; place < DISPLAY_MAX_SINKS * 2; place += 1) open.push(await screen(bridge));
    await expect(screen(bridge)).rejects.toThrow(/503/);
  });

  it("is let go when the same screen attaches again elsewhere, and keeps a place for the screen at the device", async () => {
    const { directory, bridge } = await owner(true, { checkMs: 100 });
    const { screen: first, token } = await pairedScreen(directory, bridge, "kitchen");
    const second = await screen(bridge);
    second.send({ type: "hello", token, capabilities: TABLET });
    await waitFor(() => second.said.some((message) => message.type === "scene"));
    expect(await first.closed).toBe(4401);
    expect(first.said.at(-1)).toMatchObject({ type: "refused", reason: "unpaired" });
    await pairedScreen(directory, bridge, "hall");
    await pairedScreen(directory, bridge, "study");
    const pair = await person(directory, { action: "pair", name: "porch" });
    const fourth = await screen(bridge);
    fourth.send({ type: "pair", code: (pair.result as Extract<DisplayResult, { action: "pair" }>).code });
    await waitFor(() => fourth.said.some((message) => message.type === "paired"));
    const paired = fourth.said.find((message) => message.type === "paired") as { readonly token: string };
    fourth.send({ type: "hello", token: paired.token, capabilities: TABLET });
    expect(await fourth.closed).toBe(4401);
    expect(fourth.said.at(-1)).toMatchObject({ type: "refused", reason: "full" });
  });

  it("shares the places away from the device with a plugin's screen, which may not accept a card either", async () => {
    const { directory, bridge, handle } = await owner();
    const frames: string[] = [];
    const plugin = handle.runtime.pluginScreens.install({
      pluginId: "acme.frame",
      capabilities: { ...TABLET, catalog: ["face", "status"] },
      input: true,
      frame: (frame) => frames.push(frame.type),
      closed: () => undefined,
    });
    running.push(() => plugin.withdraw());
    expect(frames[0]).toBe("scene");
    expect(await plugin.input?.({ inputId: "p1", rev: 0, action: "accept", cardId: "approval-1" })).toEqual({
      accepted: false,
      reason: "not-allowed",
    });
    expect(await plugin.input?.({ inputId: "p2", rev: 0, action: "stop" })).toEqual({ accepted: true });
    await pairedScreen(directory, bridge, "kitchen");
    await pairedScreen(directory, bridge, "hall");
    const pair = await person(directory, { action: "pair", name: "study" });
    const third = await screen(bridge);
    third.send({ type: "pair", code: (pair.result as Extract<DisplayResult, { action: "pair" }>).code });
    await waitFor(() => third.said.some((message) => message.type === "paired"));
    const paired = third.said.find((message) => message.type === "paired") as { readonly token: string };
    third.send({ type: "hello", token: paired.token, capabilities: TABLET });
    expect(await third.closed).toBe(4401);
    expect(third.said.at(-1)).toMatchObject({ type: "refused", reason: "full" });
  });

  it("serves the face page a tablet opens at /display/, apart from the canvas", async () => {
    const built = directories.create();
    mkdirSync(join(built, "display"), { recursive: true });
    writeFileSync(join(built, "index.html"), "<!doctype html><title>canvas</title>");
    writeFileSync(join(built, "display", "index.html"), "<!doctype html><title>face</title>");
    const bridge = await startUiBridge({ dataDirectory: directories.create(), staticDirectory: built });
    running.push(() => bridge.close());
    for (const path of ["/display/", "/display"]) {
      // A browser's own navigation: `fetch` would not send these headers.
      const answer = await new Promise<{ status: number; body: string; csp: string }>((resolve, reject) => {
        const asked = request(
          {
            host: "127.0.0.1",
            port: bridge.port,
            path,
            headers: { "sec-fetch-mode": "navigate", "sec-fetch-dest": "document", "sec-fetch-site": "none" },
          },
          (response) => {
            let body = "";
            response.setEncoding("utf8");
            response.on("data", (chunk: string) => (body += chunk));
            response.on("end", () =>
              resolve({ status: response.statusCode ?? 0, body, csp: String(response.headers["content-security-policy"] ?? "") }),
            );
          },
        );
        asked.on("error", reject);
        asked.end();
      });
      expect(answer.status, path).toBe(200);
      expect(answer.body, path).toContain("<title>face</title>");
      expect(answer.csp, path).toContain("script-src 'self'");
    }
    // An older tablet's browser, or a board, fetching it with no Fetch Metadata gets the page too (SER8 DEV-8).
    for (const path of ["/display/", "/display"]) {
      const plain = await fetch(`http://127.0.0.1:${String(bridge.port)}${path}`);
      expect(plain.status, path).toBe(200);
      expect(await plain.text(), path).toContain("<title>face</title>");
    }
  });
});
