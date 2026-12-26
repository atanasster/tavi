import { LINK_WORDS_MAX_BYTES, type ClientEvent, type DeviceUtteranceResult, type LinkServerMessage, utf8Bytes } from "@tavi/contracts";
import type { Locale } from "@tavi/contracts/i18n";

/**
 * A person's words typed or spoken at a board, or asked by one of its buttons: taken to the owner, and the reply given
 * back as text to the board that asked and to no other, a piece at a time, and aloud where it was not typed. It never
 * approves anything, and nothing typed or answered is kept here.
 */

type Told = Extract<LinkServerMessage, { readonly type: "said" | "reply" }>;
type Outcome = Extract<Told, { readonly type: "said" }>["result"];
/** What is seen of a question: what the board that asked is told, and whether its turn waits for a person. */
export type ReplySeen = Told | { readonly type: "waits"; readonly on: boolean };

/** Something of a reply to be said aloud. */
export interface Aloud {
  readonly text: string;
  /** The household's, when it does not say. */
  readonly lang?: Locale;
  /** The part of the reply it is, as the owner counts them: it is told how much of that was heard. */
  readonly part?: { readonly taskId: string; readonly chunkIndex: number };
  /** It covers a silence, and is said only into one. */
  readonly filler?: true;
}

/** Words for the owner, and how whoever said them is told what became of them. */
interface Question {
  /** The board's own count of what it said, or one of the door's for a button. */
  readonly id: number;
  /** The presses there had been when it was said (`Replies.presses`); when it is asked, if that is not given. */
  readonly since?: number | undefined;
  /** Asks the owner; nothing when it is away or refuses. */
  readonly ask: () => Promise<DeviceUtteranceResult | undefined>;
  /** Tells the board that asked, while it is connected. */
  readonly tell: (told: Told) => void;
  /** Says it, where what was asked is answered aloud. */
  readonly aloud?: ((said: Aloud) => void) | undefined;
  /** Its turn `taskId` was answered to the end, and no press came since: what is said aloud of it may go on. */
  readonly answered?: ((taskId: string) => void) | undefined;
}

/** The replies one device is in the middle of. */
export interface Replies {
  readonly asked: (question: Question) => Promise<void>;
  /** An event the owner sent, of the subscription it came on. */
  readonly event: (event: ClientEvent, subscriptionId: string | undefined) => void;
  /**
   * A press: nothing more is said aloud of what was asked before it. With a reply under way, or one that was `sounding`
   * still, the owner is told; each reply ends as the owner ends it.
   */
  readonly cut: (sounding: boolean) => void;
  /** The owner ended what is said: what still comes of it is in text alone. */
  readonly silence: () => void;
  /** How many presses there were: a reply is not said aloud when one came after its question was. */
  readonly presses: () => number;
  /** Something was asked whose reply has not ended, and that waits for nobody. */
  readonly answering: () => boolean;
  /** The connection to the owner ended: every reply ends where it is. */
  readonly lost: () => void;
}

interface Reply {
  readonly question: Question;
  readonly taskId: string;
  /** A press came since: it is answered in text alone. */
  silent: boolean;
  pieces: number;
  /** Its turn waits for a person to approve something. */
  waits: boolean;
}

const OUTCOMES: Readonly<Record<DeviceUtteranceResult["kind"], Outcome>> = {
  turn: "turn",
  intent: "answered",
  ignored: "ignored",
  muted: "muted",
};

/** The most questions one device has under way: a board that asks on and on is told that the rest failed. */
const UNDER_WAY_MAX = 4;

