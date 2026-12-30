/**
 * A text as a voice is to say it, and the sound it made as a file: what `audio.speak` does around the engine. A note or
 * a Markdown file is written to be read with the eyes; what is only for them (marks, addresses, code) is taken out, and
 * what is left is cut into pieces the engine takes, at the places a reader would breathe.
 */

/**
 * Every pattern here reads a text a model or a file supplied, in the owner's own process: each looks ahead a bounded
 * way, or stops at the mark it began with, so that a long line of marks costs no more than its length.
 */

/** What a file begins with for a program: its front matter, which opens with a key. */
const FRONT_MATTER = /^---\n(?=[A-Za-z_][\w-]*[ \t]*:)[\s\S]*?\n---(?:\n|$)/u;
/**
 * A fenced block of code, whole: nobody wants it read out. A line of code closed where it opened is no fence. A run of
 * tildes is taken whole or not at all, so a long line of them is not tried at every length.
 */
const FENCED = /^[ \t]{0,3}(?:(`{3,})[^`\n]*|(~{3,})(?!~)[^\n]*)\n[\s\S]*?(?:^[ \t]{0,3}(?:\1|\2)[`~]*[ \t]*$|(?![\s\S]))/gmu;
/** A comment of HTML, or a tag: a name, and attributes that are each given a value. "a <b and c>" is prose. */
const HTML =
  /<!--[\s\S]{0,5000}?-->|<\/?[a-zA-Z][\w-]{0,30}(?:\s+[\w:-]{1,40}=(?:"[^"\n]{0,300}"|'[^'\n]{0,300}'|[^\s<>"']{1,300})){0,20}\s*\/?>/gu;
/** A picture or a link: what stands for it is said, where it leads is not. */
const LINKED = /!?\[([^\]\n]{0,500})\]\((?:[^()\n]|\([^()\n]{0,500}\)){0,2000}\)/gu;
/** A link by a name given elsewhere, and the line that gives it. */
const NAMED_LINK = /\[([^\]\n]{1,500})\]\[[^\]\n]{0,500}\]/gu;
const LINK_NAME = /^[ \t]{0,3}\[[^\]\n]{1,500}\]:[^\n]*$/gmu;
/** An address written out, with or without brackets. */
const ADDRESS = /<?\b(?:https?:\/\/|www\.)[^\s<>]+>?/giu;
/** A line that only rules, and the one under a table's head. */
const RULE = /^(?:[ \t]*(?:[-*_][ \t]*){3,}|[ \t]*\|?[ \t]*:?-{2,}:?[ \t]*(?:\|[ \t]*:?-{2,}:?[ \t]*)*\|?[ \t]*)$\n?/gmu;
/** What opens a heading, a quotation or an item of a list. */
const LINE_MARK = /^[ \t]*(?:#{1,6}[ \t]+|(?:>[ \t]?)+|(?:[-*+]|\d{1,9}[.)])[ \t]+(?:\[[ xX]\][ \t]+)?)/gmu;
/** A heading, to end as a sentence does. */
const HEADING = /^[ \t]*#{1,6}[ \t]+([^\n]*)$/gmu;
/** What closes a heading for the eyes. */
const HEADING_TAIL = /[ \t#]+$/u;
/**
 * Emphasis, struck text and code in a line: the marks go, the words stay. Each kind ends at the next mark of its own,
 * so marks inside marks of another kind are taken in a later round.
 */
const STARRED = /(\*{1,3})(?=\S)([^\n*]*?[^\s*])\1/gu;
const UNDERLINED = /(?<![\p{L}\p{N}])(_{1,3})(?=\S)([^\n_]*?[^\s_])\1(?![\p{L}\p{N}])/gu;
const STRUCK = /~~(?=\S)([^\n~]*?[^\s~])~~/gu;
const CODE = /(`{1,3})([^\n`]+)\1/gu;
/** A mark that ends a sentence, with what may close it. */
const SENTENCE_END = /[.!?…:;]["'»”’)\]]{0,8}$/u;

/** `text` with nothing in it that is only for the eyes. Paragraphs stay apart by an empty line. */
export function spokenText(text: string): string {
  let said = text
    .replace(/\r\n?/gu, "\n")
    .replace(FRONT_MATTER, "")
    .replace(FENCED, "\n")
    .replace(HTML, " ")
    .replace(LINK_NAME, "")
    .replace(LINKED, "$1")
    .replace(NAMED_LINK, "$1")
    .replace(ADDRESS, " ")
    .replace(RULE, "")
    .replace(HEADING, (_line, all: string) => {
      const words = all.replace(HEADING_TAIL, "");
      return words === "" ? "" : `\n${SENTENCE_END.test(words) ? words : `${words}.`}\n`;
    })
    .replace(LINE_MARK, "");
  // Marks inside marks: until none is left, and never for ever.
  for (let round = 0; round < 4; round += 1) {
    const next = said.replace(CODE, "$2").replace(STARRED, "$2").replace(UNDERLINED, "$2").replace(STRUCK, "$1");
    if (next === said) break;
    said = next;
  }
  return said
    .split("\n")
    .map((line) =>
      line
        // A table's row: its cells, one after another.
        .replace(/^[ \t]*\|(.*)\|[ \t]*$/u, (_row, cells: string) =>
          cells
            .split("|")
            .map((cell) => cell.trim())
            .filter(Boolean)
            .join(", "),
        )
        .replace(/\\([\\`*_{}[\]()#+\-.!|>~])/gu, "$1")
        .replace(/[ \t]+/gu, " ")
        // Where a tag or an address stood before a mark, the mark closes up to its word.
        .replace(/ ([.,;!?])(?= |$)/gu, "$1")
        .trim(),
    )
    .join("\n")
    .replace(/\n{3,}/gu, "\n\n")
    .trim();
}

/** A piece of a text, and how long nothing is said after it. */
export interface SpokenPiece {
  readonly text: string;
  readonly pauseMs: number;
}

/** After a paragraph, and after a piece that was cut out of one. */
const PARAGRAPH_PAUSE_MS = 600;
const SENTENCE_PAUSE_MS = 250;

/**
 * The most that is said in one breath: a voice makes a stretch with no mark in it all at once, and what its engine
 * holds grows with the longest it has made. Measured with both voices loaded (2026-12-30, Linux): 540 MB at a hundred
 * characters, 746 MB at a hundred and fifty, and past the engine's 832 MB at two hundred; a text with its marks, 481 MB.
 * A hundred characters with no mark are about six seconds of speech.
 */
const BREATH_MOST = 100;
/** What ends a breath: the marks a voice pauses at. */
const BREATH_MARK = /[.,;:!?…—–]/u;

/** `part` cut so that no stretch without a mark is longer than a breath: between two words, or in a word with no end. */
function breathsOf(part: string): string[] {
  const breaths: string[] = [];
  let start = 0;
  let from = 0;
  let space = -1;
  for (let at = 0; at < part.length; at += 1) {
    const char = part.charAt(at);
    if (BREATH_MARK.test(char)) from = at + 1;
    else if (char === " ") space = at;
    if (at - from < BREATH_MOST) continue;
    const cut = space > from ? space : at;
    breaths.push(part.slice(start, cut).trim());
    start = cut;
    from = cut;
  }
  breaths.push(part.slice(start).trim());
  return breaths.filter((breath) => breath !== "");
}

/** Where a sentence ends inside a paragraph: after its mark, before the space that follows. */
const SENTENCES = /[^.!?…]+(?:[.!?…]+["'»”’)\]]*|$)\s*/gu;

/**
 * `text` in pieces of at most `most` characters, each a paragraph where one fits, else whole sentences of it, else a
 * sentence cut between two words. Lines of one paragraph are joined: a line's end is no pause. A stretch with no mark
 * in it is cut into breaths, with no pause between them.
 */
export function piecesOf(text: string, most: number): SpokenPiece[] {
  const pieces: SpokenPiece[] = [];
  for (const block of text.split(/\n[ \t]*\n/u)) {
    const paragraph = block.replace(/\s*\n\s*/gu, " ").trim();
    if (paragraph === "") continue;
    const parts: string[] = [];
    let held = "";
    const keep = (): void => {
      if (held.trim() !== "") parts.push(held.trim());
      held = "";
    };
    for (const sentence of paragraph.match(SENTENCES) ?? [paragraph]) {
      if (held.length + sentence.length > most) keep();
      if (sentence.length <= most) {
        held += sentence;
        continue;
      }
      // One sentence longer than a piece: cut where a word ends, and in the middle of one only when it has no end.
      let rest = sentence;
      while (rest.length > most) {
        const space = rest.lastIndexOf(" ", most);
        const at = space > most / 2 ? space : most;
        parts.push(rest.slice(0, at).trim());
        rest = rest.slice(at);
      }
      held = rest;
    }
    keep();
    for (const [index, part] of parts.filter((one) => one !== "").entries()) {
      const after = index === parts.length - 1 ? PARAGRAPH_PAUSE_MS : SENTENCE_PAUSE_MS;
      const breaths = breathsOf(part);
      for (const [turn, breath] of breaths.entries()) pieces.push({ text: breath, pauseMs: turn === breaths.length - 1 ? after : 0 });
    }
  }
  return pieces;
}

/** The loudest a sample of `samples` is, of 32,768. */
export function peakOf(samples: Int16Array): number {
  let peak = 0;
  for (const sample of samples) {
    const loud = sample < 0 ? -sample : sample;
    if (loud > peak) peak = loud;
  }
  return peak;
}

/** Below this, of 32,768, a clip is silence: about a hundredth of the loudest there is. */
export const SILENCE_PEAK = 328;

/** `seconds` of nothing, at `rate`. */
export const silence = (seconds: number, rate: number): Int16Array => new Int16Array(Math.round(seconds * rate));

/** A WAV file of one channel of 16-bit samples at `rate`, of `parts` one after another. */
export function wavOf(parts: readonly Int16Array[], rate: number): Uint8Array {
  const samples = parts.reduce((sum, part) => sum + part.length, 0);
  const file = Buffer.alloc(44 + samples * 2);
  file.write("RIFF", 0, "latin1");
  file.writeUInt32LE(36 + samples * 2, 4);
  file.write("WAVEfmt ", 8, "latin1");
  file.writeUInt32LE(16, 16);
  // Plain samples, one channel.
  file.writeUInt16LE(1, 20);
  file.writeUInt16LE(1, 22);
  file.writeUInt32LE(rate, 24);
  file.writeUInt32LE(rate * 2, 28);
  file.writeUInt16LE(2, 32);
  file.writeUInt16LE(16, 34);
  file.write("data", 36, "latin1");
  file.writeUInt32LE(samples * 2, 40);
  let at = 44;
  for (const part of parts)
    for (const sample of part) {
      file.writeInt16LE(sample, at);
      at += 2;
    }
  return new Uint8Array(file.buffer, file.byteOffset, file.byteLength);
}

/**
 * The language of `text` by its letters, which is all that can be told without reading it: Cyrillic is taken for
 * Bulgarian and Latin for English, by whichever there is more of; nothing for a text with no letter of either.
 */
export function languageByLetters(text: string): "en" | "bg" | undefined {
  const cyrillic = text.match(/[\u0400-\u04ff]/gu)?.length ?? 0;
  const latin = text.match(/[a-z]/giu)?.length ?? 0;
  if (cyrillic === 0 && latin === 0) return undefined;
  return cyrillic >= latin ? "bg" : "en";
}
