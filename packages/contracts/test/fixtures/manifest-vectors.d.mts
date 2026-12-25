import type { canonicalJson, MANIFEST_MAX_BYTES, ManifestErrorCode } from "@tavi/contracts";

import type { SchemaVector } from "./schema-vectors.mjs";

export const MANIFEST_VECTORS: readonly SchemaVector[];
export const MESSAGE_VECTORS: readonly SchemaVector[];

export function manifestByteVectors(tools: {
  readonly canonicalJson: typeof canonicalJson;
  readonly sha256: (text: string) => string;
  readonly MANIFEST_MAX_BYTES: typeof MANIFEST_MAX_BYTES;
}): {
  readonly accept: readonly { readonly name: string; readonly text: string; readonly digest: string }[];
  readonly refuse: readonly {
    readonly name: string;
    readonly text?: string;
    readonly hex?: string;
    readonly error: ManifestErrorCode;
    readonly at?: string;
  }[];
};
