import { generateKeyPairSync } from "node:crypto";

import {
  decodeLinkLine,
  encodeLinkLine,
  LINK_DEFAULT_LINE,
  LINK_MAX_LINE,
  LINK_VERSION,
  linkCapabilityName,
  LinkClientWireSchema,
  motionChecksum,
  motionLineReader,
  type BoardCable,
  type LinkErrorCode,
  type LinkRefused,
  type LinkSlot,
} from "@tavi/contracts";
import { sleep } from "@tavi/node-kit";

import type { SerialLine } from "../device/serial-line.js";
import { openBoards, type AskAdmission } from "./boards.js";
import { speakOnCable } from "./cable.js";
import { makeRoot, signDoor, type HouseholdRoot } from "./certificates.js";
import { NOBODY, type LinkConnection, type LinkReader } from "./connection.js";
import { checkClient, checkedDevice, type CheckedDevice, type LinkCheck, type LinkCheckOptions } from "./link-check.js";
import { openDoorListener, type DoorTls } from "./listener.js";

/**
 * Holds a client on the link to `docs/LINK.md`, standing where the door stands: the door's own code lets it in, with this
 * check in the place of the owner. On the network it is first shown a certificate that is not under the root it was given,
 * is let in and judged, has to come back with its token, and has to stay away once that is refused.
 */

export interface CheckLinkOptions extends LinkCheckOptions {
  readonly log: (line: string) => void;
  /** How long it has to dial, at each step. */
  readonly dialMs?: number | undefined;
  /** How long it has to be let in at first, where a person has to set it up for that. */
  readonly setUpMs?: number | undefined;
  /** How long one whose token was refused is watched, to see that it does not dial again. */
  readonly refusedMs?: number | undefined;
  readonly pingMs?: number | undefined;
}

const DIAL_MS = 60_000;
/** Longer than a client may wait between two tries. */
const REFUSED_MS = 70_000;
const PING_MS = 1_000;
const SILENT_MS = 30_000;
const LONG_LINE_MS = 3_000;
/** Pings no other of this connection's goes by. */
const [TOO_LONG, AFTER_IT] = [900_001, 900_002];

const row = (name: string, passed: boolean, detail: string): LinkCheck => ({ name, result: passed ? "pass" : "fail", detail });
const inSeconds = (ms: number): string => `${String(Math.round(ms / 1_000))} s`;

/** A certificate for this start, under `root`. */
function doorUnder(root: HouseholdRoot): DoorTls {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const signed = signDoor(root, publicKey.export({ type: "spki", format: "der" }), new Date());
  if (signed === undefined) throw new Error("the certificate could not be made");
  return { key: privateKey.export({ type: "pkcs8", format: "pem" }).toString(), certificate: signed.certificate };
}

/** One that was let in. */
interface Arrival {
  readonly checked: CheckedDevice;
  readonly connection: LinkConnection;
  readonly slots: readonly LinkSlot[];
  readonly refused: readonly LinkRefused[];
}

/** What became of one that dialled: let in, or refused before that, or its line closed. */
type Opening = Arrival | { readonly refusedFor: LinkErrorCode | "closed" };

/** Things that happen, each waited for once. */
function happenings<T>() {
  const come: T[] = [];
  let wake = (): void => undefined;
  return {
    happened: (one: T): void => {
      come.push(one);
      wake();
    },
    next: async (withinMs: number): Promise<T | undefined> => {
      if (come.length === 0)
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, withinMs);
          wake = () => {
            clearTimeout(timer);
            resolve();
          };
        });
      return come.shift();
    },
  };
}

