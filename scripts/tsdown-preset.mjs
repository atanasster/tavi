/**
 * The build preset every workspace package's `tsdown.config.ts` shares, so the owner's code costs one byte a
 * character in V8's heap and carries no documentation it never reads.
 *
 * V8 keeps a script's source as one string: one byte a character while every character is Latin-1, two bytes as
 * soon as one is not. `charset: "ascii"` has the bundler write each non-ASCII character as an escape, so a chunk
 * with one "→" in a message no longer doubles its whole source in memory. JSDoc comments are dropped from the
 * JavaScript (the declaration files keep theirs: editors read those); legal comments and the bundler's annotations
 * stay.
 *
 * A chunk that is mostly non-Latin text, a Bulgarian catalogue, is the exception: an escape is six characters a
 * letter against two bytes for the letter itself. The charset applies to every chunk when the bundler prints it,
 * after the render hooks, so `utf8Chunks` names chunks whose escapes are written back as characters once the
 * bundle is generated, with their source map's columns moved to match.
 */

/** `\uXXXX`, with the backslashes before it: an even run means the backslash is itself escaped. */
const ESCAPE = /(\\+)u([0-9a-fA-F]{4})/g;

/**
 * Whether `code` can stand as a character wherever its escape may be: not ASCII, not a C1 control, not a surrogate
 * half, not a line or paragraph separator (a line break in a regular expression literal), not a byte-order mark.
 */
function writable(code) {
  return code >= 0xa0 && !(code >= 0xd800 && code <= 0xdfff) && code !== 0x2028 && code !== 0x2029 && code !== 0xfeff;
}

/** The escapes of `code` that can be written back as characters, as `{ start, end, text }` (UTF-16 offsets), in order. */
export function unescapedSpans(code) {
  const spans = [];
  for (const match of code.matchAll(ESCAPE)) {
    const slashes = match[1].length;
    const value = Number.parseInt(match[2], 16);
    if (slashes % 2 === 0 || !writable(value)) continue;
    const start = match.index + slashes - 1;
    spans.push({ start, end: start + 6, text: String.fromCharCode(value) });
  }
  return spans;
}

const BASE64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/** One source-map segment's numbers, from base64 VLQ. */
function decodeSegment(text) {
  const values = [];
  let value = 0;
  let shift = 0;
  for (const character of text) {
    const digit = BASE64.indexOf(character);
    value += (digit & 31) << shift;
    if (digit & 32) shift += 5;
    else {
      values.push(value & 1 ? -(value >>> 1) : value >>> 1);
      value = 0;
      shift = 0;
    }
  }
  return values;
}

/** Numbers as base64 VLQ. */
function encodeSegment(values) {
  let text = "";
  for (const number of values) {
    let value = number < 0 ? (-number << 1) | 1 : number << 1;
    do {
      let digit = value & 31;
      value >>>= 5;
      if (value > 0) digit |= 32;
      text += BASE64[digit];
    } while (value > 0);
  }
  return text;
}

/**
 * `mappings` with each generated column moved left by what `spans` (edits of `code`, in order) took out before it on
 * its line. Each span replaces `end - start` characters with `text`; a segment inside a span moves to its start.
 */
export function shiftMappings(mappings, code, spans) {
  // Per line: the edits on it as { start, end } columns, with the characters removed before each and through it.
  const lineStarts = [0];
  for (let i = 0; i < code.length; i += 1) if (code.charCodeAt(i) === 10) lineStarts.push(i + 1);
  const perLine = new Map();
  let line = 0;
  for (const span of spans) {
    while (line + 1 < lineStarts.length && lineStarts[line + 1] <= span.start) line += 1;
    const edits = perLine.get(line) ?? [];
    const before = edits.at(-1)?.through ?? 0;
    const start = span.start - lineStarts[line];
    edits.push({ start, end: span.end - lineStarts[line], before, through: before + (span.end - span.start - span.text.length) });
    perLine.set(line, edits);
  }
  return mappings
    .split(";")
    .map((lineText, index) => {
      const edits = perLine.get(index);
      if (edits === undefined || lineText === "") return lineText;
      let column = 0;
      let previous = 0;
      return lineText
        .split(",")
        .map((segment) => {
          const values = decodeSegment(segment);
          column += values[0];
          let moved = column;
          for (const edit of edits) {
            if (column >= edit.end) moved = column - edit.through;
            else if (column > edit.start) moved = edit.start - edit.before;
          }
          values[0] = moved - previous;
          previous = moved;
          return encodeSegment(values);
        })
        .join(",");
    })
    .join(";");
}

/**
 * A rolldown plugin writing back the escapes of the chunks `utf8Chunks` names, by the name's last part:
 * `core-bg-<hash>.mjs` and the entry `locales/core-bg.mjs` are both `core-bg`.
 */
function utf8ChunksPlugin(utf8Chunks) {
  const names = new Set(utf8Chunks);
  return {
    name: "tavi:utf8-chunks",
    generateBundle(_options, bundle) {
      for (const output of Object.values(bundle)) {
        if (output.type !== "chunk" || !names.has(output.name.split("/").at(-1) ?? "") || output.fileName.endsWith(".d.mts")) continue;
        const spans = unescapedSpans(output.code);
        if (spans.length === 0) continue;
        if (output.map) {
          output.map.mappings = shiftMappings(output.map.mappings, output.code, spans);
          // The map file is already an asset of its own here, written from its source, not from the chunk.
          const asset = bundle[output.sourcemapFileName ?? `${output.fileName}.map`];
          if (asset?.type === "asset") asset.source = output.map.toString();
        }
        let code = "";
        let at = 0;
        for (const span of spans) {
          code += output.code.slice(at, span.start) + span.text;
          at = span.end;
        }
        output.code = code + output.code.slice(at);
      }
    },
  };
}

/** The output options: ASCII, no JSDoc, legal comments and annotations kept. */
export const outputOptions = {
  charset: "ascii",
  comments: { jsdoc: false, legal: true, annotation: true },
};

/**
 * The preset's part of a tsdown config: `outputOptions`, and when `utf8Chunks` names chunks, the plugin that writes
 * them back in UTF-8. Spread it into `defineConfig`; a package with plugins of its own lists them after
 * `...preset.plugins`.
 */
export function oneByteOutput({ utf8Chunks = [] } = {}) {
  return {
    outputOptions,
    plugins: utf8Chunks.length === 0 ? [] : [utf8ChunksPlugin(utf8Chunks)],
  };
}
