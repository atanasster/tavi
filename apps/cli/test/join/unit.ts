import { createServer, type RequestListener } from "node:http";

import type { JoinEndpoint } from "@tavi/contracts";
import type { UnitCarrier } from "@tavi/joining";

import type { Unit } from "../../../../packages/joining/test/unit.js";
import type { SerialLine } from "../../src/features/device/serial-line.js";
import { openConsoleCarrier } from "../../src/features/join/console-carrier.js";
import { openHttpCarrier } from "../../src/features/join/http-carrier.js";

export { CODE, proved, simulatedUnit, TICKET, WRONG, type Unit } from "../../../../packages/joining/test/unit.js";

const closing: (() => void)[] = [];
/** Ends the servers a test opened. */
export const closeAll = (): void => {
  for (const close of closing.splice(0)) close();
};

export async function served(listener: RequestListener, answerMs?: number): Promise<{ carrier: UnitCarrier; at: string }> {
  const server = createServer(listener);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const carrier = openHttpCarrier("127.0.0.1", (server.address() as { port: number }).port, answerMs);
  closing.push(() => {
    carrier.close();
    server.closeAllConnections();
    server.close();
  });
  return { carrier, at: `127.0.0.1:${String((server.address() as { port: number }).port)}` };
}
/** The unit on the network, as Espressif's HTTP carrier serves one: a session is known by its cookie. */
export async function onNetwork(unit: Unit, hold = false): Promise<{ carrier: UnitCarrier; at: string; cookies: (string | undefined)[] }> {
  const cookies: (string | undefined)[] = [];
  const { carrier, at } = await served(
    (request, response) => {
      const parts: Buffer[] = [];
      request.on("data", (part: Buffer) => parts.push(part));
      request.on("end", () => {
        if (hold) return;
        cookies.push(request.headers.cookie);
        const answer = unit.answer((request.url ?? "").slice(1) as JoinEndpoint, Buffer.concat(parts));
        // It says no by hanging up.
        if (answer === "refused") return void request.socket.destroy();
        if (request.headers.cookie === undefined) response.setHeader("set-cookie", "session=4711; HttpOnly");
        response.end(answer);
      });
    },
    hold ? 50 : undefined,
  );
  return { carrier, at, cookies };
}

/** The unit on a cable: its console logs as it goes, and `misses` says how many lines it hears nothing of at first. */
export function onCable(unit: Unit, misses = 0, answerMs = 3_000) {
  let say = (_text: string): void => undefined;
  let unplug = (): void => undefined;
  const lines: string[] = [];
  const line: SerialLine = {
    write: (text) => {
      lines.push(text);
      if (lines.length <= misses) return lines.length > 1;
      const [, number, endpoint, body] = /^join (\d+) (\S+) (\S+)\n$/.exec(text) ?? [];
      const answer = unit.answer(endpoint as JoinEndpoint, Buffer.from(body === "-" ? "" : (body ?? ""), "base64"));
      const said = answer === "refused" ? "no" : `ok ${answer.length === 0 ? "-" : answer.toString("base64")}`;
      // In pieces, with the log before it and an answer to nothing.
      queueMicrotask(() => {
        for (const part of [`I (12) wifi: up\r\njoin 999 ok AAAA\r\nI (13) hea`, `join ${String(number)} ${said}`, "\r", "\n"]) say(part);
      });
      return true;
    },
    onData: (listener) => (say = listener),
    onClose: (listener) => (unplug = listener),
    destroy: () => unplug(),
  };
  return { line, carrier: openConsoleCarrier(line, answerMs), lines, unplug: () => unplug() };
}
