import { generateKeyPairSync } from "node:crypto";

import type { Connection } from "@tavi/client/node";
import {
  DoorCertificateSchema,
  DoorStateSchema,
  DoorWatchResultSchema,
  type DoorPayload,
  type DoorState,
  type LinkClientMessage,
} from "@tavi/contracts";
import { errorMessage } from "@tavi/contracts/util";
import { prefixedId } from "@tavi/node-kit";
import type { z } from "zod";

import { EXIT } from "../../cli/exit.js";
import { followOwner } from "../../server/follow-owner.js";
import { discoveryDialer, type OwnerDialer } from "../../server/owner-dialer.js";
import { every, startServiceOutputTrim } from "../../server/service-output.js";
import { onInterrupt } from "../../shared/interrupt.js";
import type { LinkConnection, LinkTimes } from "./connection.js";
import { openDoorListener, type DoorTls } from "./listener.js";

/** How long a client has to say who it is, once it is connected. */
const HELLO_MS = 10_000;
/** A certificate that runs out sooner than this is asked for again. */
const RENEW_MS = 30 * 24 * 60 * 60 * 1_000;

export interface DoorIo {
  readonly stderr: (text: string) => void;
}

export interface DoorHooks {
  /** Resolves when the command should stop; the first SIGINT or SIGTERM otherwise. */
  readonly stopped?: Promise<void>;
  readonly dial?: OwnerDialer;
  readonly times?: LinkTimes;
  readonly helloMs?: number;
  readonly retryMs?: number;
  readonly ownerAwayMs?: number;
  readonly env?: NodeJS.ProcessEnv;
}

/**
 * `tavi door serve`: a client of the owner that listens where the owner says, while it says so. It waits for an owner
 * that is not there, whoever starts it, and reads nothing of the data directory but where that owner is found.
 */
