import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ownerRequestSigner } from "../../src/features/browser/signing.js";

/**
 * `web_fetch`'s signer without the `browser` pack, whose identity module it takes: there is no signer, and a
 * signature the operator configured (a key id, and a key or a key file) is told of, so it is not lost quietly.
 */

const state = vi.hoisted(() => ({ missing: false }));
vi.mock("../../src/shared/optional-import.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/shared/optional-import.js")>();
  return {
    ...actual,
    optionalImport: (specifier: string, packageName: string | readonly string[], importer?: (specifier: string) => Promise<unknown>) =>
      state.missing ? Promise.resolve(undefined) : actual.optionalImport(specifier, packageName, importer),
  };
});

const SIGNATURE = ["TAVI_AGENT_SIGNATURE_KEY_ID", "TAVI_AGENT_SIGNATURE_PRIVATE_KEY", "TAVI_AGENT_SIGNATURE_KEY_FILE"];

beforeEach(() => {
  state.missing = true;
  for (const name of SIGNATURE) vi.stubEnv(name, "");
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe("the request signer without the browser pack", () => {
  it("is absent, and says so when a signature is configured", async () => {
    vi.stubEnv("TAVI_AGENT_SIGNATURE_KEY_ID", "key-1");
    vi.stubEnv("TAVI_AGENT_SIGNATURE_PRIVATE_KEY", "seed");
    const unsigned = vi.fn();
    expect(await ownerRequestSigner(unsigned)).toBeUndefined();
    expect(unsigned).toHaveBeenCalledOnce();
  });

  it("is absent quietly when no signature is configured, or only part of one", async () => {
    const unsigned = vi.fn();
    expect(await ownerRequestSigner(unsigned)).toBeUndefined();
    // A key id alone is not a signature, by the identity module's own rule.
    vi.stubEnv("TAVI_AGENT_SIGNATURE_KEY_ID", "key-1");
    vi.stubEnv("TAVI_AGENT_SIGNATURE_AGENT", "https://agent.example/keys");
    expect(await ownerRequestSigner(unsigned)).toBeUndefined();
    expect(unsigned).not.toHaveBeenCalled();
  });

  it("with the pack, and no signature configured, is absent too", async () => {
    state.missing = false;
    const unsigned = vi.fn();
    expect(await ownerRequestSigner(unsigned)).toBeUndefined();
    expect(unsigned).not.toHaveBeenCalled();
  });
});
