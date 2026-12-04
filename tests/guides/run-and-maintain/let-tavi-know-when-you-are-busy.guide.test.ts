import { delay } from "@tavi/test-support";
import { expect } from "vitest";

import { walkGuide } from "../support/walk.js";

interface Probes {
  readonly runtime: { readonly osProbes: readonly { readonly probe: string; readonly state: string; readonly reason?: string }[] };
}

const READS_THIS_COMPUTER =
  "the probes read the walking computer's own tools (ioreg and pmset on a Mac), so the doctor's lines say what that computer answers; that each OS's output is read right, and a missing tool marked unavailable, is the sensors package's tests'";

walkGuide("run-and-maintain/let-tavi-know-when-you-are-busy", {
  configured: false,
  steps: {
    "turn-on-what-your-computer-can-tell": async (walk) => {
      const screen = await walk.terminal({
        title: "tavi config set sensor.os idle,mic,power,focus",
        args: ["config", "set", "sensor.os", "idle,mic,power,focus"],
      });
      expect(screen.join("\n")).toContain("sensor.os");
    },
    "see-which-ones-your-computer-answers": async (walk) => {
      // Each probe is read once when it is turned on; wait for the first readings.
      for (let waited = 0; waited < 20_000; waited += 500) {
        const probes = walk.taviJson<Probes>("doctor").runtime.osProbes;
        if (probes.length === 4 && probes.every((probe) => probe.state !== "waiting")) break;
        await delay(500);
      }
      const screen = await walk.terminal({ title: "tavi doctor --format text", args: ["doctor", "--format", "text"], cols: 130 });
      const text = screen.join("\n");
      for (const probe of ["idle", "mic", "power", "focus"]) expect(text).toMatch(new RegExp(`\\b${probe}\\b`));
      walk.unwalked(READS_THIS_COMPUTER);
    },
    "tell-it-yourself-when-your-computer-cannot": async (walk) => {
      const screen = await walk.terminal({ title: "tavi sensor report os.focus on", args: ["sensor", "report", "os.focus", "on"] });
      expect(screen.join("\n")).toContain("Noted: os.focus on");
    },
    "let-the-heartbeat-wait-for-you": async (walk) => {
      walk.tavi("sensor", "report", "os.focus", "off");
      const screen = await walk.terminal({ title: "tavi config set sensor.os none", args: ["config", "set", "sensor.os", "none"] });
      expect(screen.join("\n")).toContain("sensor.os");
      expect(walk.taviJson<Probes>("doctor").runtime.osProbes).toEqual([]);
    },
  },
});
