import { JOIN_ENDPOINTS, JOIN_LINE_MAX, TaviError } from "@tavi/contracts";
import type { UnitCarrier } from "@tavi/joining";

import type { SerialLine } from "../device/serial-line.js";

/** A small board takes seconds over its half of the key exchange. */
const ANSWER_MS = 30_000;
/** A board that restarts as its port is opened hears nothing for a moment, so the first question is asked again. */
const ASK_AGAIN_MS = 1_000;
/** How soon a line the port did not take is tried again. */
const WRITE_AGAIN_MS = 20;

const ANSWER = /join (\d{1,9}) (?:(no)|ok ([A-Za-z0-9+/]+={0,2}|-))$/;

/**
 * Asks a unit over the console on its cable, a line for each question and a line for its answer:
 *
 *     join <number> <endpoint> <base64, or - for nothing>
 *     join <number> ok <base64, or ->          join <number> no
 *
 * Whatever else the console says, as its log, is passed over, even at the start of an answer's own line. Espressif's
 * console carrier is not used: it reads lines of 256 bytes, and one half of the key exchange is longer.
 */
export function openConsoleCarrier(line: SerialLine, answerMs = ANSWER_MS): UnitCarrier {
  let number = 0;
  let heard = "";
  let gone = false;
  let waiting: { readonly number: number; readonly settle: (answer: Buffer | "refused" | TaviError) => void } | undefined;

  line.onData((chunk) => {
    const lines = (heard + chunk).split(/\r?\n|\r/);
    // The end of a line too long to be an answer is not one either: its start, which would say so, is gone.
    heard = (lines.pop() as string).slice(-JOIN_LINE_MAX);
    for (const said of lines) {
      const answer = ANSWER.exec(said);
      if (answer === null || Number(answer[1]) !== waiting?.number) continue;
      waiting.settle(answer[2] === "no" ? "refused" : Buffer.from(answer[3] === "-" ? "" : (answer[3] as string), "base64"));
    }
  });
  line.onClose(() => {
    gone = true;
    waiting?.settle(new TaviError("UNAVAILABLE", "the unit was unplugged"));
  });

  return {
    ask: (endpoint, body) =>
      new Promise((resolve, reject) => {
        if (gone) {
          reject(new TaviError("UNAVAILABLE", "the unit was unplugged"));
          return;
        }
        if (waiting !== undefined) {
          reject(new TaviError("CONFLICT", "the unit is still at the question before"));
          return;
        }
        number += 1;
        const text = `join ${String(number)} ${endpoint} ${body.length === 0 ? "-" : Buffer.from(body).toString("base64")}`;
        if (text.length > JOIN_LINE_MAX) {
          reject(new TaviError("INVALID_INPUT", "too much for one line of the unit's console"));
          return;
        }
        let again: NodeJS.Timeout | undefined;
        const write = (): void => {
          again = undefined;
          const taken = line.write(`${text}\n`);
          if (gone) return;
          if (!taken) again = setTimeout(write, WRITE_AGAIN_MS);
          // Said twice, only this one changes nothing: the rest are counted.
          else if (endpoint === JOIN_ENDPOINTS.about) again = setTimeout(write, ASK_AGAIN_MS);
        };
        const settle = (answer: Buffer | "refused" | TaviError): void => {
          waiting = undefined;
          clearTimeout(again);
          clearTimeout(late);
          if (answer instanceof TaviError) reject(answer);
          else resolve(answer);
        };
        const late = setTimeout(() => settle(new TaviError("UNAVAILABLE", "the unit did not answer")), answerMs);
        waiting = { number, settle };
        write();
      }),
    close: () => line.destroy(),
  };
}
