import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { type DisplayFrame, PluginManifestSchema, type PluginVersionRecord } from "@tavi/contracts";
import { PluginHost, ToolRegistry } from "@tavi/runtime";
import { afterEach, describe, expect, it } from "vitest";

import { createDisplayHub, screenPrivacy } from "../../src/features/device/display-hub.js";
import { createPluginScreens } from "../../src/features/device/display-plugins.js";
import { loadExternalPlugins } from "../../src/features/plugins/external.js";
import { validatePlugin } from "../../src/features/plugins/validate.js";
import { directSandbox as direct } from "../support/direct-sandbox.js";
import { foundationPlugin } from "../support/plugin-host.js";

/**
 * The e-ink example (examples/plugins/acme-eink): a screen a plugin draws for. It validates with no problems; as
 * loaded, it is attached to the owner's hub, and a poll of its `/frame.svg` shows the agent's state and the last
 * caption it may show while it lasts — never a private one, which it is never sent — and that it is not connected
 * once it is let go.
 */

const EXAMPLE = join(import.meta.dirname, "..", "..", "..", "..", "examples", "plugins", "acme-eink");

interface FrameModule {
  readonly INITIAL_VIEW: unknown;
  take(view: unknown, frame: DisplayFrame, now: number): unknown;
  letGo(view: unknown): unknown;
  render(view: unknown, now: number, t: (key: string, params?: Record<string, string>) => string): string;
}

const words = JSON.parse(readFileSync(join(EXAMPLE, "locales", "en.json"), "utf8")) as { messages: Record<string, string> };
const t = (key: string, params: Record<string, string> = {}) =>
  (words.messages[key] ?? key).replace(/\{(\w+)\}/g, (_match, name: string) => params[name] ?? "");

const scene = (rev: number, extra: Partial<Extract<DisplayFrame, { type: "scene" }>["scene"]> = {}): DisplayFrame => ({
  type: "scene",
  scene: { epoch: "e1", rev, cue: { lifecycle: "idle", affect: { expression: "neutral" } }, expressive: true, cards: [], ...extra },
});

describe("the e-ink example", () => {
  const hosts: PluginHost[] = [];
  afterEach(async () => {
    for (const host of hosts.splice(0)) await host.stop();
  });

  it("validates with no problems", async () => {
    const report = await validatePlugin(EXAMPLE, { sandbox: direct, platform: "darwin" });
    expect(report).toMatchObject({ pluginId: "acme.eink", version: "0.1.0", problems: [] });
  });

  it("draws the state, the last caption while it lasts, and the marks; and says when it is not connected", async () => {
    const frame = (await import(pathToFileURL(join(EXAMPLE, "index.mjs")).href)) as FrameModule;
    let view = frame.take(frame.INITIAL_VIEW, scene(1, { status: { rev: 1, muted: false, quiet: true, timer: { endsInMs: 120_000 } } }), 0);
    view = frame.take(view, { type: "cue", rev: 2, cue: { lifecycle: "thinking", affect: { expression: "happy" } }, expressive: true }, 0);
    view = frame.take(
      view,
      { type: "caption", caption: { rev: 3, speaker: "agent", text: "Good morning <3", lang: "en", final: true, ttlMs: 60_000 } },
      0,
    );
    // A frame at a rev already seen changes nothing.
    view = frame.take(view, { type: "cue", rev: 2, cue: { lifecycle: "error", affect: { expression: "sad" } }, expressive: true }, 0);
    const shown = frame.render(view, 1_000, t);
    expect(shown).toContain("Thinking");
    expect(shown).toContain("Good morning &#60;3");
    expect(shown).toContain("quiet hours · timer: 2 min");
    expect(frame.render(view, 60_000, t)).not.toContain("Good morning");
    // Taken back by the owner (talked over before it sounded): it goes at once.
    expect(frame.render(frame.take(view, { type: "clear", clear: { rev: 4, what: "caption" } }, 1_000), 1_000, t)).not.toContain(
      "Good morning",
    );
    expect(frame.render(frame.take(view, { type: "clear", clear: { rev: 4, what: "card", cardId: "q1" } }, 1_000), 1_000, t)).toContain(
      "Good morning",
    );
    expect(frame.render(frame.letGo(view), 1_000, t)).toContain("Not connected");
  });

  it("is attached as it runs, answers a poll with what it may show, and is let go when it stops", async () => {
    const manifest = PluginManifestSchema.parse(JSON.parse(readFileSync(join(EXAMPLE, "tavi-plugin.json"), "utf8")));
    const record: PluginVersionRecord = {
      pluginId: "acme.eink",
      version: "0.1.0",
      contentHash: "c".repeat(64),
      manifest,
      reviewState: "approved",
      installedBy: "test",
      installedAt: "2026-12-04T00:00:00.000Z",
    };
    const declared = manifest.display;
    if (declared === undefined) throw new Error("the example declares no screen");
    const hub = createDisplayHub({ privacy: screenPrivacy(() => false) });
    const screens = createPluginScreens();
    screens.bind({ attach: (sink) => hub.attach(sink), input: async () => ({ accepted: true }) });
    const addresses: string[] = [];
    const log = {
      info: (_message: string, fields?: Record<string, unknown>) => {
        const { url } = fields ?? {};
        if (typeof url === "string") addresses.push(url);
      },
      warn: () => undefined,
      error: () => undefined,
    };
    const loaded = await loadExternalPlugins(
      [{ ok: true, record, directory: EXAMPLE, entryPath: join(EXAMPLE, "index.mjs"), config: { port: 0 }, instances: [] }],
      new ToolRegistry(),
      log,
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
        installSink: (installed, sink) =>
          screens.install({
            pluginId: installed.pluginId,
            capabilities: declared.capabilities,
            input: false,
            frame: sink.frame,
            closed: sink.closed,
          }),
      },
    );
    expect(loaded.failures.get("acme.eink")).toBeUndefined();
    const host = new PluginHost([foundationPlugin(log), ...loaded.definitions], { buildId: "acme-eink-test" });
    hosts.push(host);
    await host.start();
    expect(hub.sinks.map((sink) => [sink.id, sink.trust])).toEqual([["plugin:acme.eink", "readonly"]]);
    hub.dispatch({
      kind: "caption",
      atMs: 1,
      speaker: "person",
      text: "my own words",
      lang: "en",
      final: true,
      ttlMs: 30_000,
      private: true,
    });
    hub.dispatch({ kind: "caption", atMs: 2, speaker: "agent", text: "It will rain later", lang: "en", final: true, ttlMs: 30_000 });
    const [address] = addresses;
    if (address === undefined) throw new Error("the frame's address was not logged");
    const response = await fetch(address);
    expect(response.headers.get("content-type")).toContain("image/svg+xml");
    const picture = await response.text();
    expect(picture).toContain("It will rain later");
    expect(picture).not.toContain("my own words");
    expect((await fetch(address.replace("frame.svg", "other"))).status).toBe(404);
    await host.stop();
    hosts.splice(0);
    expect(hub.sinks).toEqual([]);
  });
});
