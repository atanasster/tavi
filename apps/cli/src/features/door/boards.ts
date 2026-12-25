import { randomBytes } from "node:crypto";

import {
  LINK_HANDSHAKE_MS,
  LINK_VERSION,
  linkHandshake,
  type DoorAdmission,
  type DoorCable,
  type DoorPayload,
  type LinkErrorCode,
  type LinkHeard,
  type LinkOpening,
} from "@tavi/contracts";
import { errorMessage } from "@tavi/contracts/util";
import { sha256Hex } from "@tavi/node-kit";

import type { LinkConnection } from "./connection.js";
import type { Rooms } from "./rooms.js";

/** What the door asks the owner about a board. */
export type AskAdmission = (
  payload: Extract<DoorPayload, { readonly action: "pair" | "credential" | "plugged" }>,
) => Promise<DoorAdmission>;

export interface BoardsOptions {
  /** Throws when no owner answers. */
  readonly ask: AskAdmission;
  /** The device a board that is let in becomes part of. */
  readonly rooms: Pick<Rooms, "join">;
  readonly log: (line: string) => void;
  readonly helloMs?: number | undefined;
}

/** The boards that are connected. Each says who it is, the owner says whether it is known, and it stays while that is so. */
export interface Boards {
  /** One that dialled in, or the one on this cable. */
  readonly take: (connection: LinkConnection, cable?: DoorCable) => void;
  /** Asks about every board here again: one may have been taken out, or its place given to another. */
  readonly check: () => Promise<void>;
}

interface Board {
  readonly connection: LinkConnection;
  /** Asks the owner whether it is known still. */
  readonly asks: Parameters<AskAdmission>[0];
}

export function openBoards({ ask, rooms, log, helloMs = LINK_HANDSHAKE_MS }: BoardsOptions): Boards {
  /** By device and part: one connection each. */
  const here = new Map<string, Board>();

  /** Lets it in or says why not. `waiting` is false once it is gone, or was let go for taking too long. */
  const admit = async (
    connection: LinkConnection,
    { hello, slots, refused }: LinkOpening,
    cable: DoorCable | undefined,
    waiting: () => boolean,
    end: (error: LinkErrorCode) => void,
  ): Promise<void> => {
    const { client, pair } = hello;
    // Made here and sent to the board alone: the owner is told, and keeps, only its digest.
    const made = pair === undefined ? undefined : randomBytes(32).toString("hex");
    const tokenSha256 = sha256Hex(made ?? hello.token ?? "");
    const asks: Board["asks"] =
      cable === undefined
        ? { action: "credential", client, tokenSha256 }
        : { action: "plugged", deviceId: cable.deviceId, part: cable.part };
    let admitted: DoorAdmission["admitted"];
    try {
      ({ admitted } = await ask(pair === undefined ? asks : { action: "pair", client, code: pair, tokenSha256 }));
    } catch (error) {
      log(`door: ${client} at ${connection.from} was not let in: ${errorMessage(error)}`);
      // Nobody could say, which is no refusal: a board told `token` forgets its own, and this one dials again.
      return waiting() ? end("busy") : undefined;
    }
    if (!waiting()) {
      if (made !== undefined && admitted !== undefined)
        log(`door: ${client} at ${connection.from} was gone before it got its token: run \`tavi device pair ${admitted.deviceId}\` again`);
      return;
    }
    if (admitted === undefined) return end(pair === undefined ? "token" : "pair");
    const place = `${admitted.deviceId}/${admitted.part}`;
    const before = here.get(place);
    if (before !== undefined) {
      if (made === undefined) return end("busy");
      // Its place was given to the board that just paired.
      before.connection.close("token");
    }
    // The one it was paired to replace goes before it comes: what both declare is this one's.
    if (admitted.replaces !== undefined) here.get(`${admitted.deviceId}/${admitted.replaces}`)?.connection.close("token");
    const board: Board = { connection, asks };
    here.set(place, board);
    const joined = rooms.join(admitted, { part: admitted.part, connection, slots });
    connection.read({
      ...joined.reader,
      closed: () => {
        if (here.get(place) === board) here.delete(place);
        joined.reader.closed();
      },
    });
    if (made !== undefined) connection.send({ type: "paired", token: made });
    for (const refusal of [...refused, ...joined.refused]) connection.send({ type: "refuse", ...refusal });
    connection.send({ type: "welcome", room: admitted.deviceId, hub: LINK_VERSION });
    joined.welcomed();
  };

  return {
    take: (connection, cable) => {
      const judge = linkHandshake(cable === undefined ? "network" : "serial");
      let state: "saying" | "asked" | "over" = "saying";
      const late = setTimeout(() => end(), helloMs);
      const end = (error?: LinkErrorCode): void => {
        state = "over";
        clearTimeout(late);
        connection.close(error);
      };
      const hear = (heard: LinkHeard): void => {
        // It has said all it was to say, and waits for its welcome. A serial board has too little room to hold back what it reads.
        if (state === "asked") return cable === undefined ? end("order") : undefined;
        const step = judge(heard);
        if (step.state === "refused") return end(step.error);
        if (step.state === "again") return void connection.send({ type: "error", error: step.error, fatal: false });
        if (step.state !== "said") return;
        state = "asked";
        void admit(connection, step.opening, cable, () => state === "asked", end).finally(() => clearTimeout(late));
      };
      connection.read({
        message: (message) => hear({ ok: true, message }),
        frame: () => hear("frame"),
        refused: (error) => hear({ ok: false, error }),
        closed: () => {
          state = "over";
          clearTimeout(late);
        },
      });
    },
    check: async () => {
      for (const [place, { connection, asks }] of [...here]) {
        const { admitted } = await ask(asks);
        if (admitted === undefined || `${admitted.deviceId}/${admitted.part}` !== place) connection.close("token");
      }
    },
  };
}
