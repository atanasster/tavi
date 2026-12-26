import {
  type DisplayLanClientMessage,
  DisplayLanClientMessageSchema,
  type DisplayLanRefusal,
  type DisplayLanServerMessage,
  type DisplayFrame,
  type DisplayResult,
  displayFrameOfEvent,
  DISPLAY_LIVENESS_MS,
} from "@tavi/contracts";
import { errorMessage } from "@tavi/contracts/util";
import type { Connection } from "@tavi/client/node";
import type { WebSocket } from "ws";

/** The way to one screen: a WebSocket of its own, or a board at the door that carries its frames. */
export interface ScreenSocket {
  readonly send: (text: string) => void;
  readonly close: (code: number, reason: string) => void;
  /** Bytes it was sent and has yet to read. */
  readonly behind: () => number;
  /** Each frame it sends; undefined for one that is no text. */
  readonly onFrame: (listener: (text: string | undefined) => void) => void;
  readonly onClose: (listener: () => void) => void;
}

/** A screen that dialled the web bridge. */
export const webSocketScreen = (socket: WebSocket): ScreenSocket => {
  socket.on("error", () => undefined);
  return {
    send: (text) => socket.send(text),
    close: (code, reason) => socket.close(code, reason),
    behind: () => socket.bufferedAmount,
    onFrame: (listener) => void socket.on("message", (data, isBinary) => listener(isBinary ? undefined : String(data))),
    onClose: (listener) => void socket.on("close", listener),
  };
};

/**
 * A screen on the LAN, on the web bridge's `/display/socket` (a tablet's page or a Wi-Fi board) or behind a board at the
 * door. It has no session of the bridge's: it is the owner that knows it, by the code it was paired with and then its token. Each screen gets a
 * connection of its own to the owner, over which it redeems its code, attaches, and sends what a person did on it; the
 * frames the owner sends its subscription come back as the same JSON frames a serial line carries. Until it has
 * attached, it is sent nothing but whether it was paired or refused.
 */
export interface DisplayRelayOptions {
  readonly dial: () => Promise<Connection | undefined>;
  readonly log?: (line: string) => void;
  /** How long a screen may say nothing before it is let go, unattached. Default 30 s. */
  readonly helloMs?: number;
  /** How often an attached screen asks the owner whether it still holds it. Default 15 s. */
  readonly checkMs?: number;
  /** How often an attached screen is sent a beat. Default a third of `DISPLAY_LIVENESS_MS`. */
  readonly beatMs?: number;
}

/** Codes a socket may try before it is closed: the owner counts wrong ones across every socket too. */
const PAIR_TRIES_PER_SOCKET = 3;
/** Bytes a screen may leave unread before it is closed: it attaches again and is sent the whole scene. */
const SCREEN_BUFFER_BYTES = 256 * 1024;
const HELLO_MS = 30_000;
const CHECK_MS = 15_000;
/** How often an attached screen is sent a beat: three to each `DISPLAY_LIVENESS_MS`. */
const BEAT_MS = DISPLAY_LIVENESS_MS / 3;
/** Messages a screen may have waiting before it is closed: it is one person's touches, not a stream. */
const QUEUED_MAX = 16;

/** WebSocket close codes: refused, as the bridge's own tabs are; the owner went away; the screen sent nonsense. */
const CLOSE_REFUSED = 4401;
const CLOSE_OWNER_GONE = 1012;
const CLOSE_MALFORMED = 1008;

