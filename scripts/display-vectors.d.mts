import type { FaceInputs } from "@tavi/contracts";

/** Where the display's test vectors are kept. */
export const DISPLAY_VECTORS_PATH: string;

export interface DisplayVectors {
  readonly about: string;
  readonly seed: number;
  readonly frameMs: number;
  readonly tolerance: number;
  readonly channels: readonly string[];
  readonly scenarios: readonly {
    readonly name: string;
    readonly inputs: readonly { readonly atMs: number; readonly frame: FaceInputs }[];
    readonly faces: readonly (readonly number[])[];
  }[];
}

/** The vectors `faceStep` gives now. */
export function displayVectors(): DisplayVectors;

/** The file's text: one line per face. */
export function serializeDisplayVectors(vectors: DisplayVectors): string;
