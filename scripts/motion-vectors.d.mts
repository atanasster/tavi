import type { HeadPose, MotionLimits, RealiserInput } from "@tavi/contracts";

/** Where the motion test vectors are kept. */
export const MOTION_VECTORS_PATH: string;

export interface MotionVectors {
  readonly about: string;
  readonly limits: MotionLimits;
  readonly frameMs: number;
  readonly toleranceDeg: number;
  readonly scenarios: readonly {
    readonly name: string;
    readonly inputs: readonly { readonly atMs: number; readonly input: RealiserInput }[];
    readonly poses: readonly (HeadPose & { readonly atMs: number })[];
  }[];
}

/** The vectors the realiser gives now. */
export function motionVectors(): MotionVectors;

/** The file's text. */
export function serializeMotionVectors(vectors: MotionVectors): string;
