import {
  JOIN_BUTTON_CODE,
  JOIN_ENDPOINTS,
  JOIN_USER,
  JOIN_VERSION,
  JOIN_WRONG_CODES_MAX,
  JoinKeptSchema,
  JoinLabelSchema,
  JoinUnitSchema,
  SetupCodeSchema,
  keyedError,
  LinkNameSchema,
  TaviError,
  type JoinRefusal,
  type JoinTicket,
  type JoinUnit,
} from "@tavi/contracts";

import { fromUtf8, utf8 } from "./bytes.js";
import { giveNetwork, listNetworks, type NetworkOutcome, type UnitNetwork } from "./networks.js";
import type { JoinPlatform } from "./platform.js";
import { openUnitSession, type UnitCarrier, type UnitSession } from "./session.js";

/** A unit whose code was proved: what is said to it now, nobody else hears. */
export interface ProvedUnit {
  /** Said again inside the session, so it is the unit's own word and nobody else's. */
  readonly says: JoinUnit;
  readonly networks: () => Promise<readonly UnitNetwork[]>;
  readonly giveNetwork: (network: { readonly name: string; readonly password: string }) => Promise<NetworkOutcome>;
  /** Hands over what the household gives it. Undefined once it is kept, else why not. */
  readonly give: (ticket: JoinTicket) => Promise<JoinRefusal | undefined>;
}

type Proof =
  | { readonly state: "proved"; readonly unit: ProvedUnit }
  /** Not its code. `left` more may be tried here; with none left the join is over. */
  | { readonly state: "wrong"; readonly left: number }
  /** It begins no session just now: it was given too many wrong codes, or nobody pressed its button. */
  | { readonly state: "later" };

export interface UnitJoin {
  /** The unit's word, which nothing has proved yet: to show to a person, and not to act on. */
  readonly says: JoinUnit;
  /** Tries a setup code, a unit that proves itself by a press of its button just before, or what came of a number (`matchOf`). */
  readonly prove: (by: { readonly code: string } | { readonly button: true } | { readonly secret: string }) => Promise<Proof>;
  /** Has the unit make another setup code, which only one on a cable does; its label is worth nothing after it. */
  readonly newCode: () => Promise<string | undefined>;
  readonly close: () => void;
}

function readJson(bytes: Uint8Array): unknown {
  try {
    return JSON.parse(fromUtf8(bytes));
  } catch {
    return undefined;
  }
}
const field = (value: unknown, name: string): unknown =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>)[name] : undefined;

function readUnit(value: unknown): JoinUnit {
  const join = field(value, "join");
  if (typeof join === "number" && join > JOIN_VERSION) throw keyedError("INVALID_INPUT", "error.join.newer");
  const unit = JoinUnitSchema.safeParse(value);
  if (!unit.success) throw keyedError("INVALID_INPUT", "error.join.notUnit");
  return unit.data;
}

/** The ticket, with the name the unit is to say in its hello: its model's, where that can be one. */
export function clientNamed(ticket: JoinTicket, { device }: JoinUnit): JoinTicket {
  const client = LinkNameSchema.safeParse(device.model);
  return client.success ? { ...ticket, client: client.data } : ticket;
}

/**
 * Begins to join one unit, whoever carries what is said. It is first asked what it is, which it tells anyone. Then its
 * code is proved, by both ends to each other, and inside the session that makes, it is given a network if it needs one
 * and what the household gives it. Nothing it is told, and no code, is kept here.
 */
export async function openUnitJoin(carrier: UnitCarrier, platform: JoinPlatform): Promise<UnitJoin> {
  const answer = await carrier.ask(JOIN_ENDPOINTS.about, utf8(JSON.stringify({ type: "who" })));
  const about = answer === "refused" ? undefined : readJson(answer);
  const says = readUnit(field(about, "tavi"));
  const offered = field(about, "prov");
  // Before its patch 1 this session sealed every message with the same nonce, which gives its key away.
  if (field(offered, "sec_ver") !== 2 || field(offered, "sec_patch_ver") !== 1) throw keyedError("INVALID_INPUT", "error.join.noSession");

  /** Proofs sent since the last that was good. */
  let wrong = 0;
  let last: Promise<unknown> = Promise.resolve();
  /** One thing at a time, each to its end: a unit has one session, and a new one ends the last. */
  const inTurn = async <T>(act: () => Promise<T>): Promise<T> => {
    const done = last.then(act);
    last = done.catch(() => undefined);
    return await done;
  };
  const proved = async (session: UnitSession): Promise<ProvedUnit> => {
    const tell = async (message: object): Promise<unknown> =>
      readJson(await session.ask(JOIN_ENDPOINTS.join, utf8(JSON.stringify(message))));
    const inside = readUnit(await tell({ type: "who" }));
    if (inside.unit !== says.unit) throw keyedError("CONFLICT", "error.join.otherUnit");
    return {
      says: inside,
      networks: () => inTurn(() => listNetworks(session)),
      giveNetwork: (network) => inTurn(() => giveNetwork(session, network, platform)),
      give: (ticket) =>
        inTurn(async () => {
          const kept = JoinKeptSchema.safeParse(await tell(ticket));
          if (!kept.success) throw new TaviError("UNAVAILABLE", "the unit did not say whether it kept what it was given");
          return kept.data.refused;
        }),
    };
  };
  return {
    says,
    prove: async (by) => {
      const code = "secret" in by ? by.secret : "code" in by ? by.code : JOIN_BUTTON_CODE;
      // The button's code is everybody's: tried where a person gave another, or none, it would prove an impostor.
      if (!("secret" in by) && (!SetupCodeSchema.safeParse(code).success || (code === JOIN_BUTTON_CODE) !== (says.proof === "button")))
        throw keyedError("INVALID_INPUT", says.proof === "button" ? "error.join.pressButton" : "error.join.badCode");
      return await inTurn(async () => {
        if (wrong >= JOIN_WRONG_CODES_MAX) return { state: "wrong", left: 0 };
        const session = await openUnitSession(carrier, JOIN_USER, code, platform, { proving: () => (wrong += 1) });
        if (session === "later") return { state: "later" };
        if (session === "code") return { state: "wrong", left: JOIN_WRONG_CODES_MAX - wrong };
        wrong = 0;
        return { state: "proved", unit: await proved(session) };
      });
    },
    newCode: () =>
      inTurn(async () => {
        const answered = await carrier.ask(JOIN_ENDPOINTS.label, new Uint8Array(0));
        if (answered === "refused") return undefined;
        const label = JoinLabelSchema.safeParse(readJson(answered));
        if (!label.success || label.data.code === JOIN_BUTTON_CODE) throw new TaviError("UNAVAILABLE", "the unit did not say its new code");
        if (label.data.unit !== says.unit) throw keyedError("CONFLICT", "error.join.otherUnit");
        // The wrong ones were tries at the code before.
        wrong = 0;
        return label.data.code;
      }),
    close: carrier.close,
  };
}
