import {
  linkDevice,
  readDeviceManifest,
  utf8Bytes,
  type DeviceDescription,
  type LinkClientMessage,
  type LinkDevice,
  type ManifestClaim,
} from "@tavi/contracts";
import { sha256Hex } from "@tavi/node-kit";

import { refusedAt } from "../device/manifests.js";
import type { LinkConnection } from "./connection.js";

/**
 * What the boards say they are. A board names its manifest by its digest each time it connects, and what it says after
 * that can only be read by the manifest, so the door has the text of every board that is here. It asks a board for it
 * once, and knows it again by its digest for as long as the door runs.
 */

/** How many manifests are kept: more than a household has kinds of boards. */
const KEPT_MOST = 64;
/** How often one is asked for again of a board whose pieces did not make it whole. */
const ASKED_MOST = 3;

type ManifestPiece = Extract<LinkClientMessage, { readonly type: "manifest" }>;

/** Joins the pieces of the manifest that `claim` names; a board begins anew with its first. `wrong` for one out of its order, or of another manifest. */
export function manifestPieces({ digest, bytes }: ManifestClaim): (piece: ManifestPiece) => "more" | "wrong" | { readonly text: string } {
  let texts: string[] = [];
  let size = 0;
  return ({ n, text, last }) => {
    if (n === 0) {
      texts = [];
      size = 0;
    }
    size += utf8Bytes(text);
    if (n !== texts.length || size > bytes) return "wrong";
    texts.push(text);
    if (!last) return "more";
    const whole = texts.join("");
    return size === bytes && sha256Hex(whole) === digest ? { text: whole } : "wrong";
  };
}

/** What a board is: as the link goes by it, and as it said it. */
export interface Described {
  readonly device: LinkDevice;
  readonly text: string;
}
/** A board that is asked what it is. */
export interface Describing {
  /** Undefined where it did not say in time, or what it said is no manifest: its connection is closed then. */
  readonly described: Promise<Described | undefined>;
  /** It said nothing since it connected, but was asked. */
  readonly isAsked: boolean;
  /** A piece of its manifest came. False for one that nobody asked for, or no more. */
  readonly take: (piece: ManifestPiece) => boolean;
  /** It is gone. */
  readonly stop: () => void;
}
export interface Descriptions {
  /** Asks the board on `connection` for the manifest that it names, unless that is known. */
  readonly of: (connection: LinkConnection, claim: ManifestClaim) => Describing;
}

export function openDescriptions({ waitMs, log }: { readonly waitMs: number; readonly log: (line: string) => void }): Descriptions {
  const kept = new Map<string, { readonly description: DeviceDescription; readonly text: string }>();
  const keep = (digest: string, one: { readonly description: DeviceDescription; readonly text: string }): void => {
    kept.delete(digest);
    kept.set(digest, one);
    if (kept.size > KEPT_MOST) kept.delete(kept.keys().next().value ?? "");
  };
  const none = { take: () => false, stop: () => undefined };
  return {
    of: (connection, claim) => {
      const { digest } = claim;
      const known = kept.get(digest);
      if (known !== undefined) {
        keep(digest, known);
        const described = { device: linkDevice(claim, known.description), text: known.text };
        return { ...none, isAsked: false, described: Promise.resolve(described) };
      }
      const pieces = manifestPieces(claim);
      let asked = 0;
      let isOver = false;
      /** Set once a piece was lost: what is left of that sending is passed over, up to the first of the next. */
      let isLost = false;
      let answer: (described: Described | undefined) => void = () => undefined;
      const described = new Promise<Described | undefined>((resolve) => (answer = resolve));
      const over = (one: Described | undefined): void => {
        clearTimeout(late);
        isOver = true;
        answer(one);
      };
      const refuse = (why: string): void => {
        log(`door: the board at ${connection.from} was not let in: ${why}`);
        over(undefined);
        connection.close("malformed");
      };
      const late = setTimeout(() => refuse("it did not say what it is"), waitMs);
      const ask = (): void => {
        asked += 1;
        isLost = asked > 1;
        connection.send({ type: "want", digest });
      };
      const read = (text: string): void => {
        const manifest = readDeviceManifest(new TextEncoder().encode(text));
        if (!manifest.ok) return refuse(`its manifest is refused: ${refusedAt(manifest)}; tavi device check-manifest says why`);
        const { description } = manifest;
        keep(digest, { description, text });
        over({ device: linkDevice(claim, description), text });
      };
      ask();
      return {
        described,
        isAsked: true,
        take: (piece) => {
          if (isOver) return false;
          if (isLost && piece.n !== 0) return true;
          isLost = false;
          const taken = pieces(piece);
          if (taken === "more") return true;
          if (taken === "wrong") {
            if (asked < ASKED_MOST) ask();
            else refuse("its manifest did not come whole, or is not the one it names");
            return true;
          }
          read(taken.text);
          return true;
        },
        stop: () => over(undefined),
      };
    },
  };
}