export function relayDisplayScreen(socket: ScreenSocket, options: DisplayRelayOptions): void {
  const log = options.log ?? (() => undefined);
  let owner: Connection | undefined;
  let dialing: Promise<Connection | undefined> | undefined;
  let attached = false;
  const early: DisplayFrame[] = [];
  let pairTries = 0;
  let requests = 0;
  let closed = false;

  const send = (message: DisplayLanServerMessage) => {
    if (closed) return;
    if (socket.behind() > SCREEN_BUFFER_BYTES) {
      log("a screen on the LAN read too slowly; closed, to attach again");
      end(CLOSE_OWNER_GONE, "too slow");
      return;
    }
    socket.send(JSON.stringify(message));
  };
  const end = (code: number, reason: string) => {
    if (closed) return;
    closed = true;
    clearTimeout(silence);
    clearInterval(check);
    clearInterval(beat);
    socket.close(code, reason);
    owner?.close();
  };
  const refuse = (reason: DisplayLanRefusal, message: string, close: boolean) => {
    send({ type: "refused", reason, message });
    if (close) end(reason === "malformed" ? CLOSE_MALFORMED : CLOSE_REFUSED, reason);
  };
  const silence = setTimeout(() => {
    if (!attached) end(CLOSE_REFUSED, "no hello");
  }, options.helloMs ?? HELLO_MS);
  silence.unref();
  // A screen the owner let go (removed, or attached again elsewhere) is closed, so it does not keep its place.
  const check = setInterval(() => {
    if (!attached || closed) return;
    queue = queue.then(async () => {
      if (closed) return;
      const answer = await ask({ action: "held" });
      if (answer?.ok === true && !(answer.result as Extract<DisplayResult, { action: "held" }>).held)
        refuse("unpaired", "this screen was let go", true);
    });
  }, options.checkMs ?? CHECK_MS);
  check.unref();
  // A beat while attached, a few to each liveness time: a screen that hears none knows it lost the owner (rule 6).
  const beat = setInterval(() => {
    if (attached) send({ type: "beat" });
  }, options.beatMs ?? BEAT_MS);
  beat.unref();

  const ownerConnection = async (): Promise<Connection | undefined> => {
    if (owner !== undefined && !owner.closed) return owner;
    dialing ??= options.dial().then((connection) => {
      dialing = undefined;
      if (connection === undefined) return undefined;
      if (closed) {
        connection.close();
        return undefined;
      }
      owner = connection;
      connection.onClose(() => end(CLOSE_OWNER_GONE, "the owner went away"));
      // The owner sends a screen's frames only once it attached it; the scene it sends as it attaches can come before
      // the answer is read, so it waits for the screen to be told it is attached.
      connection.onEvent(({ event }) => {
        const frame = displayFrameOfEvent(event);
        if (frame === undefined) return;
        if (attached) send(frame);
        else early.push(frame);
      });
      return connection;
    });
    return await dialing;
  };
  const ask = async (payload: unknown) => {
    const connection = await ownerConnection();
    if (connection === undefined) return undefined;
    requests += 1;
    return await connection.request("display", payload, `display-${String(requests)}`);
  };

  const take = async (message: DisplayLanClientMessage) => {
    if (closed) return;
    switch (message.type) {
      case "pair": {
        pairTries += 1;
        const answer = await ask({ action: "redeem", code: message.code });
        if (answer === undefined) return refuse("unavailable", "the owner is not running", true);
        if (!answer.ok) return refuse("bad-code", "that code is not one waiting", pairTries >= PAIR_TRIES_PER_SOCKET);
        const redeemed = answer.result as Extract<DisplayResult, { action: "redeem" }>;
        log(`a screen on the LAN paired as ${redeemed.name}`);
        return send({ type: "paired", name: redeemed.name, token: redeemed.token });
      }
      case "hello": {
        const answer = await ask({ action: "attach", token: message.token, capabilities: message.capabilities });
        if (answer === undefined) return refuse("unavailable", "the owner is not running", true);
        if (!answer.ok) {
          const code = answer.error?.code;
          if (code === "NOT_AUTHORIZED") return refuse("unpaired", "this screen is not paired: pair it again", true);
          if (code === "UNAVAILABLE") return refuse("full", answer.error?.message ?? "the owner holds as many screens as it may", true);
          return refuse("unavailable", answer.error?.message ?? "the owner did not take this screen", true);
        }
        const done = answer.result as Extract<DisplayResult, { action: "attach" }>;
        attached = true;
        clearTimeout(silence);
        log(`screen ${done.name} attached from the LAN`);
        send({ type: "attached", name: done.name });
        for (const frame of early.splice(0)) send(frame);
        return;
      }
      case "input": {
        if (!attached) return refuse("unpaired", "a screen attaches before it sends input", true);
        const answer = await ask({ action: "input", input: message.input });
        if (answer === undefined) return refuse("unavailable", "the owner is not running", true);
        if (!answer.ok) {
          // Removed, or paired again elsewhere: it is no longer this screen's to answer.
          if (answer.error?.code === "NOT_AUTHORIZED") return refuse("unpaired", "this screen is no longer paired", true);
          return send({ type: "answer", inputId: message.input.inputId, accepted: false, reason: answer.error?.message ?? "refused" });
        }
        const result = answer.result as Extract<DisplayResult, { action: "input" }>;
        return send({
          type: "answer",
          inputId: message.input.inputId,
          accepted: result.accepted,
          ...(result.accepted ? {} : { reason: result.reason }),
        });
      }
    }
  };

  // One message at a time, in order: an input never overtakes the hello it follows.
  let queue = Promise.resolve();
  let queued = 0;
  socket.onFrame((text) => {
    if (closed) return;
    let parsed: ReturnType<typeof DisplayLanClientMessageSchema.safeParse>;
    try {
      parsed = DisplayLanClientMessageSchema.safeParse(text === undefined ? undefined : JSON.parse(text));
    } catch {
      parsed = DisplayLanClientMessageSchema.safeParse(undefined);
    }
    if (!parsed.success) {
      refuse("malformed", "a screen sends JSON: pair, hello or input", true);
      return;
    }
    const message = parsed.data;
    if (queued >= QUEUED_MAX) {
      refuse("malformed", "too many messages at once", true);
      return;
    }
    queued += 1;
    queue = queue
      .then(() => take(message))
      .catch((error: unknown) => {
        log(`a screen's message failed: ${errorMessage(error)}`);
        end(CLOSE_OWNER_GONE, "failed");
      })
      .finally(() => {
        queued -= 1;
      });
  });
  socket.onClose(() => {
    closed = true;
    clearTimeout(silence);
    clearInterval(check);
    clearInterval(beat);
    owner?.close();
  });
}
