import {
  decodeLinkLine,
  encodeLinkLine,
  LINK_DEFAULT_LINE,
  LINK_MAX_LINE,
  LinkClientWireSchema,
  motionLineReader,
  utf8Bytes,
  type LinkClientWire,
  type LinkServerMessage,
} from "@tavi/contracts";

import type { SerialLine } from "../device/serial-line.js";
import { allowance } from "./allowance.js";
import { linkWords, NOBODY, type LinkConnection, type LinkReader } from "./connection.js";
import { LINK_TIMES, openPulse, type LinkTimes } from "./pulse.js";

/** The most that waits to be written to a board: one this far behind does not read. */
const WAITING_MAX_BYTES = 64 * 1_024;
/** How soon a line the port did not take is tried again. */
const WRITE_AGAIN_MS = 20;
/** Lines that cannot be read are answered this many at once, and then one a second: a port that echoes sends each answer back. */
const UNREAD_BURST = 5;
const UNREAD_EVERY_MS = 1_000;

export interface CableOptions {
  /** The port, for whoever reads a log. */
  readonly port: string;
  readonly line: SerialLine;
  /** Takes a board that begins to say who it is. */
  readonly take: (connection: LinkConnection) => void;
  /** The board said who it is: something on this port speaks the link. */
  readonly onHello?: (() => void) | undefined;
  readonly times?: LinkTimes | undefined;
}

/**
 * Speaks the link over a serial line, one message to a line of text. The line outlasts a conversation on it: a board
 * that was refused, or that restarted, says who it is again on the same line, and is taken as anew. It ends when the
 * board is unplugged or has been silent for too long, and whoever opened it opens it again.
 */
export function speakOnCable({ port, line, take, onHello, times = LINK_TIMES }: CableOptions): void {
  /** What ends the conversation there is, for whoever reads it. */
  let over = (): void => undefined;
  let reader: LinkReader = NOBODY;
  /** The board said who it is, or began to. */
  let begun = false;
  let maxLine = LINK_DEFAULT_LINE;
  let seq = 0;
  /** The number of the line that is being read, for an error about it to name. */
  let reading: number | undefined;
  /** What the board of this conversation is told and says. */
  let words = linkWords();
  /** The line has closed. */
  let gone = false;

  const waiting: string[] = [];
  let waitingBytes = 0;
  let again: NodeJS.Timeout | undefined;
  const write = (): void => {
    again = undefined;
    for (let next = waiting[0]; next !== undefined; next = waiting[0]) {
      if (!line.write(next)) {
        // It may have closed in the very call that found the port gone.
        if (gone) return;
        again = setTimeout(write, WRITE_AGAIN_MS);
        again.unref();
        return;
      }
      waitingBytes -= next.length;
      waiting.shift();
    }
  };
  const send = (message: LinkServerMessage): boolean => {
    const wire = words.toWire(message);
    if (wire === undefined) return false;
    const numbered = wire.type === "error" && reading !== undefined ? { ...wire, seq: reading } : wire;
    const text = encodeLinkLine(seq + 1, numbered);
    // It would drop the line unread.
    if (utf8Bytes(text) > maxLine) return false;
    if (waitingBytes > WAITING_MAX_BYTES) {
      line.destroy();
      return false;
    }
    seq += 1;
    waiting.push(`${text}\n`);
    waitingBytes += text.length + 1;
    if (again === undefined) write();
    return true;
  };
  const pulse = openPulse(times, send, () => line.destroy());

  /** Ends the conversation there is, and waits for the board to begin another. */
  const anew = (): void => {
    over();
    let open = true;
    const end = (): void => {
      if (!open) return;
      open = false;
      const { closed } = reader;
      reader = NOBODY;
      closed();
    };
    over = end;
    begun = false;
    words = linkWords();
    take({
      from: port,
      goBy: (device) => {
        if (open) words.goBy(device);
      },
      send: (message) => open && send(message),
      // No serial board has a capability that takes one.
      sendFrame: () => false,
      read: (next) => {
        if (open) reader = next;
      },
      halfTripMs: pulse.halfTripMs,
      close: (error) => {
        if (!open) return;
        if (error !== undefined) send({ type: "error", error, fatal: true });
        end();
        if (!gone) anew();
      },
    });
  };

  const heard = (message: LinkClientWire): void => {
    if (message.type === "pong") {
      pulse.pong(message.n);
      // It is there, and takes itself to have been let in, or said who it is before anybody listened: told so, it says it again.
      if (!begun) send({ type: "error", error: "order", fatal: false });
      return;
    }
    if (message.type === "hello") {
      // It restarted: what it says from here on is another conversation's.
      if (begun) anew();
      begun = true;
      seq = 0;
      maxLine = message.maxLine ?? LINK_DEFAULT_LINE;
      onHello?.();
    }
    words.read(message, reader);
  };
  const mayAnswer = allowance(UNREAD_BURST, UNREAD_EVERY_MS, () => performance.now());
  const read = motionLineReader((text) => {
    pulse.heard();
    if (text === "") return;
    const long = utf8Bytes(text) > maxLine;
    const decoded = decodeLinkLine(text, LinkClientWireSchema, long ? LINK_MAX_LINE : maxLine);
    // Another sketch may be on the board since, whose first line is longer than the last one took.
    if (long && !(decoded.ok && decoded.message.type === "hello")) return;
    reading = decoded.seq;
    try {
      if (decoded.ok) heard(decoded.message);
      else if (!mayAnswer()) return;
      else if (decoded.error === "checksum") send({ type: "error", error: "checksum", fatal: false });
      else reader.refused(decoded.error);
    } finally {
      reading = undefined;
    }
  }, LINK_MAX_LINE);

  line.onData(read);
  line.onClose(() => {
    gone = true;
    clearTimeout(again);
    waiting.length = 0;
    pulse.stop();
    over();
  });
  if (!gone) anew();
}
