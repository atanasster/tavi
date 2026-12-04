import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { temporaryDirectories } from "@tavi/test-support";
import { afterAll, expect } from "vitest";

import { startModelServer } from "../support/maintain.js";
import { said as saidIn } from "../support/device.js";
import { showFolderAs, walkGuide } from "../support/walk.js";

const PORT = 8088;
const MODEL_ID = "gemma3-4b";
const BASE_URL = `http://127.0.0.1:${PORT}/v1`;
const STAND_IN =
  "the vision model is the walks' made-up model server on 127.0.0.1, named as Gemma 3 4B: it calls the first tool it is offered (camera.look, the first by name of the tools a spoken turn is offered while the camera is watched) once and says \"ok\", so the walk shows Tavi's side of a look, the picture taken, not a real model's description; that only a local connection is shown the picture is the model adapter's tests'";

/** Where the reader's files are: a temporary folder, shown as theirs. */
const directories = temporaryDirectories();
const voice = directories.create("tavi-docs-camera-");
showFolderAs(voice, "~/voice");
afterAll(() => directories.cleanup());

/** A WAV the reader would record, in their folder. */
const said = (name: string, words: string): string => saidIn(voice, name, words);

/** A small JPEG standing in for what the camera sees. */
function picture(): string {
  const file = join(voice, "table.jpg");
  writeFileSync(file, Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64), Buffer.from([0xff, 0xd9])]));
  return file;
}

const speech = join(voice, "speech");

walkGuide("run-and-maintain/give-tavi-a-camera", {
  // No cloud model at all: the camera's pictures go only to a model on this machine.
  configured: false,
  serve: ["--profile", "device"],
  steps: {
    "use-a-model-that-sees": async (walk) => {
      // A 4 GB board's tier, named, so the walk reads the same on any machine: it prints, and fetches nothing.
      const named = walk.tavi("setup", "vision", "--tier", "4gb");
      expect(named).toContain("Vision model: Qwen3.5 2B (Apache-2.0)");
      expect(named).toMatch(/\| (?:sha256sum|shasum -a 256) -c -/);
      expect(named).toContain("Provisional");
      const server = await startModelServer({ port: PORT, models: [MODEL_ID] });
      expect(server.baseUrl, `port ${PORT} is taken: the pictures would show another address`).toBe(BASE_URL);
      const add = ["models", "add", "local", "--base-url", BASE_URL, "--model", MODEL_ID, "--local-only"];
      const screen = await walk.terminal({ title: `tavi ${add.join(" ")}`, args: add });
      expect(screen.join("\n")).toContain('"localOnly": true');
      walk.tavi("models", "set-default", "--connection", "local", "--model", MODEL_ID);
      walk.unwalked(STAND_IN);
    },
    "ask-what-it-sees": async (walk) => {
      const screen = await walk.terminal({
        title: "tavi device simulate what.wav --camera table.jpg",
        args: ["device", "simulate", said("what", "What do you see"), "--out", speech, "--camera", picture()],
        cols: 120,
        lines: 7,
      });
      const text = screen.join("\n");
      expect(text).toMatch(/01 heard "What do you see": a turn that completed/);
      expect(text).toContain("the camera took 1 picture");
    },
    "greet-whoever-comes-in": async (walk) => {
      walk.tavi("config", "set", "sensor.onArrive", "Greet whoever came in, in one short sentence.");
      const screen = await walk.terminal({
        title: "tavi device simulate sensor:person.appeared sensor:person.appeared",
        args: ["device", "simulate", "sensor:person.appeared", "sensor:person.appeared", "--out", speech],
        cols: 120,
        lines: 7,
      });
      const text = screen.join("\n");
      expect(text).toMatch(/01 sensed person\.appeared: a turn that completed/);
      expect(text).toContain("02 sensed person.appeared: started nothing (debounced)");
    },
    "turn-the-camera-off": async (walk) => {
      const screen = await walk.terminal({
        title: "tavi device simulate sensor:mute.on sensor:person.appeared sensor:mute.off",
        args: ["device", "simulate", "sensor:mute.on", "sensor:person.appeared", "sensor:mute.off", "--out", speech],
        cols: 120,
        lines: 6,
      });
      const text = screen.join("\n");
      expect(text).toContain("01 sensed mute.on: noted, muted");
      expect(text).toContain("02 sensed person.appeared: started nothing (muted)");
      expect(text).toContain("03 sensed mute.off: noted, listening");
      walk.unwalked("a look while muted: the walks' model server looks only once, in step 2; the refusal is the device endpoint's tests'");
    },
  },
});
