import { JOIN_ENDPOINTS, JOIN_USER, type JoinEndpoint, type JoinTicket } from "@tavi/contracts";

import { JOIN_UNIT, NETWORK_MESSAGES, unitHalf, verifierOf, type Sealer } from "../../contracts/test/fixtures/join-vectors.mjs";
import type { ProvedUnit, UnitCarrier, UnitJoin } from "../src/index.js";

const SALT = Buffer.alloc(16, 7);
export const CODE = "48151623";
export const WRONG = { code: "00000001" };
const VERIFIER = verifierOf({ user: JOIN_USER, code: CODE, salt: SALT });

/** A unit as its firmware is to behave, whatever carries what is said to it. */
export function simulatedUnit() {
  const unit = {
    /** What it says before anything is proved, beside its own session's facts. */
    about: { prov: { ver: "v1.1", sec_ver: 2, sec_patch_ver: 1, cap: ["wifi_scan"] }, tavi: JOIN_UNIT } as object,
    inside: JOIN_UNIT as object,
    /** What stands in the place of its code, once a person said yes to its number. */
    secret: undefined as string | undefined,
    /** It begins no session. */
    shut: false,
    kept: { type: "kept" } as object,
    given: undefined as unknown,
    network: ["connecting", "connected"] as (keyof typeof NETWORK_MESSAGES)[],
    /** Answers its questions about networks with this, whatever they are. */
    odd: undefined as Uint8Array | undefined,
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
    return unit.odd === undefined ? NETWORK_MESSAGES[now].response : Buffer.from(unit.odd);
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
        verifier: unit.secret === undefined ? VERIFIER : verifierOf({ user: JOIN_USER, code: unit.secret, salt: SALT }),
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

/** The unit with nothing between: what is asked of it, answered. */
export const directly = (unit: Unit): UnitCarrier => ({
  ask: async (endpoint, body) => unit.answer(endpoint, Buffer.from(body)),
  close: () => undefined,
});

export const TICKET: JoinTicket = {
  type: "ticket",
  server: "0123456789abcdef",
  hint: "192.168.1.20:9443",
  root: Buffer.alloc(420, 3).toString("base64"),
  client: "coach",
  token: "7c".repeat(32),
};

export async function proved(join: UnitJoin): Promise<ProvedUnit> {
  const proof = await join.prove({ code: CODE });
  if (proof.state !== "proved") throw new Error(proof.state);
  return proof.unit;
}
