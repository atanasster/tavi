import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { temporaryDirectories } from "@tavi/test-support";
import { afterAll, expect } from "vitest";

import { wavOf } from "../../../apps/cli/src/features/device/audio.js";
import { restartOwner } from "../support/steps.js";
import { showFolderAs, walkGuide } from "../support/walk.js";

/** Where the reader's WAV files are: a temporary folder, shown as theirs. */
const directories = temporaryDirectories();
const voice = directories.create("tavi-docs-voice-");
showFolderAs(voice, "~/voice");
afterAll(() => directories.cleanup());

/** A WAV of a second's silence with its words beside it: the simulated device hears the words. */
function said(name: string, words: string): string {
  const wav = join(voice, `${name}.wav`);
  writeFileSync(wav, wavOf(new Int16Array(16_000)));
  writeFileSync(join(voice, `${name}.txt`), `${words}\n`);
  return wav;
}

walkGuide("run-and-maintain/talk-on-a-small-device", {
  configured: true,
  model: true,
  steps: {
    "start-tavi-as-a-device": async (walk) => {
      await restartOwner(walk.dataDir, ["--profile", "device"]);
      const screen = await walk.terminal({ title: "tavi device status", args: ["device", "status"], cols: 120, lines: 6 });
      const text = screen.join("\n");
      expect(text).toContain("owner: answers on the device endpoint");
      expect(text).toContain("listens 6000 ms after speaking");
      expect(walk.taviJson<{ endpoint: { settings: { language: string } } }>("device", "status").endpoint.settings.language).toBe("en");
    },
    "talk-to-it-without-a-microphone": async (walk) => {
      const files = [said("time", "What time is it"), said("hello", "Say hello in one short sentence")];
      const speech = join(voice, "speech");
      const screen = await walk.terminal({
        title: "tavi device simulate",
        args: ["device", "simulate", ...files, "--out", speech],
        cols: 120,
        lines: 12,
      });
      const text = screen.join("\n");
      expect(text).toContain('it said "Starting up."');
      expect(text).toMatch(/01 heard "What time is it": answered at once \(time\)/);
      expect(text).toMatch(/02 heard "Say hello in one short sentence": a turn that completed\n {3}said "/);
      const transcript = readFileSync(join(speech, "transcript.txt"), "utf8");
      expect(transcript).toContain("> What time is it\n< It's ");
      expect(readdirSync(speech).sort()).toEqual(["00-start.wav", "01-reply.wav", "02-reply.wav", "transcript.txt"]);
      walk.unwalked("say -o time.wav: the walk writes its WAV files itself, as the simulator hears only their words");
    },
    "talk-over-a-reply": async (walk) => {
      const files = [said("story", "Tell me a short story about a lighthouse, in five sentences"), said("wait", "Wait, stop")];
      const screen = await walk.terminal({
        title: "tavi device simulate --interrupt-after 1",
        args: ["device", "simulate", ...files, "--out", join(voice, "speech"), "--interrupt-after", "1"],
        cols: 140,
        lines: 9,
      });
      expect(screen.join("\n")).toMatch(/a turn that stopped\n {3}said "[\s\S]*?"\n {3}"Wait, stop" over the reply: stopped it/);
    },
    "get-the-board-ready": async (walk) => {
      const screen = await walk.terminal({
        title: "tavi service unit --device",
        args: ["service", "unit", "--kind", "systemd", "--device"],
        cols: 120,
        lines: 44,
      });
      const unit = screen.join("\n");
      for (const line of [
        "User=tavi-device",
        "PrivateNetwork=yes",
        "RestrictAddressFamilies=AF_UNIX",
        "DevicePolicy=closed",
        "DeviceAllow=char-video4linux rw",
      ])
        expect(unit).toContain(line);
      walk.unwalked("installing the units, tavi device setup and the audio checks: they need the board, its sound card and root");
    },
  },
});
