import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";

import type { JoinPlatform } from "./platform.js";

const CIPHER = "aes-256-gcm";
const TAG_BYTES = 16;

/** The exchange's host when that is Node.js. */
export const NODE_JOIN: JoinPlatform = {
  sha512: (bytes) => createHash("sha512").update(bytes).digest(),
  randomBytes: (length) => randomBytes(length),
  seal: (key, nonce, body) => {
    const cipher = createCipheriv(CIPHER, key, nonce);
    return Buffer.concat([cipher.update(body), cipher.final(), cipher.getAuthTag()]);
  },
  open: (key, nonce, sealed) => {
    const decipher = createDecipheriv(CIPHER, key, nonce, { authTagLength: TAG_BYTES });
    const end = sealed.length - TAG_BYTES;
    decipher.setAuthTag(sealed.subarray(end));
    try {
      return Buffer.concat([decipher.update(sealed.subarray(0, end)), decipher.final()]);
    } catch {
      return undefined;
    }
  },
  now: Date.now,
  wait: (ms) => wait(ms),
};
