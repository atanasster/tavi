import type {
  DisplayCapabilities,
  DisplayCard,
  DisplayCatalogEntry,
  DisplayFrame,
  DisplayPrefs,
  DisplayScene,
  DisplayScript,
  ScreenGrid,
} from "@tavi/contracts";
import { textSizeFor, utf8Bytes } from "@tavi/contracts";
import { CYRILLIC_LATIN } from "@tavi/contracts/util";

/**
 * Fits the scene's frames to one screen, as a pure function: nothing for a catalog entry the screen lacks; a caption
 * cut at a word to its lines and columns, and to the bytes its line carries; Bulgarian transliterated for a screen
 * with no Cyrillic glyphs; and no `attend` or `speech` to a screen that does not animate. A message is cut to the grid
 * as a caption is; a card that is answered is not. A screen that takes the person's preferences (`preferences`) is
 * told the size of its own it draws text at, and its captions and messages are cut to that size's grid; one that does
 * not is sent no `prefs` and keeps its one grid. What a screen may see at all
 * (private words, a room with more than one person) is decided before this, by the hub.
 */

/** What a Cyrillic letter with no Latin spelling here becomes: never a glyph the screen lacks. */
const UNKNOWN_LETTER = "?";

/** `text` in Latin letters: Cyrillic transliterated by the Bulgarian streamlined system, `-ия` at a word's end as `-ia`. */
export function transliterate(text: string): string {
  const isCapital = (letter: string) => letter !== "" && letter !== letter.toLowerCase();
  return text
    .replace(/([иИ])([яЯ])(?=$|[^\p{L}])/gu, (_match, i: string, ya: string) => `${isCapital(i) ? "I" : "i"}${isCapital(ya) ? "A" : "a"}`)
    .replace(/\p{Script=Cyrillic}/gu, (letter: string, offset: number, whole: string) => {
      const lower = letter.toLowerCase();
      const latin = CYRILLIC_LATIN[lower];
      if (latin === undefined) return UNKNOWN_LETTER;
      if (letter === lower) return latin;
      // A capital in a word of capitals is all capitals ("ЩЕ" as "SHTE", "НОЖ" as "NOZH"); else only its first letter.
      const inCapitals = isCapital(whole.charAt(offset + 1)) || isCapital(whole.charAt(offset - 1));
      return inCapitals ? latin.toUpperCase() : latin.charAt(0).toUpperCase() + latin.slice(1);
    });
}

const ELLIPSIS = "…";

/** `text` in at most `most` units, an ellipsis where it was cut: a character at a time, since half of one of two units is no text. */
export function cutToLength(text: string, most: number): string {
  if (text.length <= most) return text;
  let cut = "";
  for (const character of text) {
    if (cut.length + character.length >= most) break;
    cut += character;
  }
  return `${cut.trimEnd()}${ELLIPSIS}`;
}

/** The roomiest first. */
export const byRoom = (one: ScreenGrid, other: ScreenGrid): number => other.lines * other.columns - one.lines * one.columns;

/** `text` cut at a word to `lines` lines of `columns` characters, an ellipsis where it was cut. */
export function cutToLines(text: string, lines: number, columns: number): string {
  const words = text
    .trim()
    .split(/\s+/u)
    .filter((word) => word !== "");
  const done: string[] = [];
  let line: string[] = [];
  const width = (parts: readonly string[]) => parts.join(" ").length;
  for (const word of words) {
    if (width([...line, word]) <= columns) {
      line.push(word);
      continue;
    }
    if (done.length + 1 < lines && word.length <= columns) {
      done.push(line.join(" "));
      line = [word];
      continue;
    }
    // No more room: the ellipsis ends the last line, words dropped until it fits; a word wider than a line is cut.
    if (line.length === 0) line = [word];
    else if (done.length + 1 < lines) {
      done.push(line.join(" "));
      line = [word];
    }
    while (line.length > 1 && width(line) + 1 > columns) line.pop();
    return [...done, cutToLength(`${line.join(" ")}${ELLIPSIS}`, columns)].filter((part) => part !== "").join(" ");
  }
  return [...done, line.join(" ")].filter((part) => part !== "").join(" ");
}

/** `text` cut at a word to at most `bytes` UTF-8 bytes, an ellipsis where it was cut. */
export function cutToBytes(text: string, bytes: number): string {
  if (utf8Bytes(text) <= bytes) return text;
  const words = text.split(" ");
  while (words.length > 1) {
    words.pop();
    const cut = `${words.join(" ")}${ELLIPSIS}`;
    if (utf8Bytes(cut) <= bytes) return cut;
  }
  const one = [...(words[0] ?? "")];
  while (one.length > 0 && utf8Bytes(`${one.join("")}${ELLIPSIS}`) > bytes) one.pop();
  return one.length === 0 ? "" : `${one.join("")}${ELLIPSIS}`;
}