/** `stop` has the owner end what runs in the device's chat; `saw` hears what becomes of each question. */
export function boardReplies(stop: () => Promise<unknown>, saw: (question: object, seen: ReplySeen) => void): Replies {
  const tell = (question: Question, told: Told): void => {
    question.tell(told);
    saw(question, told);
  };
  /** By the subscription each turn is followed on. */
  const open = new Map<string, Reply>();
  let asking = 0;
  /** Moves as the connection to the owner ends: what was asked before then is followed by nothing. */
  let era = 0;
  /** How many presses there were. */
  let presses = 0;
  /** Questions and presses go to the owner one after another: a press stops what was asked before it, and nothing after. */
  let line: Promise<unknown> = Promise.resolve();
  const inLine = async (work: () => Promise<unknown>): Promise<void> => {
    const done = line.then(work);
    line = done.catch(() => undefined);
    await done;
  };
  /** The last in line is a press: another adds nothing. */
  let stopping: object | undefined;
  /** While the owner's answer to a question is on its way: what came of subscriptions nobody has named yet. */
  let early: { readonly event: ClientEvent; readonly subscriptionId: string }[] | undefined;

  /** More of a reply; what the owner says apart is set apart by a space. */
  const words = (reply: Reply, text: string): void => {
    const line = plainLine(text);
    if (line === "") return;
    for (const piece of piecesOf(reply.pieces === 0 ? line : ` ${line}`)) {
      tell(reply.question, { type: "reply", id: reply.question.id, n: reply.pieces, text: piece, last: false });
      reply.pieces += 1;
    }
  };
  const aloud = ({ question, silent }: Reply, said: Aloud): void => {
    if (!silent && said.text.trim() !== "") question.aloud?.(said);
  };
  const end = ({ question, pieces }: Reply): void => tell(question, { type: "reply", id: question.id, n: pieces, text: "", last: true });
  const over = (subscriptionId: string, reply: Reply): void => {
    open.delete(subscriptionId);
    end(reply);
  };
  const follow = (event: ClientEvent, subscriptionId: string): void => {
    const reply = open.get(subscriptionId);
    if (reply === undefined) {
      early?.push({ event, subscriptionId });
      return;
    }
    switch (event.kind) {
      case "speech.chunk":
        // A filler covers a silence: there is none on a screen.
        if (event.filler === undefined) words(reply, event.text);
        aloud(reply, { text: event.text, lang: event.lang, ...aloudAs(event, reply.taskId) });
        return;
      case "approval.required":
        // What waits for a person is said to them, as a speaker would say it.
        words(reply, event.summary);
        // A card says it in words of its own.
        if (event.onCard !== true) aloud(reply, { text: event.summary });
        reply.waits = true;
        saw(reply.question, { type: "waits", on: true });
        return;
      case "approval.settled":
        reply.waits = false;
        saw(reply.question, { type: "waits", on: false });
        return;
      case "attempt.replaced":
        // Something else was asked while it waited: what comes from here on answers that.
        if (reply.waits && event.discarded === undefined) over(subscriptionId, reply);
        return;
      case "task.completed":
        over(subscriptionId, reply);
        if (!reply.silent) reply.question.answered?.(reply.taskId);
        return;
      case "task.failed":
      case "task.stopped":
        over(subscriptionId, reply);
    }
  };

  const silence = (): void => {
    presses += 1;
    for (const reply of open.values()) reply.silent = true;
  };

  return {
    asked: async (question) => {
      if (asking + open.size >= UNDER_WAY_MAX) return tell(question, { type: "said", id: question.id, result: "failed" });
      asking += 1;
      stopping = undefined;
      const { since = presses } = question;
      await inLine(async () => {
        const mine = era;
        early = [];
        const answer = await question.ask();
        const waited = early;
        early = undefined;
        asking -= 1;
        tell(question, { type: "said", id: question.id, result: answer === undefined ? "failed" : OUTCOMES[answer.kind] });
        const taskId = answer?.kind === "turn" ? answer.taskId : "";
        const reply: Reply = { question, taskId, silent: presses !== since, pieces: 0, waits: false };
        if (answer?.kind === "turn" && answer.subscriptionId !== undefined && mine === era) open.set(answer.subscriptionId, reply);
        else if (answer?.kind === "turn") end(reply);
        else if (answer?.kind === "intent") {
          words(reply, answer.text);
          aloud(reply, { text: answer.text, lang: answer.lang });
          end(reply);
        }
        for (const { event, subscriptionId } of waited) follow(event, subscriptionId);
      });
    },
    event: (event, subscriptionId) => {
      if (subscriptionId !== undefined) follow(event, subscriptionId);
    },
    silence,
    cut: (sounding) => {
      silence();
      if (stopping !== undefined || (asking + open.size === 0 && !sounding)) return;
      const mine = {};
      stopping = mine;
      void inLine(stop).finally(() => {
        if (stopping === mine) stopping = undefined;
      });
    },
    presses: () => presses,
    answering: () => asking > 0 || [...open.values()].some(({ waits }) => !waits),
    lost: () => {
      era += 1;
      if (early !== undefined) early = [];
      const ended = [...open.values()];
      open.clear();
      for (const reply of ended) end(reply);
    },
  };
}

/** What a piece of speech is, beside its words. */
const aloudAs = (
  { filler, phrase, chunkIndex }: Extract<ClientEvent, { readonly kind: "speech.chunk" }>,
  taskId: string,
): Pick<Aloud, "filler" | "part"> => {
  if (filler !== undefined || phrase === "stillWorking") return { filler: true };
  return phrase === undefined ? { part: { taskId, chunkIndex } } : {};
};

/** One line of words: each run of white space and control characters is a space, and half a character one that is missing. */
const plainLine = (text: string): string =>
  text
    .replaceAll(/\p{Surrogate}/gu, "\u{FFFD}")
    .replaceAll(/[\s\p{Cc}]+/gu, " ")
    .trim();

/** `text` in pieces a board takes: at most 512 bytes as JSON writes them, cut between characters. */
function piecesOf(text: string): readonly string[] {
  const pieces: string[] = [];
  let piece = "";
  let bytes = 0;
  for (const character of text) {
    const size = utf8Bytes(character) + (character === '"' || character === "\\" ? 1 : 0);
    if (bytes + size > LINK_WORDS_MAX_BYTES) {
      pieces.push(piece);
      [piece, bytes] = ["", 0];
    }
    piece += character;
    bytes += size;
  }
  return piece === "" ? pieces : [...pieces, piece];
}
