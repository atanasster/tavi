import type { LinkErrorCode, LinkServerMessage } from "@tavi/contracts";

import type { SerialLine } from "../device/serial-line.js";
import { allowance } from "./allowance.js";
import { speakOnCable } from "./cable.js";
import type { LinkConnection } from "./connection.js";
import type { LinkTimes } from "./pulse.js";

/** What a board on a cable could say in lines: over a network nothing else keeps one from having the owner asked without end. */
const LINES_BURST = 200;
const LINE_EVERY_MS = 5;

export interface GatewayOptions {
  /** The board that carries them, `device/board`. */
  readonly place: string;
  /** How many it said it carries at most. */
  readonly max: number;
  readonly send: (message: LinkServerMessage) => boolean;
  /** Takes a board behind it that begins to say who it is, by the port that is. */
  readonly take: (connection: LinkConnection, port: string) => void;
  readonly times?: LinkTimes | undefined;
}

/** The boards that are plugged into another, which carries their lines as they are: each is read here as one on a cable is. */
export interface Gateway {
  /** A line one of them sent. Answers what is wrong with it. */
  readonly line: (client: string, line: string) => LinkErrorCode | undefined;
  /** The board that carries them is gone, and they with it. */
  readonly close: () => void;
}

export function openGateway({ place, max, send, take, times }: GatewayOptions): Gateway {
  const lines = new Map<string, { readonly heard: (text: string) => void; readonly end: () => void }>();
  const begin = (client: string) => {
    let heard = (_text: string): void => undefined;
    let closed = (): void => undefined;
    const line: SerialLine = {
      // Its newline is the cable's, which the board that carries it puts there itself.
      write: (text) => {
        send({ type: "sub", client, line: text.slice(0, -1) });
        return true;
      },
      onData: (listener) => {
        heard = listener;
      },
      onClose: (listener) => {
        closed = listener;
      },
      destroy: () => {
        if (lines.delete(client)) closed();
      },
    };
    const port = `${place}/${client}`;
    const mayHear = allowance(LINES_BURST, LINE_EVERY_MS, () => performance.now());
    const kept = {
      heard: (text: string): void => {
        if (mayHear()) heard(text);
      },
      end: line.destroy,
    };
    lines.set(client, kept);
    speakOnCable({ port, line, take: (connection) => take(connection, port), times });
    return kept;
  };
  return {
    line: (client, text) => {
      const known = lines.get(client);
      // The last two are no names of a port.
      if (known === undefined && (lines.size >= max || client === "." || client === "..")) return "malformed";
      (known ?? begin(client)).heard(`${text}\n`);
      return undefined;
    },
    close: () => {
      for (const { end } of [...lines.values()]) end();
    },
  };
}
