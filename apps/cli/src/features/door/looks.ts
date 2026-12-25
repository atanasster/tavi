import {
  CAMERA_STALE_MS,
  CameraIdSchema,
  type ClientEvent,
  type DeviceWatchedCamera,
  type DevicePayload,
  type LinkHeader,
  type LinkServerMessage,
  type LinkSlot,
} from "@tavi/contracts";

/**
 * The pictures of a device's boards: one still each time the owner asks for one, and none otherwise. A board is asked
 * for its full still and it is passed on as it came, since the door opens no picture; it is in memory until it is sent.
 */

/** How long a board has to send the still it was asked for. */
const STILL_WAIT_MS = 1_500;

/** A board, as far as its cameras go. */
export interface Eyes {
  readonly part: string;
  readonly slots: readonly LinkSlot[];
  readonly send: (message: LinkServerMessage) => boolean;
}

type Capture = Extract<ClientEvent, { readonly kind: "camera.capture" }>;
type Frame = Omit<Extract<DevicePayload, { readonly action: "frame" }>, "action">;

/** The cameras `board` has, as the owner names them: one whose name the owner does not take is left out. */
export const camerasOf = ({ part, slots }: Pick<Eyes, "part" | "slots">): readonly DeviceWatchedCamera[] =>
  slots.flatMap(({ capability }) =>
    capability.cap === "camera" && CameraIdSchema.safeParse(capability.id).success
      ? [{ id: capability.id, maxEdge: Math.max(64, capability.width, capability.height), source: part }]
      : [],
  );

/** The looks one device's boards are asked for. */
export interface BoardLooks {
  /** The owner asks for a picture. */
  readonly asked: (capture: Capture) => void;
  /** A frame came from `board`; what was not asked for is let go. */
  readonly frame: (board: Eyes, header: LinkHeader, payload: Uint8Array, halfTripMs: number) => void;
  readonly close: () => void;
}

export interface BoardLooksOptions {
  /** The device's boards that were let in. */
  readonly boards: () => readonly Eyes[];
  /** Whether a mute switch of the device is on, which the owner may not have heard of yet. */
  readonly muted: () => boolean;
  readonly answer: (frame: Frame) => void;
  readonly log: (line: string) => void;
}

export function boardLooks({ boards, muted, answer, log }: BoardLooksOptions): BoardLooks {
  /** The stills waited for, by the number each was asked under. */
  const waiting = new Map<
    number,
    { readonly board: Eyes; readonly slot: number; readonly capture: Capture; readonly late: NodeJS.Timeout }
  >();
  let looks = 0;

  return {
    asked: (capture) => {
      if (muted()) return log("a picture was asked for while the mute switch is on: none is taken");
      const { cameraId } = capture;
      const holds = ({ capability }: LinkSlot): boolean =>
        capability.cap === "camera" && (cameraId === undefined || capability.id === cameraId);
      const board = boards().find(({ slots }) => slots.some(holds));
      const slot = board?.slots.find(holds);
      if (board === undefined || slot?.capability.cap !== "camera") return log("a picture was asked of a camera that is not here");
      looks = looks >= 0xffff_ffff ? 1 : looks + 1;
      const look = looks;
      const late = setTimeout(() => {
        waiting.delete(look);
        log("a camera sent no picture in time");
      }, STILL_WAIT_MS);
      late.unref();
      waiting.set(look, { board, slot: slot.slot, capture, late });
      board.send({ type: "look", camera: slot.capability.id, look });
    },
    frame: (board, { channel, slot, ref, ageMs }, payload, halfTripMs) => {
      const asked = channel === "still" ? waiting.get(ref) : undefined;
      if (asked === undefined || asked.board !== board || asked.slot !== slot) return;
      waiting.delete(ref);
      clearTimeout(asked.late);
      if (muted()) return;
      const age = Math.round(ageMs + halfTripMs);
      if (age > CAMERA_STALE_MS) return log("a camera sent an old picture: it is not shown");
      const { captureId, cameraId } = asked.capture;
      answer({
        captureId,
        ...(cameraId === undefined ? {} : { cameraId }),
        ageMs: age,
        mediaType: "image/jpeg",
        data: Buffer.from(payload.buffer, payload.byteOffset, payload.byteLength).toString("base64"),
      });
    },
    close: () => {
      for (const { late } of waiting.values()) clearTimeout(late);
      waiting.clear();
    },
  };
}
