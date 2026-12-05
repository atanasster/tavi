import { BROWSER_PACKAGE } from "./lazy.js";
import { optionalImport } from "../../shared/optional-import.js";

/** A signer for an outgoing URL: the headers that carry the operator's agent signature. */
export type RequestSigner = (url: URL) => Readonly<Record<string, string>>;

/**
 * The operator's opt-in agent signature (`TAVI_AGENT_SIGNATURE_*`) as a signer for an outgoing URL, the
 * browser's own for its documents: `undefined` when no key is configured. It takes the browser's light
 * identity module alone, so `web_fetch` signs without loading the browser engine. Without the `browser` pack, whose
 * module it is, there is no signer: `web_fetch` goes unsigned, and `unsigned` is told when a key was configured.
 */
export async function ownerRequestSigner(unsigned?: () => void): Promise<RequestSigner | undefined> {
  const identity = await optionalImport<typeof import("@tavi/plugin-browser/identity")>(
    "@tavi/plugin-browser/identity",
    BROWSER_PACKAGE,
    () => import("@tavi/plugin-browser/identity"),
  );
  if (identity === undefined) {
    if (signatureConfigured()) unsigned?.();
    return undefined;
  }
  const signature = identity.agentSignatureFromEnv();
  return signature === undefined ? undefined : (url) => identity.signAgentRequest(url, signature);
}

/** Whether a signature is configured, by `agentSignatureFromEnv`'s own rule: a key id, and a key or a key file. */
function signatureConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  const set = (name: string): boolean => (env[name]?.trim() ?? "") !== "";
  return set("TAVI_AGENT_SIGNATURE_KEY_ID") && (set("TAVI_AGENT_SIGNATURE_PRIVATE_KEY") || set("TAVI_AGENT_SIGNATURE_KEY_FILE"));
}