/** The door's own admission, with `ask` for its owner: each client let in is an arrival. */
function admitting(ask: AskAdmission, log: (line: string) => void) {
  const openings = happenings<Opening>();
  /** What each that is being let in was refused, and who hears it meanwhile. */
  const entering = new Map<LinkConnection, { readonly refused: LinkRefused[]; readonly reader: () => LinkReader }>();
  const boards = openBoards({
    ask,
    // There is nobody here to add it.
    asked: async () => await Promise.reject(new Error("no owner is here")),
    reveals: async () => await Promise.reject(new Error("no owner is here")),
    describe: async () => undefined,
    nextRoot: () => undefined,
    trusts: async () => undefined,
    left: async () => undefined,
    rooms: {
      join: (_device, { connection, slots, device }) => ({
        // As the door does: a microphone is listened to when a button of its board is held.
        refused: slots.flatMap(({ slot, capability }) =>
          capability.cap === "wake" ? [{ slot, id: linkCapabilityName(capability), reason: "later" as const }] : [],
        ),
        reader: NOBODY,
        welcomed: () => {
          const { refused = [], reader: heardBy = () => NOBODY } = entering.get(connection) ?? {};
          entering.delete(connection);
          const door = heardBy();
          // Whoever checks it hears it from now on, and its place is still given back as it goes.
          const read: LinkConnection["read"] = (reader) =>
            connection.read({
              ...reader,
              closed: () => {
                reader.closed();
                door.closed();
              },
            });
          const taken = slots.filter(({ capability }) => capability.cap !== "wake");
          const checked = checkedDevice(device);
          connection.goBy(checked.device);
          openings.happened({ connection: { ...connection, read }, slots: taken, refused, checked });
        },
      }),
    },
    log,
  });
  return {
    openings,
    /** The next that is let in, or why the last that tried was not. One that was refused has `dialMs` more to mend it. */
    next: async (withinMs: number, dialMs = withinMs): Promise<Arrival | { readonly why: string }> => {
      let until = performance.now() + withinMs;
      let refusedFor: LinkErrorCode | undefined;
      for (;;) {
        const opening = await openings.next(Math.max(0, until - performance.now()));
        if (opening === undefined) return { why: refusedFor === undefined ? "" : `: it was refused with ${refusedFor}` };
        if ("connection" in opening) return opening;
        if (opening.refusedFor === "closed") return { why: ": the port closed" };
        if (refusedFor === undefined) until = Math.min(until, performance.now() + dialMs);
        ({ refusedFor } = opening);
      }
    },
    check: boards.check,
    take: (connection: LinkConnection, cable?: BoardCable): void => {
      const refused: LinkRefused[] = [];
      let reader = NOBODY;
      const heard: LinkConnection = {
        ...connection,
        send: (message) => {
          if (message.type === "refuse") refused.push({ id: message.id, reason: message.reason });
          return connection.send(message);
        },
        read: (next) => {
          reader = next;
          connection.read(next);
        },
        close: (error) => {
          // Not let in yet.
          if (error !== undefined && entering.delete(heard)) openings.happened({ refusedFor: error });
          connection.close(error);
        },
      };
      entering.set(heard, { refused, reader: () => reader });
      boards.take(heard, cable);
    },
  };
}

export interface CheckLinkOnNetworkOptions extends CheckLinkOptions {
  readonly addresses: readonly string[];
  readonly port: number;
  /** What the client was given to trust. */
  readonly root: HouseholdRoot;
  /** Whether this is the code or the ticket it was given; each is good once. */
  readonly takes: (proof: string) => boolean;
  /** It listens at these addresses: from now on the client may be told where. False when none is to come after all. */
  readonly onReady?: ((opened: readonly string[]) => Promise<boolean>) | undefined;
}

