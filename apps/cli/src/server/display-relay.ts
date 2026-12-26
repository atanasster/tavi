import {
  type ClientEvent,
  type DeviceInputResult,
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

/** The connection a screen has to the owner: the owner's own, or that of the device it is a screen of. */
interface ScreenOwner {
  request(
    command: string,
    payload: unknown,
    requestId: string,
  ): Promise<{ readonly ok: boolean; readonly result?: unknown; readonly error?: { readonly code: string; readonly message: string } }>;
  onEvent(listener: (pushed: { readonly event: ClientEvent }) => void): unknown;
  onClose(listener: () => void): unknown;
  close(): void;
}

/** What a screen may be of beside the owner's own device: the one whose board carries it, which it needs no token for. */
interface CarriedBy {
  readonly dial: () => Promise<ScreenOwner | undefined>;
  /** The board that has it. */
  readonly part: string;
}

/**
 * A screen on the LAN, on the web bridge's `/display/socket` (a tablet's page or a Wi-Fi board) or behind a board at the
 * door. It has no session of the bridge's: it is the owner that knows it, by the code it was paired with and then its token. Each screen gets a
 * connection of its own to the owner, over which it redeems its code, attaches, and sends what a person did on it; the
 * frames the owner sends its subscription come back as the same JSON frames a serial line carries. Until it has
 * attached, it is sent nothing but whether it was paired or refused.
 *
 * One that says hello with no token is a screen of the device whose board carries it (`carriedBy`), if that board was
 * approved with one: it attaches at that device's own endpoint, and is that device's from then on.
 */
export interface DisplayRelayOptions {
  /** `full`: whoever brings the screen brings as many to the owner's own device as it may. */
  readonly dial: () => Promise<ScreenOwner | "full" | undefined>;
  readonly carriedBy?: CarriedBy | undefined;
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

/** What a device's own screen is told it is called: its board, as a paired screen's name is written. */
const screenNameOf = (part: string): string =>
  part
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-/u, "") || "screen";

export function relayDisplayScreen(socket: ScreenSocket, options: DisplayRelayOptions): void {
  const log = options.log ?? (() => undefined);
  let owner: ScreenOwner | undefined;
  let dialing: Promise<ScreenOwner | "full" | undefined> | undefined;
  /** Whose screen it is, from its first message on: none, the owner's own device's. */
  let of: CarriedBy | undefined;
  let begun = false;
  /** When the owner last sent the screen of a device a beat, which it does for as long as it holds it. */
  let heardAt = 0;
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
    if (!attached || closed || of !== undefined) return;
    queue = queue.then(async () => {
      if (closed) return;
      const answer = await ask("display", { action: "held" });
      if (answer?.ok === true && !(answer.result as Extract<DisplayResult, { action: "held" }>).held)
        refuse("unpaired", "this screen was let go", true);
    });
  }, options.checkMs ?? CHECK_MS);
  check.unref();
  // A beat while attached, a few to each liveness time: a screen that hears none knows it lost the owner (rule 6).
  // A device's screen is sent the owner's own beats: once they stop, the owner let it go.
  const beat = setInterval(() => {
    if (!attached) return;
    if (of === undefined) send({ type: "beat" });
    else if (performance.now() - heardAt > DISPLAY_LIVENESS_MS) refuse("unpaired", "this screen was let go", true);
  }, options.beatMs ?? BEAT_MS);
  beat.unref();

  const ownerConnection = async (): Promise<ScreenOwner | "full" | undefined> => {
    if (owner !== undefined) return owner;
    dialing ??= (of ?? options).dial().then((connection) => {
      dialing = undefined;
      if (connection === undefined || connection === "full") return connection;
      if (closed) {
        connection.close();
        return undefined;
      }
      owner = connection;
      connection.onClose(() => end(CLOSE_OWNER_GONE, "the owner went away"));
      // The owner sends a screen's frames only once it attached it; the scene it sends as it attaches can come before
      // the answer is read, so it waits for the screen to be told it is attached.
      connection.onEvent(({ event }) => {
        if (event.kind === "display.beat") {
          heardAt = performance.now();
          if (attached) send({ type: "beat" });
          return;
        }
        const frame = displayFrameOfEvent(event);
        if (frame === undefined) return;
        if (attached) send(frame);
        else early.push(frame);
      });
      return connection;
    });
    return await dialing;
  };
  const ask = async (command: "display" | "device", payload: unknown) => {
    const connection = await ownerConnection();
    if (connection === undefined) return undefined;
    if (connection === "full") return { ok: false, error: { code: "UNAVAILABLE", message: "as many screens as may be are here already" } };
    requests += 1;
    return await connection.request(command, payload, `display-${String(requests)}`);
  };
  const isAttached = (name: string): void => {
    attached = true;
    heardAt = performance.now();
    clearTimeout(silence);
    log(`screen ${name} attached ${of === undefined ? "from the LAN" : "as its device's own"}`);
    send({ type: "attached", name });
    for (const frame of early.splice(0)) send(frame);
  };

  const take = async (message: DisplayLanClientMessage) => {
    if (closed) return;
    if (!begun) of = message.type === "hello" && message.token === undefined ? options.carriedBy : undefined;
    begun = true;
    switch (message.type) {
      case "pair": {
        if (of !== undefined) return refuse("malformed", "a device's own screen has no code to pair with", true);
        pairTries += 1;
        const answer = await ask("display", { action: "redeem", code: message.code });
        if (answer === undefined) return refuse("unavailable", "the owner is not running", true);
        if (!answer.ok) return refuse("bad-code", "that code is not one waiting", pairTries >= PAIR_TRIES_PER_SOCKET);
        const redeemed = answer.result as Extract<DisplayResult, { action: "redeem" }>;
        log(`a screen on the LAN paired as ${redeemed.name}`);
        return send({ type: "paired", name: redeemed.name, token: redeemed.token });
      }
      case "hello": {
        const { token, capabilities } = message;
        if ((token === undefined) !== (of !== undefined)) return refuse("unpaired", "this screen is not paired", true);
        const answer = await (of === undefined
          ? ask("display", { action: "attach", token, capabilities })
          : ask("device", { action: "display", part: of.part, capabilities }));
        if (answer === undefined) return refuse("unavailable", "the owner is not running", true);
        if (!answer.ok) {
          const code = answer.error?.code;
          if (code === "NOT_AUTHORIZED")
            return refuse(
              "unpaired",
              of === undefined ? "this screen is not paired: pair it again" : (answer.error?.message ?? "this board has no such screen"),
              true,
            );
          if (code === "UNAVAILABLE") return refuse("full", answer.error?.message ?? "the owner holds as many screens as it may", true);
          return refuse("unavailable", answer.error?.message ?? "the owner did not take this screen", true);
        }
        return isAttached(of === undefined ? (answer.result as Extract<DisplayResult, { action: "attach" }>).name : screenNameOf(of.part));
      }
      case "input": {
        if (!attached) return refuse("unpaired", "a screen attaches before it sends input", true);
        const answer = await ask(of === undefined ? "display" : "device", { action: "input", input: message.input });
        if (answer === undefined) return refuse("unavailable", "the owner is not running", true);
        if (!answer.ok) {
          // Removed, or paired again elsewhere: it is no longer this screen's to answer.
          if (answer.error?.code === "NOT_AUTHORIZED") return refuse("unpaired", "this screen is no longer paired", true);
          return send({ type: "answer", inputId: message.input.inputId, accepted: false, reason: answer.error?.message ?? "refused" });
        }
        const result = answer.result as DeviceInputResult;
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
