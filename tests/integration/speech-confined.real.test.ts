import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { temporaryDirectories, waitFor } from "@tavi/test-support";
import { canApplySeatbeltProfile } from "@tavi/test-support/sandbox";
import { afterAll, describe, expect, it } from "vitest";

import { openDoorSpeech } from "../../apps/cli/src/features/door/speech.js";

/**
 * The door's speech child under the real sandbox: it reads its models, and neither the person's credentials nor the
 * network, and writes nothing. On macOS always (Seatbelt); on Linux when the sandbox matrix names a confining case.
 */

const MODE = process.env["TAVI_SANDBOX_MATRIX"] ?? (process.platform === "darwin" && canApplySeatbeltProfile() ? "srt" : undefined);

describe.skipIf(MODE !== "srt")(`the speech child confined (${MODE ?? "skipped"}, ${process.platform})`, () => {
  const temp = temporaryDirectories({ prefix: "tavi-speech-confined-" });
  afterAll(() => temp.cleanup());

  it("reads its models, and no key, reaches no network and writes nothing", async () => {
    const data = temp.create();
    for (const folder of ["speech", "credentials"]) mkdirSync(join(data, folder));
    writeFileSync(join(data, "credentials", "key"), "SECRET");
    const files = { encoder: "encoder", decoder: "decoder", joiner: "joiner", tokens: "tokens" };
    for (const name of [...Object.values(files), "vad"]) writeFileSync(join(data, "speech", name), "a model");
    writeFileSync(join(data, "speech", "speech.json"), JSON.stringify({ recogniser: files, detector: "vad", voices: {} }));
    process.env["TAVI_TEST_KEY"] = "SECRET";
    const log: string[] = [];
    const speech = await openDoorSpeech({
      dataDirectory: data,
      log: (line) => log.push(line),
      engine: fileURLToPath(new URL("./fixtures/probing-speech-engine.mjs", import.meta.url)),
    });
    try {
      await waitFor(() => log.some((line) => line.includes("{")), 30_000);
      const line = log.find((one) => one.includes("{")) ?? "";
      expect(JSON.parse(line.slice(line.indexOf("{")))).toEqual({
        model: "a model",
        credentials: expect.stringMatching(/^denied/),
        planted: expect.stringMatching(/^denied/),
        variables: [],
        there: true,
        tcp: "denied",
      });
      expect(existsSync(join(data, "speech", "planted"))).toBe(false);
    } finally {
      delete process.env["TAVI_TEST_KEY"];
      await speech?.close();
    }
  }, 60_000);
});
