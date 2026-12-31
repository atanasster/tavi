import { errorMessage } from "@tavi/contracts/util";

import { recordOf } from "./record.js";

/** One connection to a Home Assistant's WebSocket API: who is let in, what is asked and answered, and what it goes on to tell. */

/** The largest message that is read: the states of a big home are some megabytes. */
export const MAX_MESSAGE_BYTES = 32 * 1024 * 1024;
const LET_IN_MS = 20_000;
const ANSWERS_MS = 30_000;

/** What is needed of a WebSocket: the browser's API, which Node has. */
export interface SocketLike {
  onopen: ((event: unknown) => void) | null;
  onmessage: ((event: { readonly data: unknown }) => void) | null;
  onclose: ((event: unknown) => void) | null;
  onerror: ((event: unknown) => void) | null;
  send(data: string): void;
  close(): void;
}
export const defaultConnect = (url: string): SocketLike => new WebSocket(url) as unknown as SocketLike;

/** `url`'s WebSocket endpoint: `ws` for `http`, `wss` for `https`, and `/api/websocket` under its path. */
export function homeAssistantSocketUrl(url: string): string {
  const parsed = new URL(url);
  return `${parsed.protocol === "https:" ? "wss:" : "ws:"}//${parsed.host}${parsed.pathname.replace(/\/+$/, "")}/api/websocket`;
}

/** It was asked, and said no. */
export class HomeAssistantRefused extends Error {}
/** Its key opens nothing there any more. */
export class HomeAssistantSignedOut extends Error {}

type Fields = Readonly<Record<string, unknown>>;
export interface HomeAssistantWire {
  /** Asks one thing, and answers what came back; refused with `HomeAssistantRefused` where it said no. */
  ask(type: string, fields?: Fields, withinMs?: number): Promise<unknown>;
  /** The same of what goes on to tell: `onEvent` until what is answered is called. */
  follow(type: string, fields: Fields, onEvent: (event: Fields) => void): Promise<() => void>;
  /** Why it is over, once it is. */
  readonly ended: Promise<string>;
  close(): void;
}

interface Asked {
  readonly answers: (value: unknown) => void;
  readonly refuses: (error: Error) => void;
  readonly timer: ReturnType<typeof setTimeout>;
}

export async function openHomeAssistant(
  url: string,
  token: string,
  connect: (url: string) => SocketLike = defaultConnect,
): Promise<HomeAssistantWire> {
  const { promise: letIn, resolve: isIn, reject: isNotIn } = Promise.withResolvers<void>();
  const { promise: ended, resolve: ends } = Promise.withResolvers<string>();
  const asked = new Map<number, Asked>();
  const followed = new Map<number, (event: Fields) => void>();
  const socket = connect(homeAssistantSocketUrl(url));
  let last = 0;
  let why: string | undefined;
  const end = (reason: string, error = new Error(reason)): void => {
    if (why !== undefined) return;
    why = reason;
    clearTimeout(late);
    for (const { refuses, timer } of asked.values()) {
      clearTimeout(timer);
      refuses(error);
    }
    asked.clear();
    followed.clear();
    isNotIn(error);
    ends(reason);
    try {
      socket.close();
    } catch {
      // Already closed.
    }
  };
  const late = setTimeout(() => end("Home Assistant did not answer"), LET_IN_MS);
  const onMessage = (message: Fields): void => {
    switch (message["type"]) {
      case "auth_required":
        socket.send(JSON.stringify({ type: "auth", access_token: token }));
        return;
      case "auth_ok":
        clearTimeout(late);
        isIn();
        return;
      case "auth_invalid":
        end("Home Assistant lets Tavi in no more", new HomeAssistantSignedOut());
        return;
      case "result":
      case "pong": {
        const id = Number(message["id"]);
        const its = asked.get(id);
        if (its === undefined) return;
        asked.delete(id);
        clearTimeout(its.timer);
        if (message["success"] === false) its.refuses(new HomeAssistantRefused(String(recordOf(message["error"])["code"] ?? "refused")));
        else its.answers(message["result"]);
        return;
      }
      case "event":
        followed.get(Number(message["id"]))?.(recordOf(message["event"]));
        return;
      default:
    }
  };
  socket.onmessage = ({ data }) => {
    const text = typeof data === "string" ? data : Buffer.isBuffer(data) ? data.toString("utf8") : undefined;
    if (text === undefined || why !== undefined) return;
    if (Buffer.byteLength(text) > MAX_MESSAGE_BYTES) return end("Home Assistant sent a message larger than 32 MiB");
    let message: unknown;
    try {
      message = JSON.parse(text);
    } catch {
      return;
    }
    onMessage(recordOf(message));
  };
  socket.onerror = () => end("the connection failed");
  socket.onclose = () => end("the connection closed");
  const ask = async (type: string, fields: Fields, withinMs: number, onAsked?: (id: number) => void): Promise<unknown> => {
    if (why !== undefined) throw new Error(why);
    const { promise, resolve: answers, reject: refuses } = Promise.withResolvers<unknown>();
    last += 1;
    const id = last;
    const timer = setTimeout(() => {
      asked.delete(id);
      refuses(new Error(`Home Assistant did not answer ${type}`));
    }, withinMs);
    asked.set(id, { answers, refuses, timer });
    onAsked?.(id);
    try {
      socket.send(JSON.stringify({ ...fields, id, type }));
    } catch (error) {
      end(errorMessage(error));
    }
    return await promise;
  };
  await letIn;
  return {
    ask: async (type, fields = {}, withinMs = ANSWERS_MS) => await ask(type, fields, withinMs),
    follow: async (type, fields, onEvent) => {
      let subscription = 0;
      // What it tells first may come right after its answer.
      const stop = (): void => void followed.delete(subscription);
      try {
        await ask(type, fields, ANSWERS_MS, (id) => {
          subscription = id;
          followed.set(id, onEvent);
        });
      } catch (error) {
        stop();
        throw error;
      }
      return () => {
        stop();
        void ask("unsubscribe_events", { subscription }, ANSWERS_MS).catch(() => undefined);
      };
    },
    ended,
    close: () => end("stopped"),
  };
}
