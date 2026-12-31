import { randomBytes } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

import {
  LINK_HANDSHAKE_MS,
  LINK_VERSION,
  linkHandshake,
  linkSlotsFor,
  UNIT_SHOWN,
  type DoorAdmission,
  type DoorAsked,
  type BoardCable,
  type DoorPayload,
  type DoorRevealed,
  type LinkClientMessage,
  type LinkErrorCode,
  type LinkHandshakeStep,
  type LinkHeard,
  type LinkOpening,
} from "@tavi/contracts";
import { definedOnly, errorMessage } from "@tavi/contracts/util";
import { sha256Hex } from "@tavi/node-kit";

import type { LinkConnection } from "./connection.js";
import { openDescriptions, type Described, type Describing } from "./descriptions.js";
import type { Rooms } from "./rooms.js";

/** What the door asks the owner about a board. */
export type AskAdmission = (
  payload: Extract<DoorPayload, { readonly action: "pair" | "join" | "credential" | "plugged" }>,
) => Promise<DoorAdmission>;

export interface BoardsOptions {
  /** Throws when no owner answers. */
  readonly ask: AskAdmission;
  /** Tells the owner of a unit that asks to be added, which it calls back: throws as `ask` does. */
  readonly asked: (unit: Omit<Extract<DoorPayload, { readonly action: "asks" }>, "action">) => Promise<DoorAsked>;
  /** Tells the owner the value such a unit was held to, for its number, and the certificate it was shown: throws as `ask` does. */
  readonly reveals: (value: Omit<Extract<DoorPayload, { readonly action: "reveal" }>, "action">) => Promise<DoorRevealed>;
  /** Hands the owner the manifest of a unit that waits: throws as `ask` does. */
  readonly describe: (manifest: { readonly unitId: string; readonly digest: string; readonly text: string }) => Promise<unknown>;
  /** The root that is to take the place of the household's, DER in base64, while there is one. */
  readonly nextRoot: () => string | undefined;
  /** Tells the owner that the board with this token trusts the root of this digest too. */
  readonly trusts: (tokenSha256: string, root: string) => Promise<unknown>;
  /** Tells the owner that the unit with this token is being reset. */
  readonly left: (tokenSha256: string) => Promise<unknown>;
  /** The device a board that is let in becomes part of. */
  readonly rooms: Pick<Rooms, "join">;
  readonly log: (line: string) => void;
  readonly helloMs?: number | undefined;
}

/**
 * The boards that are connected. Each says who it is, the owner says whether it is known, and it stays while that is so.
 * A unit that joined with a ticket stays connected too, and a board on a cable, until a person says what it is to be.
 */
export interface Boards {
  /** One that dialled in, or the one on this cable. */
  readonly take: (connection: LinkConnection, cable?: BoardCable) => void;
  /** Asks about every board here again: one may have been taken out, or its place given to another, and a unit let in or turned away. */
  readonly check: () => Promise<void>;
  /** Has every unit that is let in dial again, at once. */
  readonly redial: () => void;
}

type Admitted = NonNullable<DoorAdmission["admitted"]>;

interface Board {
  readonly connection: LinkConnection;
  /** Asks the owner whether it is known still. */
  readonly asks: Parameters<AskAdmission>[0];
}
/** One that is let in. */
interface SettledBoard extends Board {
  /** The digest of its token, for one with an id of its own that dialled in: it takes a new root. One on a cable trusts none. */
  readonly unitToken: string | undefined;
  /** The digest of the root it was sent last. */
  offered: string | undefined;
}
interface WaitingBoard extends Board {
  readonly opening: LinkOpening;
  /** What it is, once it has said that. */
  described: Described | undefined;
  /** The owner has that. */
  isTold: boolean;
}

