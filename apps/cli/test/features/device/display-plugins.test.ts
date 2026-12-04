import { writeFileSync } from "node:fs";
import { join } from "node:path";

import {
  type DisplayCapabilities,
  type DisplayFrame,
  type DisplayInput,
  PluginManifestSchema,
  type PluginVersionRecord,
  workerRefusal,
} from "@tavi/contracts";
import { PluginHost, ToolRegistry } from "@tavi/runtime";
import { temporaryDirectories, waitFor } from "@tavi/test-support";
import { afterEach, describe, expect, it } from "vitest";

import { createDisplayHub, screenPrivacy } from "../../../src/features/device/display-hub.js";
import { createPluginScreens, type PluginScreen, type PluginScreenHost } from "../../../src/features/device/display-plugins.js";
import { loadExternalPlugins } from "../../../src/features/plugins/external.js";
import { foundationPlugin, silentLog } from "../../support/plugin-host.js";

/**
 * A plugin's screen (`provides: ["display"]`): reviewed in its manifest, never an approval; attached to the owner's
 * hub as `plugin:<id>` while its plugin runs, sent the fitted scene and nothing private; `readonly` unless the
 * manifest asks for input, when what a person does on it passes the one gate as a paired screen's.
 */

const EINK: DisplayCapabilities = {
  catalog: ["face", "caption", "status"],
  face: "glyph",
  width: 800,
  height: 480,
  shape: "rect",
  color: "mono",
  update: "none",
  pointer: "none",
  buttons: 0,
  text: { scripts: ["latin", "cyrillic"], lines: 4, columns: 40 },
};

const screen = (overrides: Partial<PluginScreen> = {}) => {
  const frames: DisplayFrame[] = [];
  let closed = 0;
  const made: PluginScreen = {
    pluginId: "acme.frame",
    capabilities: EINK,
    input: false,
    frame: (frame) => frames.push(frame),
    closed: () => {
      closed += 1;
    },
    ...overrides,
  };
  return { screen: made, frames, closedCount: () => closed };
};

const hostOf = (inputs: { id: string; trust: string; input: DisplayInput }[] = []) => {
  const hub = createDisplayHub({ privacy: screenPrivacy(() => false) });
  const host: PluginScreenHost = {
    attach: (sink) => hub.attach(sink),
    input: async (where, input) => {
      inputs.push({ ...where, input });
      return { accepted: true };
    },
  };
  return { hub, host, inputs };
};

const wake: DisplayInput = { inputId: "w1", rev: 0, action: "wake" };

describe("plugins' screens on the owner's hub", () => {
  it("waits for the hub, then is attached readonly and given the scene; withdrawn, it is let go", () => {
    const screens = createPluginScreens();
    const made = screen();
    const installed = screens.install(made.screen);
    expect(installed.id).toBe("plugin:acme.frame");
    expect(installed.input).toBeUndefined();
    expect(made.frames).toEqual([]);
    const { hub, host } = hostOf();
    screens.bind(host);
    expect(hub.sinks.map((sink) => [sink.id, sink.trust])).toEqual([["plugin:acme.frame", "readonly"]]);
    expect(made.frames[0]?.type).toBe("scene");
    hub.dispatch({ kind: "caption", atMs: 1, speaker: "agent", text: "Good morning", lang: "en", final: true, ttlMs: 5_000 });
    expect(made.frames.at(-1)).toMatchObject({ type: "caption", caption: { text: "Good morning" } });
    installed.withdraw();
    expect(hub.sinks).toEqual([]);
    expect(made.closedCount()).toBe(1);
  });

  it("is never sent what is private, nor shown an approval, whatever it declared", () => {
    const screens = createPluginScreens();
    const made = screen({ capabilities: { ...EINK, catalog: ["face", "caption", "card.approval", "status"] } });
    const { hub, host } = hostOf();
    screens.bind(host);
    screens.install(made.screen);
    expect(hub.sinks[0]?.capabilities.catalog).not.toContain("card.approval");
    hub.dispatch({ kind: "caption", atMs: 1, speaker: "person", text: "my words", lang: "en", final: true, ttlMs: 5_000, private: true });
    expect(JSON.stringify(made.frames)).not.toContain("my words");
  });

  it("passes a person's input on as a paired screen's only once it is attached, when the manifest asks for it", async () => {
    const screens = createPluginScreens();
    const made = screen({ input: true });
    const installed = screens.install(made.screen);
    expect(await installed.input?.(wake)).toEqual({ accepted: false, reason: "stale" });
    const { hub, host, inputs } = hostOf();
    screens.bind(host);
    expect(hub.sinks[0]?.trust).toBe("paired");
    expect(await installed.input?.(wake)).toEqual({ accepted: true });
    expect(inputs).toEqual([{ id: "plugin:acme.frame", trust: "paired", input: wake }]);
    installed.withdraw();
    expect(await installed.input?.(wake)).toEqual({ accepted: false, reason: "stale" });
  });

  it("says why a screen could not be attached, and lets every screen go when unbound", () => {
    const screens = createPluginScreens();
    const refused: string[] = [];
    const { hub } = hostOf();
    const unbind = screens.bind({
      attach: (sink) => (sink.id === "plugin:b" ? { ok: false, reason: "full" } : hub.attach(sink)),
      input: async () => ({ accepted: true }),
      onRefused: (pluginId, reason) => refused.push(`${pluginId}:${reason}`),
    });
    const a = screen({ pluginId: "a" });
    screens.install(a.screen);
    screens.install(screen({ pluginId: "b" }).screen);
    expect(refused).toEqual(["b:full"]);
    unbind();
    expect(hub.sinks).toEqual([]);
    expect(a.closedCount()).toBe(1);
  });
});

