import type { WritableCredentialStore } from "../../src/features/credentials/store.js";

/** A store of secrets that is gone with its test. */
export function keptInMemory(): { readonly secrets: () => WritableCredentialStore; readonly stored: Map<string, string> } {
  const stored = new Map<string, string>();
  const store: WritableCredentialStore = {
    access: "read-write",
    getSecret: async (ref) => stored.get(ref) ?? null,
    setSecret: async (ref, value) => void stored.set(ref, value),
    deleteSecret: async (ref) => void stored.delete(ref),
  };
  return { secrets: () => store, stored };
}
