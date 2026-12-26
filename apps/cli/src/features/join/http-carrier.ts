import { request } from "node:http";

import { hostAndPort, keyedError, TaviError } from "@tavi/contracts";
import type { UnitCarrier } from "@tavi/joining";

/** A small board takes seconds over its half of the key exchange. */
const ANSWER_MS = 30_000;
/** More than any answer: a full page of networks, or what a unit says of itself. */
const ANSWER_MAX_BYTES = 16 * 1_024;

/**
 * Asks a unit over HTTP, as Espressif's own tools do: a POST to the endpoint's name, on the network it is on or on its
 * own access point. There is no TLS, and need not be: all but the first question is inside the session the code keys.
 */
export function openHttpCarrier(host: string, port = 80, answerMs = ANSWER_MS): UnitCarrier {
  /** The unit's name for the session, said back to it: each question comes on a connection of its own. */
  let cookie: string | undefined;
  const ended = new AbortController();
  return {
    ask: (endpoint, body) =>
      new Promise((resolve, reject) => {
        const failed = (error: unknown): void =>
          reject(
            error instanceof TaviError
              ? error
              : keyedError("UNAVAILABLE", "error.join.noAnswer", { at: hostAndPort(host, port) }, { cause: error }),
          );
        const asked = request(
          {
            // One left open could be closed by the unit just as it is used again, which would look like a refusal.
            agent: false,
            host,
            port,
            path: `/${endpoint}`,
            method: "POST",
            // One time for the whole of it: an answer that trickles in is none.
            signal: AbortSignal.any([ended.signal, AbortSignal.timeout(answerMs)]),
            headers: {
              "content-type": "application/x-www-form-urlencoded",
              accept: "text/plain",
              "content-length": body.length,
              ...(cookie === undefined ? {} : { cookie }),
            },
          },
          (answer) => {
            const parts: Buffer[] = [];
            let bytes = 0;
            answer.on("data", (part: Buffer) => {
              bytes += part.length;
              if (bytes > ANSWER_MAX_BYTES) answer.destroy(keyedError("INVALID_INPUT", "error.join.notUnit"));
              else parts.push(part);
            });
            answer.on("error", failed);
            answer.on("end", () => {
              cookie = answer.headers["set-cookie"]?.[0]?.split(";")[0] ?? cookie;
              resolve(answer.statusCode === 200 ? Buffer.concat(parts) : "refused");
            });
          },
        );
        asked.on("error", (error: NodeJS.ErrnoException) => {
          // Espressif's server says no by hanging up on the question.
          if (asked.writableFinished && error.code === "ECONNRESET") resolve("refused");
          else failed(error);
        });
        asked.end(body);
      }),
    close: () => ended.abort(),
  };
}
