import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

import {
  DISPLAY_PAIRED_MAX,
  type DisplayCapabilities,
  type DisplayCatalogEntry,
  DisplayScreenNameSchema,
  type DisplayScreenName,
  PAIRING_CODE_MS,
} from "@tavi/contracts";
import { sha256Hex, writeJsonAtomic } from "@tavi/node-kit";
import { z } from "zod";

import { createPairingCodes } from "../../shared/pairing-codes.js";

/**
 * The screens paired on the LAN (`tavi display pair`), kept in `display/paired.json` under the data directory: each
 * one's name, the digest of its token (never the token), when it was paired, and what it is shown beside the face and
 * the state. Pairing codes live only in memory: one-time, for ten minutes, and void together after five wrong tries.
 */
export interface PairedScreenRecord {
  readonly name: DisplayScreenName;
  readonly tokenDigest: string;
  readonly pairedAt: number;
  readonly captions: boolean;
  readonly cards: boolean;
}

export interface DisplayPairings {
  /** A one-time code for a screen of this name; undefined when as many screens are paired as may be. */
  pair(name: DisplayScreenName): { readonly code: string; readonly expiresInMs: number } | undefined;
  /** The token a code is redeemed for, once; undefined for a code that is not waiting (and counted as a wrong try). */
  redeem(code: string): { readonly name: DisplayScreenName; readonly token: string } | undefined;
  /** The screen a token names, if it is still paired. */
  screenOf(token: string): PairedScreenRecord | undefined;
  list(): readonly PairedScreenRecord[];
  /** The names a code is waiting for, and how long each has left (SER8 DEV-18: a list right after `pair` said nothing). */
  waiting(): readonly { readonly name: DisplayScreenName; readonly expiresInMs: number }[];
  remove(name: DisplayScreenName): boolean;
  set(name: DisplayScreenName, settings: { readonly captions?: boolean; readonly cards?: boolean }): PairedScreenRecord | undefined;
}

const PairedFileSchema = z.strictObject({
  version: z.literal(1),
  screens: z.array(
    z.strictObject({
      name: DisplayScreenNameSchema,
      tokenDigest: z.string().regex(/^[0-9a-f]{64}$/),
      pairedAt: z.number().int().nonnegative(),
      captions: z.boolean(),
      cards: z.boolean(),
    }),
  ),
});

export const pairedScreensPath = (dataDirectory: string): string => join(dataDirectory, "display", "paired.json");

export interface DisplayPairingsOptions {
  readonly path: string;
  readonly now: () => number;
  /** A paired file that cannot be read: no screen is paired until one is paired again. */
  readonly onUnreadable?: (message: string) => void;
}

export function createDisplayPairings(options: DisplayPairingsOptions): DisplayPairings {
  const { path, now } = options;
  const screens = new Map<DisplayScreenName, PairedScreenRecord>();
  try {
    for (const screen of PairedFileSchema.parse(JSON.parse(readFileSync(path, "utf8"))).screens) screens.set(screen.name, screen);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") options.onUnreadable?.(`the paired screens in ${path} could not be read`);
  }
  const codes = createPairingCodes<DisplayScreenName>(now);

  const save = () => {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    writeJsonAtomic(path, { version: 1, screens: [...screens.values()] }, { mode: 0o600, indent: 2, trailingNewline: true });
  };

  return {
    pair(name) {
      if (!screens.has(name) && screens.size >= DISPLAY_PAIRED_MAX) return undefined;
      return { code: codes.begin(name).code, expiresInMs: PAIRING_CODE_MS };
    },
    redeem(code) {
      const waiting = codes.take(code);
      if (waiting === undefined) return undefined;
      // Others were paired while the code waited: a new name waits for a place.
      if (!screens.has(waiting.name) && screens.size >= DISPLAY_PAIRED_MAX) return undefined;
      const token = randomBytes(32).toString("base64url");
      const earlier = screens.get(waiting.name);
      // Paired again: the old token stops working, and what it was shown stays as the person set it.
      screens.set(waiting.name, {
        name: waiting.name,
        tokenDigest: sha256Hex(token),
        pairedAt: now(),
        captions: earlier?.captions ?? false,
        cards: earlier?.cards ?? false,
      });
      save();
      return { name: waiting.name, token };
    },
    screenOf(token) {
      const digest = sha256Hex(token);
      for (const screen of screens.values()) if (screen.tokenDigest === digest) return screen;
      return undefined;
    },
    list: () => [...screens.values()],
    waiting() {
      const at = now();
      return codes.waiting().map((waiting) => ({ name: waiting.name, expiresInMs: waiting.expiresAt - at }));
    },
    remove(name) {
      codes.forget(name);
      if (!screens.delete(name)) return false;
      save();
      return true;
    },
    set(name, settings) {
      const screen = screens.get(name);
      if (screen === undefined) return undefined;
      const next = {
        ...screen,
        ...(settings.captions === undefined ? {} : { captions: settings.captions }),
        ...(settings.cards === undefined ? {} : { cards: settings.cards }),
      };
      screens.set(name, next);
      save();
      return next;
    },
  };
}

/**
 * What a paired screen is sent: the face and the state always; captions and the cards it can answer only as the person
 * set; an approval card never, since a screen on the LAN may not approve.
 */
export function pairedCapabilities(capabilities: DisplayCapabilities, screen: PairedScreenRecord): DisplayCapabilities {
  const shown = (entry: DisplayCatalogEntry) =>
    entry === "card.approval" ? false : entry === "caption" ? screen.captions : entry.startsWith("card.") ? screen.cards : true;
  return { ...capabilities, catalog: capabilities.catalog.filter(shown) };
}