export function openBoards({
  ask,
  asked,
  reveals,
  describe,
  nextRoot,
  trusts,
  left,
  rooms,
  log,
  helloMs = LINK_HANDSHAKE_MS,
}: BoardsOptions): Boards {
  /** By device and part: one connection each. */
  const here = new Map<string, SettledBoard>();
  /** The units nobody has said yet what they are to be, by their ids. */
  const units = new Map<string, WaitingBoard>();
  const descriptions = openDescriptions({ waitMs: helloMs, log });

  const notDescribed = (unitId: string, error: unknown): void =>
    log(`door: what unit ${unitId.slice(0, UNIT_SHOWN)} says it is was not taken: ${errorMessage(error)}`);
  /** Ends the connection of one that is not known, or no more: a unit the household let go is told to erase what it was given. */
  const letGo = (connection: LinkConnection, { released }: DoorAdmission): void => {
    if (released === true) connection.send({ type: "released" });
    connection.close("token");
  };
  /** Ends the connection of a board whose place was given to another, once the owner said what becomes of it. */
  const putOut = async (board: Board | undefined): Promise<void> => {
    if (board === undefined) return;
    try {
      letGo(board.connection, await ask(board.asks));
    } catch {
      // Nobody could say: it dials again, and is told then.
      board.connection.close("busy");
    }
  };
  /** A unit is being reset, and is let go of as the owner takes that up. It waits for no answer long, and is new whether or not one comes. */
  const leaves = (what: string, tokenSha256: string): void =>
    void left(tokenSha256).catch((error: unknown) => log(`door: that ${what} was reset was not noted: ${errorMessage(error)}`));
  /** Tells the owner what a unit that waits is, once: a person looks at that before they let it in. */
  const tellWhatItIs = async (unitId: string, unit: WaitingBoard): Promise<void> => {
    const { described, isTold } = unit;
    if (described === undefined || isTold) return;
    unit.isTold = true;
    try {
      await describe({ unitId, digest: described.device.claim.digest, text: described.text });
    } catch (error) {
      unit.isTold = false;
      notDescribed(unitId, error);
    }
  };

  /** Keeps its connection, on which it says what it is and no more. */
  const wait = (unitId: string, board: Board, opening: LinkOpening): void => {
    const { connection } = board;
    const unit: WaitingBoard = { ...board, opening, described: undefined, isTold: false };
    units.set(unitId, unit);
    // What one on a cable says of itself is nobody's yet: it may not know that it waits.
    const strays = (): void => (board.asks.action === "plugged" ? undefined : connection.close("order"));
    let describing: Describing | undefined;
    connection.read({
      message: (message) => {
        if (message.type === "leaving" && board.asks.action === "credential")
          return leaves(`unit ${unitId.slice(0, UNIT_SHOWN)}`, board.asks.tokenSha256);
        if (message.type !== "manifest") return strays();
        // Nor is a manifest read twice.
        if (describing?.take(message) !== true) strays();
      },
      early: strays,
      frame: () => connection.close("order"),
      // Nor is a line of its that cannot be read a reason to hang up.
      refused: (error) => (board.asks.action === "plugged" ? undefined : connection.close(error)),
      closed: () => {
        describing?.stop();
        if (units.get(unitId) === unit) units.delete(unitId);
      },
    });
    connection.send({ type: "waiting" });
    describing = descriptions.of(connection, opening.claim);
    void describing.described.then(async (described) => {
      if (described === undefined || units.get(unitId) !== unit) return;
      connection.goBy(described.device);
      unit.described = described;
      await tellWhatItIs(unitId, unit);
      // A person may have let it in before.
      if (units.get(unitId) === unit) await lookAgain(unitId, unit).catch(() => undefined);
    });
  };

  /** Sends a unit the root that is to take the place of the one it trusts, once on a connection. */
  const offerRoot = (board: SettledBoard): void => {
    const root = board.unitToken === undefined ? undefined : nextRoot();
    if (root === undefined) return;
    const digest = sha256Hex(Buffer.from(root, "base64"));
    if (board.offered === digest) return;
    board.offered = digest;
    board.connection.send({ type: "root", root });
  };
  /** Gives a board its place in the device it is part of, and says that it is let in. */
  const settle = (admitted: Admitted, { connection, asks }: Board, { hello }: LinkOpening, { device, text }: Described): void => {
    const { slots, refused } = linkSlotsFor(hello.class, device.slots);
    const place = placeOf(admitted);
    const unitToken = hello.unit !== undefined && asks.action === "credential" ? asks.tokenSha256 : undefined;
    const board: SettledBoard = { connection, asks, unitToken, offered: undefined };
    here.set(place, board);
    const joined = rooms.join(admitted, { part: admitted.part, connection, slots, device, text });
    let trusted: string | undefined;
    connection.read({
      ...joined.reader,
      message: (message) => {
        if (message.type === "leaving" && unitToken !== undefined) return leaves(place, unitToken);
        if (message.type === "leaving") return void connection.send({ type: "error", error: "malformed", fatal: false });
        if (message.type !== "trusts") return joined.reader.message(message);
        const { root } = message as Extract<LinkClientMessage, { readonly type: "trusts" }>;
        // Only of the one it was sent, and once: each is written down.
        if (unitToken === undefined || root !== board.offered || root === trusted)
          return void connection.send({ type: "error", error: "malformed", fatal: false });
        trusted = root;
        void trusts(unitToken, root).catch((error: unknown) => {
          // It is sent the root again at the next look, and answers again.
          trusted = undefined;
          board.offered = undefined;
          log(`door: that ${place} trusts the new certificate was not noted: ${errorMessage(error)}`);
        });
      },
      closed: () => {
        if (here.get(place) === board) here.delete(place);
        joined.reader.closed();
      },
    });
    for (const refusal of [...refused, ...joined.refused]) connection.send({ type: "refuse", ...refusal });
    connection.send({ type: "welcome", room: admitted.deviceId, hub: LINK_VERSION });
    joined.welcomed();
    offerRoot(board);
  };

  /** Asks about a unit that waits again: a person may have said by now what it is to be. */
  const lookAgain = async (unitId: string, unit: WaitingBoard): Promise<void> => {
    const answer = await ask(unit.asks);
    const { admitted, waits } = answer;
    // It may have gone, or joined again, while the owner looked.
    if (units.get(unitId) !== unit) return;
    // The owner may have been away when it was told before.
    if (waits !== undefined) return void tellWhatItIs(unitId, unit);
    if (admitted === undefined) {
      units.delete(unitId);
      return letGo(unit.connection, answer);
    }
    const { described } = unit;
    // It is looked at again once it has said what it is.
    if (described === undefined) return;
    const before = here.get(placeOf(admitted));
    // It has dialled again since, and has its place on that connection.
    if (before !== undefined && isDeepStrictEqual(before.asks, unit.asks)) {
      units.delete(unitId);
      return unit.connection.close("busy");
    }
    // Its place was given to this one while the boards were asked about.
    await putOut(before);
    if (units.get(unitId) !== unit) return;
    units.delete(unitId);
    if (here.has(placeOf(admitted))) unit.connection.close("busy");
    else settle(admitted, unit, unit.opening, described);
  };

  /** Has the owner call back a unit that asks to be added, and tells it what came of that: only a person lets it in, and not here. */
  const answer = async (
    connection: LinkConnection,
    { unit, port, commit }: Extract<LinkHandshakeStep, { readonly state: "asks" }>,
    /** The value of its own that it says next; never, if it does not. */
    revealed: () => Promise<string>,
    waiting: () => boolean,
    end: (error?: LinkErrorCode) => void,
  ): Promise<void> => {
    // The network it is on is this computer's to know, and is no part of where it is.
    const from = { unit, port, address: connection.from.split("%")[0] ?? "" };
    try {
      const { certificate } = connection;
      const told = await asked({ ...from, ...(certificate === undefined ? {} : definedOnly({ commit })) });
      if (!waiting()) return;
      connection.send({ type: "asked", ...told });
      if (told.nonce === undefined || certificate === undefined) return end();
      const nonce = await revealed();
      const { numbered } = await reveals({ ...from, nonce, certificate: Buffer.from(certificate).toString("base64") });
      if (!waiting()) return;
      if (!numbered) return end("malformed");
      connection.send({ type: "numbered" });
      end();
    } catch {
      // Not said in the log: anybody on the network could fill that.
      if (waiting()) end("busy");
    }
  };

  /** Lets it in or says why not. `waiting` is false once it is gone, or was let go for taking too long. */
  const admit = async (
    connection: LinkConnection,
    opening: LinkOpening,
    cable: BoardCable | undefined,
    waiting: () => boolean,
    end: (error: LinkErrorCode) => void,
    isAsked: (describing: Describing) => void,
  ): Promise<void> => {
    const { client, board: kind, pair, ticket, unit } = opening.hello;
    const joins = pair !== undefined || ticket !== undefined;
    // Made here and sent to the board alone: the owner is told, and keeps, only its digest.
    const made = joins ? randomBytes(32).toString("hex") : undefined;
    const tokenSha256 = sha256Hex(made ?? opening.hello.token ?? "");
    const asks: Board["asks"] =
      cable === undefined ? { action: "credential", client, tokenSha256 } : { action: "plugged", port: cable.port, client, board: kind };
    const first: Board["asks"] =
      pair !== undefined
        ? { action: "pair", client, code: pair, tokenSha256, ...definedOnly({ unitId: unit?.id }) }
        : ticket !== undefined && unit !== undefined
          ? { action: "join", client, board: kind, unit, ticket, tokenSha256 }
          : asks;
    let answer: DoorAdmission;
    try {
      answer = await ask(first);
    } catch (error) {
      log(`door: ${client} at ${connection.from} was not let in: ${errorMessage(error)}`);
      // Nobody could say, which is no refusal: a board told `token` forgets its own, and this one dials again.
      return waiting() ? end("busy") : undefined;
    }
    const { admitted, waits } = answer;
    if (made !== undefined && admitted !== undefined) {
      // Its place was given to the board that just paired; and the one it was paired to replace goes before it comes: what both declare is this one's.
      await putOut(here.get(placeOf(admitted)));
      if (admitted.replaces !== undefined) await putOut(here.get(placeOf({ ...admitted, part: admitted.replaces })));
    }
    if (!waiting()) {
      if (made !== undefined && admitted !== undefined)
        log(`door: ${client} at ${connection.from} was gone before it got its token: run \`tavi device pair ${admitted.deviceId}\` again`);
      if (made !== undefined && waits !== undefined)
        log(`door: ${client} at ${connection.from} was gone before it got its token: join it again with a new ticket`);
      return;
    }
    const board: Board = { connection, asks };
    if (waits !== undefined) {
      const before = units.get(waits.unitId);
      if (before !== undefined) {
        if (made === undefined) return end("busy");
        // It joined again: whoever holds its last token is not it any more.
        before.connection.close("token");
      }
      if (made !== undefined) connection.send({ type: "paired", token: made });
      return wait(waits.unitId, board, opening);
    }
    if (admitted === undefined) {
      if (answer.released === true) connection.send({ type: "released" });
      return end(joins ? "pair" : "token");
    }
    if (here.has(placeOf(admitted))) return end("busy");
    if (made !== undefined) connection.send({ type: "paired", token: made });
    const describing = descriptions.of(connection, opening.claim);
    isAsked(describing);
    const described = await describing.described;
    if (described === undefined || !waiting()) return;
    if (describing.isAsked) {
      // While it said what it is, a person may have taken it out, or its other connection may have come first.
      const again = await ask(asks).catch(() => undefined);
      if (!waiting()) return;
      if (again === undefined) return end("busy");
      if (again.admitted === undefined || placeOf(again.admitted) !== placeOf(admitted)) return letGo(connection, again);
    }
    if (here.has(placeOf(admitted))) return end("busy");
    connection.goBy(described.device);
    settle(admitted, board, opening, described);
  };

  return {
    redial: () => {
      for (const { connection, unitToken } of [...here.values()]) if (unitToken !== undefined) connection.close("busy");
    },
    take: (connection, cable) => {
      const judge = linkHandshake(cable === undefined ? "network" : "serial");
      let state: "saying" | "asked" | "over" = "saying";
      /** Set while the value of one that asks is waited for. */
      let reveal: ((nonce: string) => void) | undefined;
      /** Set while it is asked what it is. */
      let describing: Describing | undefined;
      let late = setTimeout(() => end(), helloMs);
      const over = (): void => {
        state = "over";
        clearTimeout(late);
        describing?.stop();
      };
      const end = (error?: LinkErrorCode): void => {
        over();
        connection.close(error);
      };
      const hear = (heard: LinkHeard): void => {
        const message = heard !== "early" && heard.ok ? heard.message : undefined;
        if (reveal !== undefined && message?.type === "reveal") {
          reveal(message.nonce);
          reveal = undefined;
          return;
        }
        if (message?.type === "manifest" && describing?.take(message) === true) return;
        // It has said all it was to say, and waits for its welcome. A serial board has too little room to hold back what it reads.
        if (state === "asked") return cable === undefined ? end("order") : undefined;
        const step = judge(heard);
        if (step.state === "refused") return end(step.error);
        if (step.state === "again") return void connection.send({ type: "error", error: step.error, fatal: false });
        if (step.state === "more") return;
        state = "asked";
        const waiting = (): boolean => state === "asked";
        const revealed = async (): Promise<string> => await new Promise((resolve) => (reveal = resolve));
        void (
          step.state === "asks"
            ? answer(connection, step, revealed, waiting, end)
            : admit(connection, step.opening, cable, waiting, end, (asked) => {
                describing = asked;
                if (!asked.isAsked) return;
                // It has as long again to say what it is, and is told of where it does not.
                clearTimeout(late);
                late = setTimeout(() => end(), 2 * helloMs);
              })
        ).finally(() => clearTimeout(late));
      };
      connection.read({
        message: (message) => hear({ ok: true, message }),
        frame: () => hear("early"),
        early: () => hear("early"),
        refused: (error) => hear({ ok: false, error }),
        closed: over,
      });
    },
    check: async () => {
      for (const [place, { connection, asks }] of [...here]) {
        const answer = await ask(asks);
        if (answer.admitted === undefined || placeOf(answer.admitted) !== place) letGo(connection, answer);
      }
      for (const board of here.values()) offerRoot(board);
      // After those: a unit that takes the place of a board comes once that has gone.
      for (const [unitId, unit] of [...units]) await lookAgain(unitId, unit);
    },
  };
}

const placeOf = ({ deviceId, part }: Pick<Admitted, "deviceId" | "part">): string => `${deviceId}/${part}`;