/** `value` in letters a screen with these has. */
export const lettersFor =
  (scripts: readonly DisplayScript[]) =>
  (value: string): string =>
    scripts.includes("cyrillic") ? value : transliterate(value);

/** How many lines `text` takes, broken at words. */
function linesOf(text: string, columns: number): number {
  let lines = 1;
  let used = 0;
  for (const word of text.split(" ")) {
    if (used > 0 && used + 1 + word.length > columns) {
      lines += 1;
      used = word.length;
    } else used += (used === 0 ? 0 : 1) + word.length;
  }
  return lines;
}

/** A message's words as a grid holds them: its title first, and its text on the lines that are left. */
function fitMessage(
  title: string,
  body: string | undefined,
  { lines, columns }: ScreenGrid,
): { readonly title: string; readonly body?: string } {
  const head = cutToLines(title, body === undefined ? lines : Math.max(1, lines - 1), columns);
  const left = lines - linesOf(head, columns);
  return { title: head, ...(body === undefined || left < 1 ? {} : { body: cutToLines(body, left, columns) }) };
}

/** What a screen shows of the words `asked` once they are the message `card`: whether all, and whether its grid holds them. */
export function messageRoom(
  asked: Pick<DisplayCard, "title" | "body">,
  card: DisplayCard,
  capabilities: DisplayCapabilities,
  options: FitOptions,
): { readonly whole: boolean; readonly holds: boolean; readonly grid: ScreenGrid } {
  const text = lettersFor(capabilities.text.scripts);
  const grid = textGrid(capabilities, options.textMinPx);
  const [title, body] = [text(asked.title), asked.body === undefined ? undefined : text(asked.body)];
  const plain = (words: string | undefined): string | undefined => words?.trim().split(/\s+/u).join(" ");
  const same = (one: Pick<DisplayCard, "title" | "body">): boolean => plain(one.title) === plain(title) && plain(one.body) === plain(body);
  const sent = fitToSink({ type: "card", card }, capabilities, options);
  return { whole: sent?.type === "card" && same(sent.card), holds: same(fitMessage(title, body, grid)), grid };
}

/** The catalog entry a card needs. */
const CARD_ENTRY: Readonly<Record<DisplayCard["kind"], DisplayCatalogEntry>> = {
  approval: "card.approval",
  choice: "card.choice",
  message: "card.message",
};

export interface FitOptions {
  /** On a serial line: the most bytes a frame's fields may take, its header and checksum aside. */
  readonly lineBytes?: number;
  /** The smallest text size approved preferences ask for (`LearnedDisplayPreferences`). */
  readonly textMinPx?: number;
}

/** The size a screen that takes preferences draws text at, and its grid there; its default grid otherwise. */
function textGrid(
  capabilities: DisplayCapabilities,
  textMinPx: number | undefined,
): { readonly px?: number; readonly lines: number; readonly columns: number } {
  if (capabilities.preferences !== true) return capabilities.text;
  const px = textSizeFor(capabilities.text.sizes, textMinPx);
  return capabilities.text.sizes?.find((size) => size.px === px) ?? capabilities.text;
}

/** The preferences as one screen is to be sent them: its own text size, or none where it has one size. */
function fitPrefs(prefs: DisplayPrefs, capabilities: DisplayCapabilities): DisplayPrefs {
  const { textPx, ...rest } = prefs;
  const px = textSizeFor(capabilities.text.sizes, textPx);
  return { ...rest, ...(px === undefined ? {} : { textPx: px }) };
}

