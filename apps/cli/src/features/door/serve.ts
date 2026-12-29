import { generateKeyPairSync } from "node:crypto";

import type { Connection } from "@tavi/client/node";
import {
  DoorAdmissionSchema,
  DoorAskedSchema,
  DoorRevealedSchema,
  DoorCertificateSchema,
  DoorStateSchema,
  DoorToldSchema,
  DoorUnitManifestSchema,
  DoorWatchResultSchema,
  type DoorPayload,
  type DoorState,
  DEFAULT_CABLE_BAUD,
  DISPLAY_MAX_SINKS,
} from "@tavi/contracts";
import { errorMessage } from "@tavi/contracts/util";
import { prefixedId } from "@tavi/node-kit";
import type { z } from "zod";

import { EXIT } from "../../cli/exit.js";
import { followOwner } from "../../server/follow-owner.js";
import { relayDisplayScreen, type ScreenSocket } from "../../server/display-relay.js";
import { discoveryDialer, type OwnerDialer } from "../../server/owner-dialer.js";
import { every, startServiceOutputTrim } from "../../server/service-output.js";
import type { Announce } from "../../shared/announcer.js";
import { onInterrupt } from "../../shared/interrupt.js";
import { connectToDevice } from "../device/endpoint-client.js";
import { openDoorAnnouncer, placeToSay } from "./announce.js";
import { openBoards } from "./boards.js";
import { openDoorCables, type DoorCablesOptions } from "./cables.js";
import { openDoorListener, type DoorTls } from "./listener.js";
import type { LinkTimes } from "./pulse.js";
import { limitDials, limitScreens, type ScreenOf } from "./screen-tunnel.js";
import { timersIn } from "./timers-file.js";
import { openRooms } from "./rooms.js";
import { type DoorSpeechOptions, keepDoorSpeech } from "./speech.js";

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
  /** Opens a serial port. */
  readonly openLine?: DoorCablesOptions["open"];
  readonly speech?: Partial<DoorSpeechOptions & { readonly lookMs: number }>;
  /** Says on the network where the door is. */
  readonly announce?: Announce;
  readonly helloMs?: number;
  readonly retryMs?: number;
  readonly ownerAwayMs?: number;
  readonly env?: NodeJS.ProcessEnv;
}

