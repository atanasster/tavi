import type { LinkClientMessage, LinkSlot, ManifestClaim } from "@tavi/contracts";
import { sha256Hex } from "@tavi/node-kit";

type ManifestPiece = Extract<LinkClientMessage, { readonly type: "manifest" }>;

/** A board's manifest as it comes, a piece at a time. */
export interface ManifestPieces {
  /** It was asked for, and has not all come: it is not asked for twice. */
  readonly waited: () => boolean;
  readonly ask: () => void;
  /** The whole text with its last piece; `wrong` for a piece nobody asked for, out of its order, or of another manifest. */
  readonly take: (piece: ManifestPiece) => "more" | "wrong" | { readonly text: string };
}

/** The manifest a board says it has, if it has one. */
export const manifestClaimOf = (slots: readonly LinkSlot[]) =>
  slots.map(({ capability }) => capability).find((capability) => capability.cap === "manifest");

/** Joins the pieces of the manifest that `claim` names. A board may begin again, with its first. */
export function manifestPieces({ digest, bytes }: ManifestClaim): ManifestPieces {
  let waited = false;
  let texts: string[] = [];
  let size = 0;
  const wrong = (): "wrong" => {
    waited = false;
    return "wrong";
  };
  return {
    waited: () => waited,
    ask: () => {
      waited = true;
      texts = [];
      size = 0;
    },
    take: ({ n, text, last }) => {
      if (!waited) return "wrong";
      if (n === 0) {
        texts = [];
        size = 0;
      }
      size += Buffer.byteLength(text);
      if (n !== texts.length || size > bytes) return wrong();
      texts.push(text);
      if (!last) return "more";
      const whole = texts.join("");
      if (size !== bytes || sha256Hex(whole) !== digest) return wrong();
      waited = false;
      return { text: whole };
    },
  };
}