export async function checkLinkOnNetwork(options: CheckLinkOnNetworkOptions): Promise<readonly LinkCheck[]> {
  const { addresses, port, root, takes, onReady, log } = options;
  const { dialMs = DIAL_MS, setUpMs = dialMs, refusedMs = REFUSED_MS, pingMs = PING_MS } = options;
  const checks: LinkCheck[] = [];
  const trips: number[] = [];
  let isStranger = true;
  /**
   * Whether each that dialled the stranger went on, by its address: a home's other boards dial here too, while its own
   * door is stopped, and are nobody's until one is let in.
   */
  const metStranger = new Map<string, boolean>();
  const strangers = happenings<string>();
  const met = (address: string, wentOn: boolean): void => {
    metStranger.set(address, wentOn);
    strangers.happened(address);
  };
  const refusedTokens = happenings<true>();
  const dials = new Map<string, number>();
  const dialled = (address: string): void => void dials.set(address, (dials.get(address) ?? 0) + 1);
  let known: string | undefined;
  let refusing = false;
  /** It came with a ticket, and is a unit: it is told to erase what this check gave it. */
  let isUnit = false;
  const admission = admitting(async (asked) => {
    const admitted = { admitted: { deviceId: "check", part: asked.client, folder: "check" } };
    switch (asked.action) {
      case "pair":
        if (known !== undefined || !takes(asked.code)) return {};
        known = asked.tokenSha256;
        return admitted;
      case "join":
        if (known !== undefined || !takes(asked.ticket)) return {};
        known = asked.tokenSha256;
        isUnit = true;
        // It is told that it waits, as in a home, and is let in just after.
        setTimeout(() => void admission.check(), 200);
        return { waits: { unitId: asked.unit.id } };
      case "plugged":
        return {};
      case "credential":
        if (asked.tokenSha256 !== known) return {};
        if (!refusing) return admitted;
        refusedTokens.happened(true);
        return isUnit ? { released: true } : {};
    }
  }, log);
  const listener = openDoorListener({
    log,
    times: { pingMs, silentMs: SILENT_MS, onTrip: (ms) => trips.push(ms) },
    onLeft: (address) => {
      dialled(address);
      if (isStranger) met(address, false);
    },
    onConnection: (connection) => {
      dialled(connection.from);
      if (!isStranger) return admission.take(connection);
      connection.close();
      met(connection.from, true);
    },
  });
  /** Shows whoever dials a certificate that is not the client's, until one at `address`, or any at all, has met it. */
  const showStranger = async (withinMs: number, address?: string): Promise<boolean> => {
    isStranger = true;
    listener.present(doorUnder(makeRoot(new Date())));
    const until = performance.now() + withinMs;
    let who: string | undefined;
    do who = await strangers.next(Math.max(0, until - performance.now()));
    while (who !== undefined && address !== undefined && who !== address);
    listener.present(doorUnder(root));
    isStranger = false;
    return who !== undefined;
  };
  try {
    listener.present(doorUnder(makeRoot(new Date())));
    const missed = await listener.listen(port, addresses);
    const opened = addresses.filter((address) => !missed.includes(address));
    if (opened.length === 0) return [row("listening", false, `port ${String(port)} could not be opened`)];
    if ((await onReady?.(opened)) === false) return [];
    const until = performance.now() + setUpMs;
    if (!(await showStranger(setUpMs))) return [row("certificate", false, `nothing dialled in ${inSeconds(setUpMs)}`)];

    let first = await admission.next(Math.max(dialMs, until - performance.now()), dialMs);
    if ("why" in first)
      return [
        row(
          "let in",
          false,
          first.why === ""
            ? "what dialled went no further, though it was shown a certificate under the root it was given"
            : `it was not let in${first.why}`,
        ),
      ];
    const { from } = first.connection;
    if (!metStranger.has(from)) {
      // Another dialled first. This one has its token now, and meets the stranger before it comes back.
      first.connection.close();
      if (!(await showStranger(dialMs, from))) return [row("certificate", false, `it did not dial again in ${inSeconds(dialMs)}`)];
      first = await admission.next(dialMs);
      if ("why" in first) return [row("reconnection", false, `not back in ${inSeconds(dialMs)}${first.why}`)];
    }
    const wentOn = metStranger.get(from) === true;
    checks.push(
      row("certificate", !wentOn, wentOn ? "it connected to a server it was not given" : "it refused one it was not given"),
      isUnit ? row("join", true, "let in with its ticket") : row("pair", true, "let in with its code"),
      ...(await checkClient(first.connection, { ...first, transport: "network" }, trips, options)),
    );

    first.connection.close();
    const again = await admission.next(dialMs);
    if ("why" in again) return [...checks, row("reconnection", false, `not back in ${inSeconds(dialMs)}${again.why}`)];
    checks.push(row("reconnection", true, "back with its token"));

    refusing = true;
    again.connection.close();
    if ((await refusedTokens.next(dialMs)) === undefined)
      return [...checks, row("token refused", false, `it did not dial again within ${inSeconds(dialMs)} to be refused`)];
    const before = dials.get(from);
    await sleep(refusedMs);
    const stayed = dials.get(from) === before;
    checks.push(
      row("token refused", stayed, stayed ? `it did not dial again in ${inSeconds(refusedMs)}` : "it dialled again with the same token"),
    );
    return checks;
  } finally {
    listener.stop();
  }
}

