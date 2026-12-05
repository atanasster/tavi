/** The output options every package's build shares: ASCII, no JSDoc, legal comments and annotations kept. */
export const outputOptions: {
  readonly charset: "ascii";
  readonly comments: { readonly jsdoc: false; readonly legal: true; readonly annotation: true };
};

/** The escapes of `code` that can be written back as characters. */
export function unescapedSpans(code: string): { start: number; end: number; text: string }[];

/** `mappings` with each generated column moved left past the shortened `spans` of `code`. */
export function shiftMappings(mappings: string, code: string, spans: readonly { start: number; end: number; text: string }[]): string;

/** The preset's part of a tsdown config; `utf8Chunks` names chunks kept in UTF-8. */
export function oneByteOutput(options?: { utf8Chunks?: readonly string[] }): {
  outputOptions: typeof outputOptions;
  // biome-ignore lint/suspicious/noExplicitAny: a rolldown plugin; the preset takes no dependency on its types
  plugins: any[];
};
