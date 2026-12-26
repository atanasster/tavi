import { LINK_TUNNEL_MAX_BYTES, utf8Bytes, type LinkServerMessage } from "@tavi/contracts";

import type { ScreenSocket } from "../../server/display-relay.js";
import { allowance } from "./allowance.js";

/** One that is let go says hello again at its next frame: so many times at once, and then one each so often. */
const OPENS_BURST = 5;
const OPEN_EVERY_MS = 2_000;

/** Whose screen a board carries: its device's folder, and which of the device's boards it is. */
export interface ScreenOf {
  readonly folder: string;
  readonly part: string;
}

/** Dials for at most `most` screens at a time: for one more it answers `full`. */
export function limitDials<Owner extends { readonly onClose: (listener: () => void) => unknown }>(
  dial: () => Promise<Owner | undefined>,
  most: number,
): () => Promise<Owner | "full" | undefined> {
  let open = 0;
  return async () => {
    if (open >= most) return "full";
    open += 1;
    const over = (): void => void (open -= 1);
    const owner = await dial().catch(() => undefined);
    if (owner === undefined) over();
    else owner.onClose(over);
    return owner;
  };
}

/** Relays at most `most` screens at a time, each of which is one of the owner's few connections: one more is let go. */
export function limitScreens<Args extends readonly unknown[]>(
  relay: (screen: ScreenSocket, ...args: Args) => void,
  most: number,
): (screen: ScreenSocket, ...args: Args) => void {
  let open = 0;
  return (screen, ...args) => {
    if (open >= most) return screen.close(4_401, "full");
    open += 1;
    let counted = true;
    const over = (): void => {
      if (counted) open -= 1;
      counted = false;
    };
    relay(
      {
        ...screen,
        close: (code, reason) => {
          over();
          screen.close(code, reason);
        },
        onClose: (listener) =>
          screen.onClose(() => {
            over();
            listener();
          }),
      },
      ...args,
    );
  };
}

/** Whether a frame begins a screen's time with the owner. One that is late of the time before would have it refused, as if it were not paired. */
function begins(text: string): boolean {
  try {
    const { type } = JSON.parse(text) as { readonly type?: unknown };
    return type === "hello" || type === "pair";
  } catch {
    return false;
  }
}

export interface ScreenTunnelOptions {
  /** What its board calls the screen. */
  readonly id: string;
  readonly send: (message: LinkServerMessage) => boolean;
  /** Relays a screen to the owner: as the one its board was approved with, or by the code it was paired with and then its token. */
  readonly relay: (screen: ScreenSocket) => void;
  readonly log: (line: string) => void;
  /** How long one that may not come to the owner now waits to be told so: it may say hello again at once. */
  readonly againMs?: number | undefined;
}

/**
 * A screen whose frames a board carries. To the owner it is a screen of the board's device, where that was approved with
 * one, or any paired screen on the network: with no approval card and nothing private either way, since that its board is
 * let in says nothing of who may see what is on it. The door reads of its frames only
 * whether one begins its time with the owner.
 */
export interface ScreenTunnel {
  readonly line: (text: string) => void;
  /** Its board is gone. */
  readonly close: () => void;
}

export function openScreenTunnel({ id, send, relay, log, againMs = OPEN_EVERY_MS }: ScreenTunnelOptions): ScreenTunnel {
  let screen: { readonly frame: (text: string) => void; readonly gone: () => void } | undefined;
  let telling: NodeJS.Timeout | undefined;
  const mayOpen = allowance(OPENS_BURST, OPEN_EVERY_MS, () => performance.now());
  /** Opened by a screen's hello or its code, and again by its next once the owner let go of it. */
  const open = (): typeof screen => {
    if (!mayOpen()) return undefined;
    let frame = (_text: string): void => undefined;
    let gone = (): void => undefined;
    const over = (): void => {
      if (screen !== mine) return;
      screen = undefined;
      send({ type: "closed", id });
    };
    const mine = { frame: (text: string) => frame(text), gone: () => gone() };
    screen = mine;
    relay({
      send: (text) => {
        if (screen !== mine) return;
        if (utf8Bytes(text) <= LINK_TUNNEL_MAX_BYTES) return void send({ type: "line", id, text });
        log(`door: a frame for the screen ${id} is longer than the link takes; it is let go, to attach again`);
        over();
        gone();
      },
      close: over,
      // A board that does not read is let go with all it carries.
      behind: () => 0,
      onFrame: (listener) => (frame = listener),
      onClose: (listener) => (gone = listener),
    });
    return mine;
  };
  return {
    line: (text) => {
      const to = screen ?? (begins(text) ? open() : undefined);
      if (to !== undefined) return to.frame(text);
      telling ??= setTimeout(() => {
        telling = undefined;
        if (screen === undefined) send({ type: "closed", id });
      }, againMs);
      telling.unref();
    },
    close: () => {
      clearTimeout(telling);
      const last = screen;
      screen = undefined;
      last?.gone();
    },
  };
}
