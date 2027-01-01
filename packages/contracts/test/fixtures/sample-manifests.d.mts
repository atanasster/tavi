import type { DeviceManifest } from "../../src/index.js";

type Head = Pick<DeviceManifest, "manifest" | "model" | "revision">;
type Sample = Head & { readonly device: { readonly model: string } } & Readonly<Record<string, unknown>>;
export declare const HEAD: Head;
export declare const LEAST: Sample;
export declare const COACH: Sample;
export declare const SPEAKER: Sample;
export declare const CAR: Sample;
export declare const PROBE: Sample;
export declare const GRIPPING: Readonly<Record<string, unknown>>;
export declare const ARM: Sample;
export declare const BENCH: Sample;
export declare const UNO: Sample;
export declare const AROMA: Sample;
export declare const SAMPLES: Readonly<Record<string, Sample>>;
