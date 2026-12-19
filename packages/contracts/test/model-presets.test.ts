import { describe, expect, it } from "vitest";

import { presetOf, promptCacheOf } from "../src/models-config.js";

describe("presetOf", () => {
  it("knows a preset written with any of this machine's names for itself (SER8 re-test RT-UI-4)", () => {
    for (const baseUrl of ["http://localhost:9931/v1", "http://127.0.0.1:9931/v1", "http://[::1]:9931/v1", "HTTP://127.0.0.1:9931/v1/"])
      expect(presetOf(baseUrl)?.id, baseUrl).toBe("llamacpp");
    expect(promptCacheOf("http://127.0.0.1:9931/v1").cachePrompt).toBe(true);
  });

  it("does not take another port, path or host for a preset", () => {
    expect(presetOf("http://127.0.0.1:9941/v1")).toBeUndefined();
    expect(presetOf("http://127.0.0.1:9931/v2")).toBeUndefined();
    expect(presetOf("http://127.0.0.10:9931/v1")).toBeUndefined();
    expect(presetOf("http://localhost.example.com:9931/v1")).toBeUndefined();
  });
});
