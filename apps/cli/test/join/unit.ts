import { createServer, type RequestListener } from "node:http";

import { JOIN_ENDPOINTS, JOIN_USER, type JoinEndpoint } from "@tavi/contracts";

import {
  JOIN_UNIT,
  NETWORK_MESSAGES,
  unitHalf,
  verifierOf,
  type Sealer,
} from "../../../../packages/contracts/test/fixtures/join-vectors.mjs";

import type { SerialLine } from "../../src/features/device/serial-line.js";
import { openConsoleCarrier } from "../../src/features/join/console-carrier.js";
import { openHttpCarrier } from "../../src/features/join/http-carrier.js";
import type { UnitCarrier } from "../../src/features/join/session.js";

const SALT = Buffer.alloc(16, 7);
export const CODE = "48151623";
const VERIFIER = verifierOf({ user: JOIN_USER, code: CODE, salt: SALT });

/** A unit as its firmware is to behave, whatever carries what is said to it. */
export function simulatedUnit() {
  const unit = {
    /** What it says before anything is proved, beside its own session's facts. */
    about: { prov: { ver: "v1.1", sec_ver: 2, sec_patch_ver: 1, cap: ["wifi_scan"] }, tavi: JOIN_UNIT } as object,
    inside: JOIN_UNIT as object,
    /** It begins no session. */
    shut: false,
    kept: { type: "kept" } as object,
    given: undefined as unknown,
    network: ["connecting", "connected"] as (keyof typeof NETWORK_MESSAGES)[],
    /** Answers its questions about networks with this, whatever they are. */
    odd: undefined as Buffer | undefined,
    /** It did not get on a network, and takes no other until it is made ready. */
    failed: false,
    /** What it answers when it is asked for a new code; nothing, it refuses. */
    label: undefined as object | undefined,
    /** What it was told of networks, unsealed. */
    heard: [] as string[],
    asked: [] as string[],
  };
  let half: ReturnType<typeof unitHalf> | undefined;
  let session: Sealer | undefined;
  const inSession = (endpoint: string, said: Buffer): Buffer | "refused" => {
    if (endpoint === JOIN_ENDPOINTS.join) {
      const message = JSON.parse(said.toString("utf8")) as { readonly type: string };
      if (message.type === "who") return Buffer.from(JSON.stringify(unit.inside));
      unit.given = message;
      return Buffer.from(JSON.stringify(unit.kept));
    }
    const name = (Object.keys(NETWORK_MESSAGES) as (keyof typeof NETWORK_MESSAGES)[]).find((one) =>
      NETWORK_MESSAGES[one].command.equals(said),
    );
    if (name === undefined) return "refused";
    unit.heard.push(name);
    if (name === "given" && unit.failed) return "refused";
    if (name === "ready") unit.failed = false;
    if (name !== "connecting") return NETWORK_MESSAGES[name].response;
    const now = unit.network.shift() ?? "connecting";
    unit.failed = now === "wrongPassword" || now === "notFound";
    return unit.odd ?? NETWORK_MESSAGES[now].response;
  };
  const answer = (endpoint: JoinEndpoint, body: Buffer): Buffer | "refused" => {
    unit.asked.push(endpoint);
    if (endpoint === JOIN_ENDPOINTS.about) return Buffer.from(JSON.stringify(unit.about));
    if (endpoint === JOIN_ENDPOINTS.label) return unit.label === undefined ? "refused" : Buffer.from(JSON.stringify(unit.label));
    if (endpoint !== JOIN_ENDPOINTS.session) {
      if (session === undefined) return "refused";
      const answered = inSession(endpoint, session.open(body));
      return answered === "refused" ? answered : session.seal(answered);
    }
    if (unit.shut) return "refused";
    // The first of the two commands is the longer: it holds a public number.
    if (body.length > 300)
      half = unitHalf({
        salt: SALT,
        verifier: VERIFIER,
        secret: Buffer.alloc(32, 9),
        nonce: Buffer.from("0102030405060708" + "00000001", "hex"),
      });
    const said = half?.answer(body);
    session = body.length > 300 || said === undefined ? undefined : half?.seal();
    return said ?? "refused";
  };
  return Object.assign(unit, { answer });
}

export type Unit = ReturnType<typeof simulatedUnit>;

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