/** Checks the client on a serial line, which has no certificate and no token: its cable is its proof. */
export async function checkLinkOnCable(line: SerialLine, cable: BoardCable, options: CheckLinkOptions): Promise<readonly LinkCheck[]> {
  const { log, dialMs = DIAL_MS, pingMs = PING_MS } = options;
  const trips: number[] = [];
  let maxLine = LINK_DEFAULT_LINE;
  let said = "";
  const answered = happenings<number | "refused">();
  const { openings, next, take } = admitting(
    async ({ client }) => ({ admitted: { deviceId: "check", part: client, folder: "check" } }),
    log,
  );
  line.onData(
    motionLineReader((text) => {
      const read = decodeLinkLine(text, LinkClientWireSchema, LINK_MAX_LINE);
      if (!read.ok) return;
      const { message } = read;
      if (message.type === "hello") {
        ({ maxLine = LINK_DEFAULT_LINE } = message);
        said = `${message.client} (${message.board})`;
      }
      if (message.type === "pong" && message.n >= TOO_LONG) answered.happened(message.n);
    }, LINK_MAX_LINE),
  );
  speakOnCable({
    port: cable.port,
    line,
    take: (connection) => take(connection, cable),
    times: { pingMs, silentMs: SILENT_MS, onTrip: (ms) => trips.push(ms) },
  });
  let isClosed = false;
  line.onClose(() => {
    isClosed = true;
    openings.happened({ refusedFor: "closed" });
  });
  try {
    const board = await next(dialMs);
    if ("why" in board) return [row("hello", false, `no board said who it is in ${inSeconds(dialMs)}${board.why}`)];
    const checks = [row("hello", true, said), ...(await checkClient(board.connection, { ...board, transport: "serial" }, trips, options))];
    if (isClosed) return checks;
    // Well made had it fit: a client that reads past its limit answers it, and one that keeps to it answers only the next.
    const body = `${String(LINK_VERSION)} ${String(TOO_LONG)} ping {"n":${String(TOO_LONG)}${" ".repeat(maxLine)}}`;
    const sent = await written(line, `${body}*${motionChecksum(body)}\n${encodeLinkLine(AFTER_IT, { type: "ping", n: AFTER_IT })}\n`);
    const n = sent ? await answered.next(LONG_LINE_MS) : undefined;
    checks.push(
      row(
        "maxLine",
        n === AFTER_IT,
        n === AFTER_IT
          ? `a line longer than its ${String(maxLine)} bytes was dropped`
          : n === undefined
            ? "the ping after a line that is too long was not answered"
            : `it read a line longer than its ${String(maxLine)} bytes`,
      ),
    );
    return checks;
  } finally {
    line.destroy();
  }
}

/** Writes `text` once the port takes it. */
async function written(line: SerialLine, text: string): Promise<boolean> {
  for (const until = performance.now() + LONG_LINE_MS; performance.now() < until; await sleep(5)) if (line.write(text)) return true;
  return false;
}
