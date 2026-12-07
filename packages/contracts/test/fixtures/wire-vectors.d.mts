import type {
  CLIENT_PROTOCOL_VERSION,
  DEVICE_COMMANDS,
  DEVICE_DISCOVERY_FILE,
  DEVICE_SOCKET_FILE,
  DEVICE_TOKEN_FILE,
  encodeMotionFrame,
  IPC_MAX_FRAME_BYTES,
  DEVICE_PROTOCOL_MIN_VERSION,
  DEVICE_PROTOCOL_VERSION,
  DEVICE_SCREEN_ONLY_MESSAGE,
  MOTION_MAX_LINE,
  MOTION_PROTOCOL_VERSION,
  motionChecksum,
  newerDeviceFieldMessage,
} from "@tavi/contracts";

export interface MotionLineFrame {
  readonly name: string;
  readonly from: "owner" | "controller";
  readonly seq: number;
  readonly version: number;
  readonly frame: { readonly type: string } & Record<string, unknown>;
  readonly line: string;
  readonly checksum: string;
}

export interface MotionLineRefused {
  readonly name: string;
  readonly from: "owner" | "controller";
  readonly line: string;
  /** The error a controller answers; absent when the line is `dropped`. */
  readonly error?: string;
  /** Too long: the reader drops it whole, to its newline, and answers nothing. */
  readonly dropped?: true;
}

export interface MotionLineVectors {
  readonly maxLine: number;
  readonly newestVersion: number;
  readonly frames: readonly MotionLineFrame[];
  readonly refused: readonly MotionLineRefused[];
}

export function motionLineVectors(codec: {
  readonly encodeMotionFrame: typeof encodeMotionFrame;
  readonly motionChecksum: typeof motionChecksum;
  readonly MOTION_MAX_LINE: typeof MOTION_MAX_LINE;
  readonly MOTION_PROTOCOL_VERSION: typeof MOTION_PROTOCOL_VERSION;
}): MotionLineVectors;

export interface DeviceWireStep {
  readonly from: "device" | "owner";
  readonly definition: string;
  readonly valid: boolean;
  readonly frame: Record<string, unknown>;
  readonly line: string;
}

export interface DeviceWireVectors {
  readonly files: Readonly<Record<string, unknown>>;
  readonly maxFrameBytes: number;
  readonly session: readonly DeviceWireStep[];
  /** A session in the oldest version the owner takes: its opening, and the fields a later version added refused. */
  readonly oldestSession: readonly DeviceWireStep[];
  /** A screen renderer's: its hello says `client: "display"`, and a watch, not a screen's request, is refused. */
  readonly screenSession: readonly DeviceWireStep[];
  /** Hellos naming a version outside the range the owner takes: it closes the connection without an answer. */
  readonly refusedHellos: readonly DeviceWireStep[];
  readonly tooLong: { readonly about: string; readonly bytes: number; readonly error: string };
}

export function deviceWireVectors(contracts: {
  readonly IPC_MAX_FRAME_BYTES: typeof IPC_MAX_FRAME_BYTES;
  readonly CLIENT_PROTOCOL_VERSION: typeof CLIENT_PROTOCOL_VERSION;
  readonly DEVICE_PROTOCOL_VERSION: typeof DEVICE_PROTOCOL_VERSION;
  readonly DEVICE_PROTOCOL_MIN_VERSION: typeof DEVICE_PROTOCOL_MIN_VERSION;
  readonly DEVICE_COMMANDS: typeof DEVICE_COMMANDS;
  readonly DEVICE_DISCOVERY_FILE: typeof DEVICE_DISCOVERY_FILE;
  readonly DEVICE_SOCKET_FILE: typeof DEVICE_SOCKET_FILE;
  readonly DEVICE_TOKEN_FILE: typeof DEVICE_TOKEN_FILE;
  readonly DEVICE_SCREEN_ONLY_MESSAGE: typeof DEVICE_SCREEN_ONLY_MESSAGE;
  readonly newerDeviceFieldMessage: typeof newerDeviceFieldMessage;
}): DeviceWireVectors;
