import type { DisplayCapabilities, DisplayCard, DisplayCatalogEntry, DisplayFrame, DisplayScene } from "@tavi/contracts";
import { utf8Bytes } from "@tavi/contracts";

/**
 * Fits the scene's frames to one screen, as a pure function: nothing for a catalog entry the screen lacks; a caption
 * cut at a word to its lines and columns, and to the bytes its line carries; Bulgarian transliterated for a screen
 * with no Cyrillic glyphs; and no `attend` or `speech` to a screen that does not animate. What a screen may see at all
 * (private words, a room with more than one person) is decided before this, by the hub.
 */

/** The Bulgarian streamlined system (2009), the official transliteration, letter by letter; a few Russian letters besides. */
const BULGARIAN_LATIN: Readonly<Record<string, string>> = {
  а: "a",
  б: "b",
  в: "v",
  г: "g",
  д: "d",
  е: "e",
  ж: "zh",
  з: "z",
  и: "i",
  й: "y",
  к: "k",
  л: "l",
  м: "m",
  н: "n",
  о: "o",
  п: "p",
  р: "r",
  с: "s",
  т: "t",
  у: "u",
  ф: "f",
  х: "h",
  ц: "ts",
  ч: "ch",
  ш: "sh",
  щ: "sht",
  ъ: "a",
  ь: "y",
  ю: "yu",
  я: "ya",
  ё: "yo",
  ы: "y",
  э: "e",
  // Ukrainian, Belarusian, Serbian and Macedonian letters, for text in those languages a reply may quote.
  є: "ye",
  і: "i",
  ї: "yi",
  ґ: "g",
  ў: "u",
  ђ: "dj",
  ј: "j",
  љ: "lj",
  њ: "nj",
  ћ: "c",
  џ: "dz",
  ѓ: "gj",
  ќ: "kj",
  ѕ: "dz",
};
/** What a Cyrillic letter with no Latin spelling here becomes: never a glyph the screen lacks. */
const UNKNOWN_LETTER = "?";

/** `text` in Latin letters: Cyrillic transliterated by the Bulgarian streamlined system, `-ия` at a word's end as `-ia`. */
export function transliterate(text: string): string {
  const isCapital = (letter: string) => letter !== "" && letter !== letter.toLowerCase();
  return text
    .replace(/([иИ])([яЯ])(?=$|[^\p{L}])/gu, (_match, i: string, ya: string) => `${isCapital(i) ? "I" : "i"}${isCapital(ya) ? "A" : "a"}`)
    .replace(/\p{Script=Cyrillic}/gu, (letter: string, offset: number, whole: string) => {
      const lower = letter.toLowerCase();
      const latin = BULGARIAN_LATIN[lower];
      if (latin === undefined) return UNKNOWN_LETTER;
      if (letter === lower) return latin;
      // A capital in a word of capitals is all capitals ("ЩЕ" as "SHTE", "НОЖ" as "NOZH"); else only its first letter.
      const inCapitals = isCapital(whole.charAt(offset + 1)) || isCapital(whole.charAt(offset - 1));
      return inCapitals ? latin.toUpperCase() : latin.charAt(0).toUpperCase() + latin.slice(1);
    });
}

const ELLIPSIS = "…";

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
    const last = line.join(" ");
    return [...done, `${last.slice(0, columns - 1)}${ELLIPSIS}`].filter((part) => part !== "").join(" ");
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
  let one = words[0] ?? "";
  while (one !== "" && utf8Bytes(`${one}${ELLIPSIS}`) > bytes) one = one.slice(0, -1);
  return one === "" ? "" : `${one}${ELLIPSIS}`;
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
}

/** Fits one frame to a screen: the frame as that screen is to be sent it, or nothing for it. */
export function fitToSink(frame: DisplayFrame, capabilities: DisplayCapabilities, options: FitOptions = {}): DisplayFrame | undefined {
  const has = (entry: DisplayCatalogEntry) => capabilities.catalog.includes(entry);
  const latinOnly = !capabilities.text.scripts.includes("cyrillic");
  const animates = capabilities.update === "fast";
  const text = (value: string) => (latinOnly ? transliterate(value) : value);
  const fitCaption = (caption: NonNullable<DisplayScene["caption"]>) => ({
    ...caption,
    text: cutToLines(text(caption.text), capabilities.text.lines, capabilities.text.columns),
  });
  const fitCard = (card: DisplayCard): DisplayCard => ({
    ...card,
    title: text(card.title),
    ...(card.body === undefined ? {} : { body: text(card.body) }),
    ...(card.choices === undefined ? {} : { choices: card.choices.map((choice) => ({ ...choice, label: text(choice.label) })) }),
  });

  let fitted: DisplayFrame | undefined;
  switch (frame.type) {
    case "cue":
      fitted = has("face") || has("status") ? frame : undefined;
      break;
    case "attend":
    case "speech":
      fitted = has("face") && animates ? frame : undefined;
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
    case "scene": {
      const { gaze, caption, cards, status, ...scene } = frame.scene;
      fitted = {
        type: "scene",
        scene: {
          ...scene,
          ...(gaze !== undefined && has("face") && animates ? { gaze } : {}),
          ...(caption !== undefined && has("caption") ? { caption: fitCaption(caption) } : {}),
          cards: cards.filter((card) => has(CARD_ENTRY[card.kind])).map(fitCard),
          ...(status !== undefined && has("status") ? { status } : {}),
        },
      };
      break;
    }
  }
  return fitted === undefined || options.lineBytes === undefined ? fitted : fitToLine(fitted, options.lineBytes);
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
