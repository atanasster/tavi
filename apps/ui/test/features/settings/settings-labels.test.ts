import { describe, expect, it } from "vitest";

import { credentialLabel } from "../../../src/features/settings/CredentialsSettings.js";

describe("what a stored credential is for", () => {
  it("names a connection's API key, a channel's secret and a channel plugin's sign-in secret, and leaves a plain name as it is", () => {
    expect(credentialLabel("ollama.apiKey.881d8821-5be8-4d8d-8563-e5bdfccfeba3")).toBe("ollama API key");
    expect(credentialLabel("ollama-proxy.apiKey")).toBe("ollama-proxy API key");
    expect(credentialLabel("channels.655744806e58a3ffdbc11f1efc7bc72f.token")).toBe("Channel token");
    expect(credentialLabel("channels.plugin-client.acme-chat.secret")).toBe("acme-chat sign-in secret");
    expect(credentialLabel("openrouter")).toBeUndefined();
  });
});
