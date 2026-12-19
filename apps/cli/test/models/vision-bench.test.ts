import { readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";

import { ModelConfigService } from "@tavi/runtime";
import { temporaryDirectories, fakeFetch } from "@tavi/test-support";
import { afterEach, describe, expect, it } from "vitest";

import { EXIT, main } from "../../src/main.js";
import {
  BENCH_EDGES,
  VISION_BENCH_FILE,
  benchPicture,
  benchVisionAndRecord,
  visionBenchOf,
} from "../../src/features/models/vision-bench.js";
import { visionReport } from "../../src/features/device/home-vision.js";
import { SqliteStore } from "../support/database-fixture.js";

/**
 * `tavi models bench --vision`: a test picture at three sizes to a local model, the prompt timings llama-server
 * answers with, and the result kept for the camera's glance.
 */

const directories = temporaryDirectories();
afterEach(() => directories.cleanup());

async function setup(baseUrl = "http://127.0.0.1:9/v1"): Promise<{ readonly models: ModelConfigService; readonly directory: string }> {
  const directory = directories.create("tavi-vision-bench-");
  const store = await SqliteStore.open({ databasePath: join(directory, "tavi.sqlite"), artifactsDirectory: join(directory, "artifacts") });
  const models = new ModelConfigService(store.asPort());
  await models.putConnection({ connectionId: "box", label: "Box", baseUrl, credentialRef: "box.key", defaultModel: "qwen3.5-2b" });
  return { models, directory };
}

/** A llama-server that reads a picture as one token per 1000 pixels at `msPerToken`, after 20 text tokens. */
function server(msPerToken: number, seen: string[] = []): typeof fetch {
  return fakeFetch(async (_input, init) => {
    const body = JSON.parse(String(init?.body ?? "{}")) as {
      readonly cache_prompt?: boolean;
      readonly messages: readonly {
        readonly content: readonly { readonly type: string; readonly image_url?: { readonly url: string } }[];
      }[];
    };
    seen.push(body.cache_prompt === false ? "uncached" : "cached");
    const picture = body.messages[0]?.content.find((part) => part.type === "image_url")?.image_url?.url;
    const bytes = picture === undefined ? undefined : Buffer.from(picture.split(",")[1] ?? "", "base64");
    // A PNG's width and height sit at bytes 16 and 20.
    const pixels = bytes === undefined ? 0 : bytes.readUInt32BE(16) * bytes.readUInt32BE(20);
    const imageTokens = Math.round(pixels / 1000);
    return Response.json({
      choices: [{ message: { role: "assistant", content: "Sky" } }],
      timings: { prompt_n: 20 + imageTokens, prompt_ms: 40 + imageTokens * msPerToken },
    });
  });
}

/** Home on box's qwen3.5-2b, as the owner reads it, with whatever bench is kept in `directory`. */
const measuredFor = (directory: string) => ({
  target: { connectionId: "box", model: "qwen3.5-2b" },
  local: true,
  readsImages: true,
  bench: visionBenchOf(directory, "box", "qwen3.5-2b"),
  budgetMs: 4000,
  own: false,
});

describe("the vision bench", () => {
  it("draws its test picture as a 4:3 PNG at each size", () => {
    const png = Buffer.from(benchPicture(448));
    expect(png.subarray(1, 4).toString("latin1")).toBe("PNG");
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([448, 336]);
  });

  it("times the picture's own tokens at three sizes, uncached, and keeps them for the camera", async () => {
    const { models, directory } = await setup();
    const seen: string[] = [];
    const result = await benchVisionAndRecord(models, "box", undefined, async () => "key", directory, { fetch: server(20, seen) });
    expect(result).toMatchObject({ connectionId: "box", modelId: "qwen3.5-2b", ok: true, msPerImageToken: 20, glanceEdge: 448 });
    expect(result.samples.map((sample) => sample.edge)).toEqual([...BENCH_EDGES]);
    // 448 × 336 pixels: 151 tokens, 20 ms each.
    expect(result.samples[1]).toEqual({ edge: 448, imageTokens: 151, promptMs: 3020 });
    expect(seen).toEqual(["uncached", "uncached", "uncached", "uncached"]);
    expect(visionBenchOf(directory, "box", "qwen3.5-2b")?.samples).toEqual(result.samples);
    // A second bench of the same model replaces the first.
    await benchVisionAndRecord(models, "box", undefined, async () => "key", directory, { fetch: server(5) });
    const kept = JSON.parse(readFileSync(join(directory, VISION_BENCH_FILE), "utf8")) as { readonly benches: readonly unknown[] };
    expect(kept.benches).toHaveLength(1);
    expect(visionReport(measuredFor(directory))).toMatchObject({
      model: "box/qwen3.5-2b",
      readsImages: true,
      local: true,
      measured: true,
      glanceEdge: 768,
    });
  });

  it("keeps nothing when the server reports no timings or the model reads no picture, so the default glance stays", async () => {
    const { models, directory } = await setup();
    const untimed = fakeFetch(async () => Response.json({ choices: [{ message: { role: "assistant", content: "Sky" } }] }));
    const failed = await benchVisionAndRecord(models, "box", undefined, async () => "key", directory, { fetch: untimed });
    expect(failed).toMatchObject({ ok: false, glanceEdge: 448, message: expect.stringContaining("no prompt timings") });
    const blind = fakeFetch(async () => Response.json({ timings: { prompt_n: 20, prompt_ms: 40 } }));
    const unread = await benchVisionAndRecord(models, "box", undefined, async () => "key", directory, { fetch: blind });
    expect(unread).toMatchObject({ ok: false, message: expect.stringContaining("--mmproj") });
    expect(visionBenchOf(directory, "box", "qwen3.5-2b")).toBeUndefined();
    expect(visionReport(measuredFor(directory))).toMatchObject({
      measured: false,
      glanceEdge: 448,
    });
  });

  it("sizes the glance it reports to the workspace's camera.glanceBudgetMs, as the owner does", async () => {
    // A llama-server on this machine: one token per 1000 pixels, 20 ms each, after 20 text tokens.
    const reader = server(20);
    const http = createServer((request, response) => {
      let body = "";
      request.on("data", (chunk: Buffer) => (body += chunk.toString("utf8")));
      request.on("end", () => {
        void reader("http://local/v1/chat/completions", { method: "POST", body })
          .then(async (answer) => {
            response.setHeader("content-type", "application/json");
            response.end(await answer.text());
          })
          .catch((error: unknown) => {
            response.statusCode = 500;
            response.end(String(error));
          });
      });
    });
    await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
    try {
      const directory = directories.create("tavi-vision-bench-budget-");
      const key = join(directory, "key");
      writeFileSync(key, "sk-local\n", { mode: 0o600 });
      const quiet = { stdout: () => undefined, stderr: () => undefined, isTty: false };
      const baseUrl = `http://127.0.0.1:${String((http.address() as AddressInfo).port)}/v1`;
      expect(
        await main(["models", "add", "box", "--base-url", baseUrl, "--credential", "box.key", "--model", "qwen", "--data-dir", directory], {
          io: quiet,
        }),
      ).toBe(EXIT.ok);
      expect(await main(["config", "set", "camera.glanceBudgetMs", "2000", "--data-dir", directory], { io: quiet })).toBe(EXIT.ok);
      let out = "";
      let err = "";
      const io = { stdout: (chunk: string) => void (out += chunk), stderr: (chunk: string) => void (err += chunk), isTty: false };
      const bench = ["models", "bench", "box", "--vision", "--credential-file", key, "--data-dir", directory];
      expect(await main(bench, { io }), err).toBe(EXIT.ok);
      // 448 pixels reads in about 3 s, within the default 4 s but not the workspace's 2 s: 336 does, in 1.7 s.
      expect(JSON.parse(out)).toMatchObject({ ok: true, glanceEdge: 336 });
    } finally {
      await new Promise((resolve) => http.close(resolve));
    }
  });

  it("is refused for a connection that is not local, before anything is sent", async () => {
    const { models, directory } = await setup("https://api.openai.com/v1");
    let sent = false;
    await expect(
      benchVisionAndRecord(models, "box", undefined, async () => "key", directory, {
        fetch: fakeFetch(async () => ((sent = true), Response.json({}))),
      }),
    ).rejects.toMatchObject({ code: "UNSUPPORTED" });
    expect(sent).toBe(false);
  });

  it("is named: models bench without --vision is a usage error", async () => {
    const io = { stdout: () => undefined, stderr: () => undefined, isTty: false };
    expect(await main(["models", "bench", "box"], { io })).toBe(EXIT.usage);
    expect(await main(["models", "probe", "box", "--vision"], { io })).toBe(EXIT.usage);
  });
});
