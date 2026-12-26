/** What the exchange asks of its host: a phone's web view and Node.js do these differently. */
export interface JoinCrypto {
  readonly sha512: (bytes: Uint8Array) => Uint8Array;
  /** Good enough for a key. */
  readonly randomBytes: (length: number) => Uint8Array;
  /** AES-256-GCM: the sealed bytes, then the tag of 16. */
  readonly seal: (key: Uint8Array, nonce: Uint8Array, body: Uint8Array) => Uint8Array;
  /** What `seal` made, opened; nothing when it was changed. */
  readonly open: (key: Uint8Array, nonce: Uint8Array, sealed: Uint8Array) => Uint8Array | undefined;
}

export interface JoinClock {
  readonly now: () => number;
  readonly wait: (ms: number) => Promise<unknown>;
}

export type JoinPlatform = JoinCrypto & JoinClock;
