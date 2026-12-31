import type {
  canonicalJson,
  encodeLinkFrame,
  encodeLinkLine,
  LINK_CHANNELS,
  LINK_HEADER_BYTES,
  LINK_JPEG_MAX_BYTES,
  LINK_MIN_LINE,
  LINK_SOUND_MAX_BYTES,
  LINK_VERSION,
  LinkChannel,
  linkDevice,
  LinkDevice,
  LinkErrorCode,
  LinkFrameError,
  motionChecksum,
  readDeviceManifest,
} from "@tavi/contracts";

/** The side a message is from: `hub` is the server. */
export type LinkSide = "client" | "hub";

export interface LinkMessageVector {
  readonly name: string;
  readonly from: LinkSide;
  readonly message: { readonly type: string } & Record<string, unknown>;
}

/** One that goes by numbers on the wire, and what it says by its names. */
interface LinkWireVector extends LinkMessageVector {
  readonly means?: LinkMessageVector["message"];
}
interface Translators {
  readonly canonicalJson: typeof canonicalJson;
  readonly linkDevice: typeof linkDevice;
  readonly readDeviceManifest: typeof readDeviceManifest;
}

export function linkEnds(contracts: Translators, manifest: object): { readonly server: LinkDevice; readonly client: LinkDevice };
export function linkMessageVectors(contracts: Translators): {
  readonly manifest: object;
  readonly accept: readonly LinkWireVector[];
  readonly pass: readonly LinkMessageVector[];
  readonly refuse: readonly (LinkMessageVector & { readonly error: LinkErrorCode; readonly by?: "manifest" })[];
};
export function linkNamedRefusals(): readonly LinkMessageVector[];

export function linkLineVectors(codec: Translators & {
  readonly encodeLinkLine: typeof encodeLinkLine;
  readonly motionChecksum: typeof motionChecksum;
  readonly LINK_MIN_LINE: typeof LINK_MIN_LINE;
}): {
  readonly manifest: object;
  readonly frames: readonly (LinkWireVector & { readonly seq: number; readonly line: string })[];
  readonly refused: readonly { readonly name: string; readonly line: string; readonly error: LinkErrorCode; readonly seq: number | null }[];
  readonly dropped: readonly { readonly name: string; readonly maxLine: number; readonly line: string }[];
};

/** A payload as hex, or by its length: a JPEG's start and zeros, or silence. */
export interface LinkPayloadVector {
  readonly name: string;
  readonly channel: LinkChannel;
  readonly payload?: string;
  readonly bytes?: number;
}

export function linkHeaderVectors(codec: {
  readonly encodeLinkFrame: typeof encodeLinkFrame;
  readonly LINK_CHANNELS: typeof LINK_CHANNELS;
  readonly LINK_VERSION: typeof LINK_VERSION;
  readonly LINK_HEADER_BYTES: typeof LINK_HEADER_BYTES;
  readonly LINK_JPEG_MAX_BYTES: typeof LINK_JPEG_MAX_BYTES;
  readonly LINK_SOUND_MAX_BYTES: typeof LINK_SOUND_MAX_BYTES;
}): {
  readonly headerBytes: number;
  readonly channels: typeof LINK_CHANNELS;
  readonly accept: readonly {
    readonly name: string;
    readonly header: string;
    readonly fields: {
      readonly version: number;
      readonly channel: LinkChannel;
      readonly slot: number;
      readonly flags: number;
      readonly tick: number;
      readonly ageMs: number;
      readonly ref: number;
    };
  }[];
  readonly refuse: readonly { readonly name: string; readonly header: string; readonly error: LinkFrameError }[];
  readonly payloads: {
    readonly jpegMaxBytes: number;
    readonly soundMaxBytes: number;
    readonly refused: readonly (LinkPayloadVector & { readonly error: LinkFrameError })[];
    readonly accepted: readonly LinkPayloadVector[];
  };
};
