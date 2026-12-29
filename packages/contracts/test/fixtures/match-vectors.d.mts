export function matchVectors(): {
  /** Everything in hex but the number. */
  readonly matches: readonly {
    readonly name: string;
    readonly unit: string;
    readonly server: string;
    readonly certificate: string;
    readonly unitNonce: string;
    readonly serverNonce: string;
    readonly commit: string;
    readonly number: string;
    readonly secret: string;
  }[];
};