describe("a screen in a plugin's manifest", () => {
  const manifest = (fields: Record<string, unknown>) =>
    PluginManifestSchema.safeParse({
      schemaVersion: 2,
      abi: "tavi.providers/1",
      provenance: { format: "bundled-esm", packages: [] },
      id: "acme.frame",
      version: "1.0.0",
      name: "Acme frame",
      entry: "index.mjs",
      ...fields,
    });

  it("needs both provides and its declaration, never shows an approval, and runs in the owner's process", () => {
    expect(manifest({ provides: ["display"] }).success).toBe(false);
    expect(manifest({ display: { capabilities: EINK } }).success).toBe(false);
    expect(manifest({ provides: ["display"], display: { capabilities: { ...EINK, catalog: ["face", "card.approval"] } } }).success).toBe(
      false,
    );
    const parsed = manifest({ provides: ["display"], display: { capabilities: EINK, input: true } });
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(workerRefusal(parsed.data)).toContain("a screen");
  });
});

describe("provideDisplay", () => {
  const directories = temporaryDirectories();
  const hosts: PluginHost[] = [];
  afterEach(async () => {
    for (const host of hosts.splice(0)) await host.stop();
    directories.cleanup();
    delete (globalThis as { __taviScreen?: unknown }).__taviScreen;
  });

  async function load(code: string, declarations: Record<string, unknown>) {
    const directory = directories.create("tavi-display-plugin-");
    const entryPath = join(directory, "index.mjs");
    writeFileSync(entryPath, code);
    const record: PluginVersionRecord = {
      pluginId: "acme.frame",
      version: "1.0.0",
      contentHash: "c".repeat(64),
      manifest: PluginManifestSchema.parse({
        schemaVersion: 2,
        abi: "tavi.providers/1",
        provenance: { format: "bundled-esm", packages: [] },
        id: "acme.frame",
        version: "1.0.0",
        name: "Acme frame",
        entry: "index.mjs",
        isolation: "in-process",
        ...declarations,
      }),
      reviewState: "approved",
      installedBy: "test",
      installedAt: "2026-12-04T00:00:00.000Z",
    };
    const screens = createPluginScreens();
    const { hub, host: screenHost, inputs } = hostOf();
    screens.bind(screenHost);
    const loaded = await loadExternalPlugins(
      [{ ok: true, record, directory, entryPath, config: {}, instances: [] }],
      new ToolRegistry(),
      silentLog,
      async () => null,
      { bind: () => async () => {} },
      // activate, shutdown, channels, hooks, ui, heartbeat, memory, isolation, household, findings, ideas, onboarding, templates, language
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      {
        installSink: (installed, sink) => {
          const declared = installed.manifest.display;
          if (declared === undefined) throw new Error("no screen declared");
          return screens.install({
            pluginId: installed.pluginId,
            capabilities: declared.capabilities,
            input: declared.input === true,
            frame: sink.frame,
            closed: sink.closed,
          });
        },
      },
    );
    const host = new PluginHost([foundationPlugin(), ...loaded.definitions], { buildId: "display-plugin-test" });
    hosts.push(host);
    await host.start();
    return { host, hub, inputs, failure: loaded.failures.get("acme.frame") };
  }

  const keep = `const frames = []; globalThis.__taviScreen = { frames, closed: 0 };`;

  it("attaches a declared screen once the plugin runs, sends it its own copy of each frame, and lets it go when it stops", async () => {
    const { host, hub, failure } = await load(
      `${keep}
      export function register({ provideDisplay }) {
        const sink = { frame(frame) { frames.push(frame); frame.type = "mangled"; }, closed() { globalThis.__taviScreen.closed += 1; } };
        const screen = provideDisplay(sink);
        globalThis.__taviScreen.handle = { id: screen.id, input: typeof screen.input };
        sink.frame = () => { throw new Error("swapped"); };
      }`,
      { provides: ["display"], display: { capabilities: EINK } },
    );
    expect(failure).toBeUndefined();
    const kept = (globalThis as { __taviScreen?: { frames: DisplayFrame[]; closed: number; handle: unknown } }).__taviScreen;
    expect(kept?.handle).toEqual({ id: "plugin:acme.frame", input: "undefined" });
    expect(hub.sinks.map((sink) => [sink.id, sink.trust])).toEqual([["plugin:acme.frame", "readonly"]]);
    hub.dispatch({ kind: "status", atMs: 1, muted: true, quiet: false });
    expect(kept?.frames.map((frame) => frame.type)).toEqual(["mangled", "mangled"]);
    expect(hub.state.rev).toBeGreaterThan(0);
    await host.stop();
    hosts.splice(0);
    expect(hub.sinks).toEqual([]);
    expect(kept?.closed).toBe(1);
  });

  it("lets a screen go when a frame's promise fails, without failing the owner", async () => {
    const { hub, failure } = await load(
      `export function register({ provideDisplay }) {
        provideDisplay({ async frame(frame) { if (frame.type !== "scene") throw new Error("the panel is gone"); } });
      }`,
      { provides: ["display"], display: { capabilities: EINK } },
    );
    expect(failure).toBeUndefined();
    expect(hub.sinks).toHaveLength(1);
    hub.dispatch({ kind: "status", atMs: 1, muted: true, quiet: false });
    await waitFor(() => hub.sinks.length === 0);
  });

  it("gives a screen whose manifest asks for input a way to send it, checked as a screen's input", async () => {
    const { inputs, failure } = await load(
      `${keep}
      export function register({ provideDisplay }) {
        globalThis.__taviScreen.screen = provideDisplay({ frame(frame) { frames.push(frame); } });
      }`,
      { provides: ["display"], display: { capabilities: EINK, input: true } },
    );
    expect(failure).toBeUndefined();
    const handle = (globalThis as { __taviScreen?: { screen: { input: (input: unknown) => Promise<unknown> } } }).__taviScreen?.screen;
    expect(await handle?.input(wake)).toEqual({ accepted: true });
    expect(inputs).toEqual([{ id: "plugin:acme.frame", trust: "paired", input: wake }]);
    await expect(handle?.input({ action: "accept" })).rejects.toMatchObject({ code: "INVALID_INPUT" });
  });

  it.each([
    [
      "a screen the manifest does not declare",
      "provideDisplay?.({ frame() {} }); if (!provideDisplay) throw new Error('provideDisplay is not offered');",
      {},
      "provideDisplay is not offered",
    ],
    [
      "a screen with no frame",
      "provideDisplay({});",
      { provides: ["display"], display: { capabilities: EINK } },
      "provideDisplay needs a frame function",
    ],
    [
      "a second screen",
      "provideDisplay({ frame() {} }); try { provideDisplay({ frame() {} }); } catch {}",
      { provides: ["display"], display: { capabilities: EINK } },
      "provideDisplay was already called",
    ],
  ])("refuses %s, failing the load", async (_name, body, declarations, message) => {
    const { failure } = await load(`export function register({ provideDisplay }) { ${body} }`, declarations);
    expect(failure).toContain(message);
  });
});
