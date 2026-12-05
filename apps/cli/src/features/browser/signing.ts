import { agentSignatureFromEnv, signAgentRequest } from "@tavi/plugin-browser/identity";

/**
 * The operator's opt-in agent signature (`TAVI_AGENT_SIGNATURE_*`) as a signer for an outgoing URL, the
 * browser's own for its documents: `undefined` when no key is configured. It names the browser's light
 * identity module alone, so `web_fetch` signs without loading the browser engine.
 */
export function ownerRequestSigner(): ((url: URL) => Readonly<Record<string, string>>) | undefined {
  const signature = agentSignatureFromEnv();
  return signature === undefined ? undefined : (url) => signAgentRequest(url, signature);
}
