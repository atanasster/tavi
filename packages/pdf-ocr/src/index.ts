import { existsSync } from "node:fs";
import { join } from "node:path";

/**
 * The OCR add-on's files: Tesseract's WASM
 * build with the LSTM engine only (`tesseract.js-core`'s
 * `tesseract-core-simd-lstm`) and the English and Bulgarian `best_int` models. The PDF
 * tools' OCR child reads them from this directory; nothing is fetched.
 */
export interface OcrAssets {
  /** The directory holding them: the OCR child is allowed to read it, and nothing else of the add-on. */
  readonly directory: string;
  /** Emscripten's glue, CommonJS. */
  readonly core: string;
  readonly wasm: string;
  /** `eng.traineddata` and `bul.traineddata`, gzipped. */
  readonly languages: { readonly eng: string; readonly bul: string };
}

/** The add-on's files: beside this module once built, or, run from source, in the package's `dist/`. */
export function ocrAssets(): OcrAssets {
  const beside = import.meta.dirname;
  const directory = existsSync(join(beside, CORE)) ? beside : join(beside, "..", "dist");
  return {
    directory,
    core: join(directory, CORE),
    wasm: join(directory, WASM),
    languages: { eng: join(directory, ENG), bul: join(directory, BUL) },
  };
}

export const CORE = "tesseract-core-simd-lstm.cjs";
export const WASM = "tesseract-core-simd-lstm.wasm";
export const ENG = "eng.traineddata.gz";
export const BUL = "bul.traineddata.gz";