export async function runDoor(dataDirectory: string, io: DoorIo, hooks: DoorHooks = {}): Promise<number> {
  const { readRemoteMirror } = await import("@tavi/runtime/owner-attach");
  const mirror = readRemoteMirror(dataDirectory);
  if (mirror !== undefined) {
    io.stderr(`tavi door: the owner of ${dataDirectory} runs on ${mirror.target}; run \`tavi door serve\` there\n`);
    return EXIT.unavailable;
  }
  const log = (line: string): void => io.stderr(`${line}\n`);
  let outdated = (): void => undefined;
  const ownerMoved = new Promise<"outdated">((resolve) => (outdated = () => resolve("outdated")));
  const dial = hooks.dial ?? discoveryDialer(dataDirectory, { as: "door", log, onOtherProtocol: outdated });
  const listener = openDoorListener({
    onConnection: (connection) => turnAway(connection, hooks.helloMs ?? HELLO_MS),
    log,
    times: hooks.times,
  });
  // Made anew with each start and kept nowhere: only its public half leaves this process.
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const key = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const publicKeyDer = publicKey.export({ type: "spki", format: "der" }).toString("base64");

  let owner: Connection | undefined;
  /** Set as it stops, for a look still under way: what that opens later nobody would close. */
  let stopping = false;
  /** When the certificate shown now runs out; none shown yet, or another owner that may have another root, is long ago. */
  let expiresAt = 0;
  let said = "";
  const sayOnce = (line: string): void => {
    if (line !== said) log(line);
    said = line;
  };

  const ask = async <T>(connection: Connection, payload: DoorPayload, schema: z.ZodType<T>): Promise<T> => {
    const answer = await connection.request("door", payload, prefixedId("door"));
    if (!answer.ok) throw new Error(answer.error?.message ?? "the owner did not answer");
    return schema.parse(answer.result);
  };
  const connected = async (): Promise<Connection | undefined> => {
    if (owner !== undefined) return owner;
    const connection = await dial();
    if (connection === undefined) return undefined;
    if (stopping) {
      connection.close();
      return undefined;
    }
    connection.onDoorChanged(() => follower.look());
    connection.onClose(() => {
      if (owner !== connection) return;
      owner = undefined;
      follower.look();
    });
    try {
      await ask(connection, { action: "watch" }, DoorWatchResultSchema);
    } catch (error) {
      connection.close();
      throw error;
    }
    if (stopping) connection.close();
    if (connection.closed) return undefined;
    owner = connection;
    expiresAt = 0;
    return connection;
  };
  const state = async (): Promise<DoorState | undefined> => {
    try {
      const connection = await connected();
      if (connection !== undefined) return await ask(connection, { action: "state" }, DoorStateSchema);
      if (!stopping) sayOnce(`door: waiting for \`tavi serve\` on ${dataDirectory}`);
    } catch (error) {
      if (!stopping) sayOnce(`door: ${errorMessage(error)}; trying again`);
    }
    return undefined;
  };
  const act = async ({ revision, reach }: DoorState): Promise<boolean> => {
    const connection = owner;
    if (connection === undefined) return false;
    let missed: readonly string[] = [];
    if (reach === undefined) listener.stop();
    else {
      if (expiresAt - Date.now() < RENEW_MS) {
        const signed = await ask(connection, { action: "certificate", publicKey: publicKeyDer }, DoorCertificateSchema);
        const tls: DoorTls = { key, certificate: signed.certificate };
        listener.present(tls);
        expiresAt = Date.parse(signed.expiresAt);
      }
      if (stopping) return true;
      missed = await listener.listen(reach.port, reach.addresses);
    }
    const addresses = reach?.addresses.filter((address) => !missed.includes(address)) ?? [];
    await connection.request("door", { action: "serving", revision, addresses }, prefixedId("door"));
    return missed.length === 0;
  };
  const follower = followOwner<DoorState>({
    state,
    act: async (now) => {
      try {
        const done = await act(now);
        // Said again if it fails after this: until then it is one failure, however often it is tried.
        said = "";
        return done;
      } catch (error) {
        if (!stopping) sayOnce(`door: ${errorMessage(error)}; trying again`);
        throw error;
      }
    },
    away: async () => listener.stop(),
    retryMs: hooks.retryMs,
    ownerAwayMs: hooks.ownerAwayMs,
  });
  // A certificate is renewed though nothing else changes for a year; and with no owner, no socket keeps the process.
  const daily = setInterval(() => follower.look(), RENEW_MS / 30);

  const ended = new AbortController();
  startServiceOutputTrim({ env: hooks.env ?? process.env, every }, ended.signal);
  let interrupted = (): void => undefined;
  const signal = new Promise<void>((resolve) => (interrupted = onInterrupt(resolve)));
  try {
    const why = await Promise.race([(hooks.stopped ?? signal).then(() => "stopped" as const), ownerMoved]);
    if (why === "stopped") return EXIT.ok;
    // Tavi was upgraded under it: started again, it runs what is installed now.
    io.stderr("tavi door stopped: `tavi serve` is another version now, and the service manager starts this again\n");
    return EXIT.unavailable;
  } finally {
    stopping = true;
    interrupted();
    ended.abort();
    clearInterval(daily);
    follower.close();
    owner?.close();
    listener.stop();
  }
}

/** Nobody has joined this Tavi yet: whoever dials says who it is, in time, and is told that it is not known. */
function turnAway(connection: LinkConnection, helloMs: number): void {
  const late = setTimeout(() => connection.close(), helloMs);
  const refuse = (error: Parameters<LinkConnection["close"]>[0]): void => {
    clearTimeout(late);
    connection.close(error);
  };
  connection.read({
    message: (message: LinkClientMessage) => {
      // The door pings from the start: whoever answers before it says who it is does as it should.
      if (message.type === "pong") return;
      if (message.type !== "hello") refuse("order");
      else refuse(message.pair === undefined ? "token" : "pair");
    },
    frame: () => refuse("order"),
    refused: refuse,
    closed: () => clearTimeout(late),
  });
}

/** `--windowless`: a Windows logon task's door, started again after any exit but a clean stop or a wrong command line. */
export async function runDoorWindowless(io: DoorIo): Promise<number> {
  if (process.platform !== "win32") {
    io.stderr("tavi door: --windowless is for a Windows logon task (tavi service unit --door --kind task)\n");
    return EXIT.usage;
  }
  const { runWindowless } = await import("../../server/windowless.js");
  return await runWindowless({ argv: process.argv.slice(1), again: (code) => code !== EXIT.usage });
}
