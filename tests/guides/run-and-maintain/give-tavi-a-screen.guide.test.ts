import { readFileSync } from "node:fs";
import { join } from "node:path";

import { temporaryDirectories } from "@tavi/test-support";
import { afterAll, expect } from "vitest";

import { LOCAL_STAND_IN, said as saidIn } from "../support/device.js";
import { restartOwner } from "../support/steps.js";
import { showFolderAs, walkGuide } from "../support/walk.js";

/** Where the reader's files are: a temporary folder, shown as theirs. */
const directories = temporaryDirectories();
const voice = directories.create("tavi-docs-screen-");
showFolderAs(voice, "~/voice");
const speech = join(voice, "speech");
afterAll(() => directories.cleanup());

/** A WAV the reader would record, in their folder. */
const said = (name: string, words: string): string => saidIn(voice, name, words);
/** What the simulated device wrote of the last run: what was heard and said, and each frame the screen was sent. */
const transcript = (): string => readFileSync(join(speech, "transcript.txt"), "utf8");

walkGuide("run-and-maintain/give-tavi-a-screen", {
  configured: true,
  model: true,
  steps: {
    "watch-a-turn-on-the-screen": async (walk) => {
      walk.tavi(...LOCAL_STAND_IN);
      await restartOwner(walk.dataDir, ["--profile", "device"]);
      const screen = await walk.terminal({
        title: "tavi device simulate hello.wav --display panel",
        args: ["device", "simulate", said("hello", "Say hello in one short sentence"), "--out", speech, "--display", "panel"],
        cols: 120,
        lines: 8,
      });
      expect(screen.join("\n")).toMatch(/01 heard "Say hello in one short sentence": a turn that completed\n {3}said "/);
      const text = transcript();
      expect(text).toMatch(/\[screen\] scene \d+: idle, neutral/);
      expect(text).toContain("[screen] listening, neutral");
      expect(text).toContain('[screen] person: "Say hello in one short sentence"');
      expect(text).toMatch(/\[screen\] thinking, neutral/);
      expect(text).toMatch(/\[screen\] agent: "/);
      expect(text).toMatch(/\[face\] listening, neutral: eyeOpen \d+/);
    },
    "approve-with-a-tap": async (walk) => {
      walk.tavi("permissions", "add", "--tool", "reminders.*", "--decision", "ask", "--note", "Ask on the screen");
      const screen = await walk.terminal({
        title: "tavi device simulate plants.wav --approve tap",
        args: [
          "device",
          "simulate",
          said("plants", "Remind me to water the plants in ten minutes"),
          "--out",
          speech,
          "--display",
          "panel",
          "--approve",
          "tap",
        ],
        cols: 120,
        lines: 10,
      });
      const text = screen.join("\n");
      expect(text).toMatch(/reminders\.\w+: approved by a touch on the screen/);
      expect(transcript()).toMatch(/\[screen\] approval card "[^"]+" \(tap to confirm\)/);
    },
    "see-a-late-tap-refused": async (walk) => {
      const screen = await walk.terminal({
        title: "tavi device simulate windows.wav --approve stale-tap",
        args: [
          "device",
          "simulate",
          said("windows", "Remind me to close the windows in half an hour"),
          "--out",
          speech,
          "--display",
          "panel",
          "--approve",
          "stale-tap",
        ],
        cols: 120,
        lines: 12,
      });
      const text = screen.join("\n");
      expect(text).toMatch(
        /reminders\.\w+: approved by a touch on the screen\n {5}tapped a card already replaced: refused \(stale\)\n {5}held accept 800 ms: accepted/,
      );
    },
    "wake-it-with-a-touch": async (walk) => {
      const screen = await walk.terminal({
        title: "tavi device simulate touch:wake hello.wav",
        args: ["device", "simulate", "touch:wake", said("hello", "Say hello in one short sentence"), "--out", speech, "--display", "panel"],
        cols: 120,
        lines: 8,
      });
      const text = screen.join("\n");
      expect(text).toContain("01 touched wake: a touch the owner took");
      expect(text).toMatch(/02 heard "Say hello in one short sentence": a turn that completed/);
    },
    "try-a-smaller-screen": async (walk) => {
      const screen = await walk.terminal({
        title: "tavi device simulate hello.wav --display mono",
        args: ["device", "simulate", said("hello", "Say hello in one short sentence"), "--out", speech, "--display", "mono"],
        cols: 120,
        lines: 8,
      });
      expect(screen.join("\n")).toMatch(/01 heard "Say hello in one short sentence": a turn that completed/);
      const text = transcript();
      expect(text).toMatch(/\[screen\] agent: "/);
      expect(text).not.toContain("[face]");
    },
  },
});