/**
 * `tavi door serve`: a client of the owner that listens where the owner says, while it says so. It waits for an owner
 * that is not there, whoever starts it, and reads nothing of the data directory but where that owner is found, what it
 * recorded that its children may not read, what `speech/` says of the models, and when each device's timers run out, which
 * is all it writes there.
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
    onConnection: (connection) => boards.take(connection),
    log,
    times: hooks.times,
  });
  const cables = openDoorCables({
    take: (connection, cable) => boards.take(connection, cable),
    log,
    open: hooks.openLine,
    times: hooks.times,
  });
  const announcer = openDoorAnnouncer(log, hooks.announce);
  // Beside what listens and never in its way: boards are served while its models load, and without it.
  const ended = new AbortController();
  const speech = keepDoorSpeech({ dataDirectory, log, stopped: ended.signal, ...hooks.speech, onChange: () => rooms.speechChanged() });
  // Made anew with each start and kept nowhere: only its public half leaves this process.
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const key = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const publicKeyDer = publicKey.export({ type: "spki", format: "der" }).toString("base64");

  let owner: Connection | undefined;
  /** Set as it stops, for a look still under way: what that opens later nobody would close. */
  let stopping = false;
  /** When the certificate shown now runs out; none shown yet, or another owner that may have another root, is long ago. */
  let expiresAt = 0;
  /** What the owner last said units know this server by, and the root the certificate shown is under. */
  let known: NonNullable<DoorState["reach"]>["known"];
  let shownRoot: string | undefined;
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
  const dialPaired = limitDials(dial, DISPLAY_MAX_SINKS);
  const relayScreen = (screen: ScreenSocket, { folder, part }: ScreenOf): void =>
    relayDisplayScreen(screen, {
      dial: dialPaired,
      carriedBy: { part, dial: async () => await connectToDevice(folder, "display").catch(() => undefined) },
      log: (line) => log(`door: ${line}`),
    });
  /** By the device's folder: each has as many places as one owner's device does. */
  const relays = new Map<string, typeof relayScreen>();
  const rooms = openRooms({
    connect: connectToDevice,
    speech: speech.now,
    timersOf: (folder) => timersIn(folder, log),
    log,
    retryMs: hooks.retryMs,
    times: hooks.times,
    // Each on a connection of its own: to the owner it is its device's, or one more screen on the network.
    relayScreen: (screen, of) => {
      const relay = relays.get(of.folder) ?? limitScreens(relayScreen, DISPLAY_MAX_SINKS);
      relays.set(of.folder, relay);
      relay(screen, of);
    },
    onCarried: (connection, port) => boards.take(connection, { port, baud: DEFAULT_CABLE_BAUD }),
    onHealth: (deviceId, part, health) => {
      // Said again in a minute, so one the owner did not hear is no loss.
      if (owner !== undefined) void ask(owner, { action: "health", deviceId, part, health }, DoorToldSchema).catch(() => undefined);
    },
  });
  const boards = openBoards({
    rooms,
    ask: async (payload) => {
      if (owner === undefined) throw new Error("the owner is away");
      return await ask(owner, payload, DoorAdmissionSchema);
    },
    asked: async (unit) => {
      if (owner === undefined) throw new Error("the owner is away");
      return await ask(owner, { action: "asks", ...unit }, DoorAskedSchema);
    },
    reveals: async (value) => {
      if (owner === undefined) throw new Error("the owner is away");
      return await ask(owner, { action: "reveal", ...value }, DoorRevealedSchema);
    },
    describe: async (payload) => {
      if (owner === undefined) throw new Error("the owner is away");
      return (await ask(owner, { action: "unit-manifest", ...payload }, DoorUnitManifestSchema)).want;
    },
    nextRoot: () => known?.next,
    trusts: async (tokenSha256, root) => {
      if (owner === undefined) throw new Error("the owner is away");
      return await ask(owner, { action: "trusts", tokenSha256, root }, DoorToldSchema);
    },
    left: async (tokenSha256) => {
      if (owner === undefined) throw new Error("the owner is away");
      return await ask(owner, { action: "left", tokenSha256 }, DoorToldSchema);
    },
    log,
    helloMs: hooks.helloMs,
  });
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
  const act = async ({ revision, reach, cables: plugged, devices, controllers }: DoorState): Promise<boolean> => {
    const connection = owner;
    if (connection === undefined) return false;
    // First, and whatever fails or waits after it: one whose check failed is no longer the owner's to move.
    rooms.controllers(controllers);
    let missed: readonly string[] = [];
    // A board on a cable is not on the network, and is there whether the door is on or not.
    if (!stopping) cables.follow(plugged);
    known = reach?.known;
    if (reach === undefined) listener.stop();
    else {
      if (expiresAt - Date.now() < RENEW_MS || (known !== undefined && known.root !== shownRoot)) {
        const signed = await ask(connection, { action: "certificate", publicKey: publicKeyDer }, DoorCertificateSchema);
        const tls: DoorTls = { key, certificate: signed.certificate };
        listener.present(tls);
        expiresAt = Date.parse(signed.expiresAt);
        // A unit forgets the root before this one once it is here under it.
        if (known !== undefined && shownRoot !== undefined && known.root !== shownRoot) boards.redial();
        shownRoot = known?.root;
      }
      if (stopping) return true;
      missed = await listener.listen(reach.port, reach.addresses);
    }
    await boards.check();
    rooms.keep(devices);
    const addresses = reach?.addresses.filter((address) => !missed.includes(address)) ?? [];
    const unknown = reach !== undefined && known === undefined;
    if (!unknown) announcer.say(placeToSay(reach, missed));
    await connection.request("door", { action: "serving", revision, addresses }, prefixedId("door"));
    // The root could not be read just now, and it may be another than the one shown.
    return missed.length === 0 && !unknown;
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
    away: async () => {
      listener.stop();
      announcer.say(undefined);
      cables.follow([]);
    },
    retryMs: hooks.retryMs,
    ownerAwayMs: hooks.ownerAwayMs,
  });
  // A certificate is renewed though nothing else changes for a year; and with no owner, no socket keeps the process.
  const daily = setInterval(() => follower.look(), RENEW_MS / 30);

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
    cables.follow([]);
    rooms.close();
    await Promise.all([announcer.close(), speech.close()]);
  }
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