/** Fits one frame to a screen: the frame as that screen is to be sent it, or nothing for it. */
export function fitToSink(frame: DisplayFrame, capabilities: DisplayCapabilities, options: FitOptions = {}): DisplayFrame | undefined {
  const has = (entry: DisplayCatalogEntry) => capabilities.catalog.includes(entry);
  const animates = capabilities.update === "fast";
  const takesPrefs = capabilities.preferences === true;
  const text = lettersFor(capabilities.text.scripts);
  const grid = textGrid(capabilities, options.textMinPx);
  const fitCaption = (caption: NonNullable<DisplayScene["caption"]>) => ({
    ...caption,
    text: cutToLines(text(caption.text), grid.lines, grid.columns),
  });
  // What is answered is not cut to the grid: a question with words missing is another question. A serial line may shorten it.
  const fitCard = ({ body, ...card }: DisplayCard): DisplayCard => ({
    ...card,
    ...(card.kind === "message"
      ? fitMessage(text(card.title), body === undefined ? undefined : text(body), grid)
      : { title: text(card.title), ...(body === undefined ? {} : { body: text(body) }) }),
    ...(card.choices === undefined ? {} : { choices: card.choices.map((choice) => ({ ...choice, label: text(choice.label) })) }),
  });

  let fitted: DisplayFrame | undefined;
  switch (frame.type) {
    case "cue":
      fitted = has("face") || has("status") ? frame : undefined;
      break;
    case "attend":
      fitted = has("face") && animates ? frame : undefined;
      break;
    case "speech":
      fitted = has("face") && animates ? (capabilities.mouthShapes === true ? frame : withoutShapes(frame)) : undefined;
      break;
    case "caption":
      fitted = has("caption") ? { ...frame, caption: fitCaption(frame.caption) } : undefined;
      break;
    case "card":
      fitted = has(CARD_ENTRY[frame.card.kind]) ? { ...frame, card: fitCard(frame.card) } : undefined;
      break;
    case "status":
      fitted = has("status") ? frame : undefined;
      break;
    case "clear":
      fitted = frame;
      break;
    case "prefs":
      fitted = takesPrefs ? { type: "prefs", prefs: fitPrefs(frame.prefs, capabilities) } : undefined;
      break;
    case "scene": {
      const { gaze, caption, cards, status, prefs, ...scene } = frame.scene;
      fitted = {
        type: "scene",
        scene: {
          ...scene,
          ...(gaze !== undefined && has("face") && animates ? { gaze } : {}),
          ...(caption !== undefined && has("caption") ? { caption: fitCaption(caption) } : {}),
          cards: cards.filter((card) => has(CARD_ENTRY[card.kind])).map(fitCard),
          ...(status !== undefined && has("status") ? { status } : {}),
          ...(prefs !== undefined && takesPrefs ? { prefs: fitPrefs(prefs, capabilities) } : {}),
        },
      };
      break;
    }
  }
  return fitted === undefined || options.lineBytes === undefined ? fitted : fitToLine(fitted, options.lineBytes);
}

/** A speech frame with its track's levels and not its mouth shapes. */
function withoutShapes(frame: Extract<DisplayFrame, { type: "speech" }>): DisplayFrame {
  if (frame.track.shapes === undefined) return frame;
  const { shapes: _shapes, ...track } = frame.track;
  return { ...frame, track };
}

/** The bytes a frame's fields take on a line. */
function fieldBytes(frame: DisplayFrame): number {
  const { type: _type, ...fields } = frame;
  return utf8Bytes(JSON.stringify(fields));
}

/** `text` cut at a word until `fits` holds of it, the cut growing by what is still over: JSON escaping may add bytes. */
function shortenUntil(text: string, over: (candidate: string) => number): string | undefined {
  let candidate = text;
  for (let excess = over(candidate); excess > 0; excess = over(candidate)) {
    const shorter = cutToBytes(candidate, utf8Bytes(candidate) - excess);
    if (shorter === "" || shorter === candidate) return undefined;
    candidate = shorter;
  }
  return candidate;
}

/**
 * A frame cut to fit `bytes`: a caption's text shortened at a word; a card's body dropped, then its title shortened;
 * a scene's caption dropped, then its cards' bodies, then its cards, so the cue and the marks always reach the screen.
 * A caption or card that cannot be made to fit is not sent.
 */
function fitToLine(frame: DisplayFrame, bytes: number): DisplayFrame | undefined {
  if (fieldBytes(frame) <= bytes) return frame;
  // A track whose shapes do not fit moves the mouth by its levels alone.
  if (frame.type === "speech" && frame.track.shapes !== undefined) return fitToLine(withoutShapes(frame), bytes);
  if (frame.type === "caption") {
    const caption = frame.caption;
    const text = shortenUntil(
      caption.text,
      (candidate) => fieldBytes({ type: "caption", caption: { ...caption, text: candidate } }) - bytes,
    );
    return text === undefined ? undefined : { type: "caption", caption: { ...caption, text } };
  }
  if (frame.type === "card") {
    const { body: _body, ...bare } = frame.card;
    const title = shortenUntil(bare.title, (candidate) => fieldBytes({ type: "card", card: { ...bare, title: candidate } }) - bytes);
    return title === undefined ? undefined : { type: "card", card: { ...bare, title } };
  }
  if (frame.type === "scene") {
    const { caption: _caption, ...rest } = frame.scene;
    const noCaption: DisplayFrame = { type: "scene", scene: rest };
    if (fieldBytes(noCaption) <= bytes) return noCaption;
    const bare: DisplayFrame = {
      type: "scene",
      scene: {
        ...rest,
        cards: rest.cards.map((card) => {
          const { body: _body, ...without } = card;
          return without;
        }),
      },
    };
    if (fieldBytes(bare) <= bytes) return bare;
    const noCards: DisplayFrame = { type: "scene", scene: { ...rest, cards: [] } };
    return fieldBytes(noCards) <= bytes ? noCards : undefined;
  }
  return undefined;
}
