import { z } from "zod";

import { utf8Bytes } from "./content-label.js";
import {
  DEVICE_CARD_ANSWERS,
  DEVICE_CARD_NOTE_MAX,
  DEVICE_CARD_TITLE_MAX,
  DEVICE_LIVE_MAX,
  DEVICE_LIVE_STATES,
  DEVICE_NOTICE_ANSWERS,
  deviceBriefForms,
  deviceFiguresForms,
} from "./device-ipc.js";
import {
  arranges,
  DEVICE_ARRANGE,
  DEVICE_ARRANGE_MESSAGE,
  DEVICE_FILL,
  DEVICE_FILL_MESSAGE,
  DEVICE_PAGE_HOLDS_MAX,
  DEVICE_PAGES,
  DEVICE_PAGES_MAX,
  DEVICE_SEEN,
  fillsOne,
  type DevicePages,
} from "./device-pages.js";
import { EMBODIMENT_LIFECYCLES } from "./embodiment.js";
import { HOME_CHART_ASK, HomeChartSchema, type HomeChart } from "./home-charts.js";
import { DEVICE_SWITCH, DeviceHomeSchema, HomeDaySchema, HomePageSchema, type DeviceHome } from "./home-sensors.js";
import { SUPPORTED_LOCALES } from "./i18n.js";
import {
  AcceptMessageSchema,
  AppliedMessageSchema,
  CallMessageSchema,
  CancelMessageSchema,
  CatalogMessageSchema,
  EventMessageSchema,
  FaultsMessageSchema,
  ProgressMessageSchema,
  ResultMessageSchema,
  SetMessageSchema,
} from "./device-messages.js";
import { MatchValueSchema } from "./join.js";
import { LINK_HEALTH } from "./link-health.js";
import { definedOnly } from "./util.js";
import {
  LINK_MAX_LINE,
  LinkNameSchema,
  ManifestCapabilitySchema,
  ManifestDigestSchema,
  ManifestPieceMessageSchema,
  ReadingMessageSchema,
  ManifestWantMessageSchema,
  NamedMessageSchema,
  PeersMessageSchema,
  ReleasedMessageSchema,
} from "./link-manifest.js";
import { lineFields, motionChecksum, splitLine } from "./motion-protocol.js";
import { HALF_CHARACTER_MESSAGE, isWholeText, shownText } from "./shown-text.js";
import { JoinTokenSchema, RootCertificateSchema, ServerIdSchema, ServerNameSchema, UnitFactsSchema, UnitIdSchema } from "./units.js";

/**
 * The link: what a thin client (a board that senses, shows, plays and moves, and runs none of the thinking) and the
 * server it dials say to each other. Both transports carry the same messages, version 1 of them: over a secure
 * WebSocket a message is a text frame holding the object with its `type`, and pictures and sound are binary frames
 * with a 16-byte header; over a serial cable it is a line, framed as the motion line is, whose type is the line's.
 *
 * On the wire the server's side is called the hub (`welcome.hub`, a vector's `from`).
 */

export const LINK_VERSION = 1;
/** The most capabilities one client declares. */
export const LINK_MAX_CAPS = 16;
/** A serial line's length, in bytes with its newline left out: the least a client may name (the most is `LINK_MAX_LINE`), and what it is when it names none. */
export const LINK_MIN_LINE = 128;
export const LINK_DEFAULT_LINE = 512;
/** The most a tunnel carries in one message, in UTF-8 bytes: a screen's or a controller's own line. */
export const LINK_TUNNEL_MAX_BYTES = 64 * 1_024;
/** One message of a home's sensors, in UTF-8 bytes, and the most that one home takes. */
export const LINK_HOME_PIECE_BYTES = LINK_MAX_LINE;
export const LINK_HOME_PIECES_MAX = 22;
/** The most that one chart takes. */
export const LINK_CHART_PIECES_MAX = 3;
export const LINK_HOME_MESSAGE = "n is less than of";
/** Words for a person to read, or a person's own, in UTF-8 bytes. */
export const LINK_WORDS_MAX_BYTES = 512;

/** What a client can carry: `S` a serial board, `W` a Wi-Fi microcontroller, `L` a Linux board. */
export const LINK_CLASSES = ["S", "W", "L"] as const;
export type LinkClass = (typeof LINK_CLASSES)[number];
export const LINK_SENSOR_FAMILIES = ["presence", "range", "floor", "motion", "air", "light", "touch"] as const;
/** What a control is: a button, a button held to talk, a mute switch. */
export const LINK_CONTROLS = ["button", "talk", "mute"] as const;
/** Why one capability is refused, the rest of the client being taken. */
export const LINK_REFUSALS = ["class", "later", "malformed", "duplicate", "room"] as const;
/** Why a message, or a client, is refused. */
export const LINK_ERRORS = ["malformed", "checksum", "version", "token", "pair", "unknown", "order", "busy"] as const;
export type LinkErrorCode = (typeof LINK_ERRORS)[number];
/** Why a device that asks to be added is not: it could not be called back, too many ask at once, or a person said no. */
export const LINK_NOT_ASKED = ["unreachable", "full", "declined"] as const;
export type LinkNotAsked = (typeof LINK_NOT_ASKED)[number];
/** What became of a person's typed words. */
export const LINK_SAID = ["turn", "answered", "ignored", "muted", "failed"] as const;

const U32_MAX = 4_294_967_295;
const u32 = z.number().int().min(0).max(U32_MAX);
const printable = z.string().regex(/^[ -~]{1,32}$/);
const token = z.string().regex(/^[0-9a-f]{64}$/);
const lang = z.enum(SUPPORTED_LOCALES);
const bounded = (pattern: RegExp, most: number) =>
  z
    .string()
    .regex(pattern)
    .refine((text) => utf8Bytes(text) <= most, `at most ${String(most)} bytes`)
    .refine(isWholeText, HALF_CHARACTER_MESSAGE);
const words = (least: 0 | 1) =>
  bounded(least === 0 ? /^[^\u0000-\u001f\u007f-\u009f]*$/u : /^[^\u0000-\u001f\u007f-\u009f]+$/u, LINK_WORDS_MAX_BYTES);
/** One of the owner's own lines, carried as it is: never empty, never two in one. */
const tunnelled = bounded(/^[^\r\n]+$/, LINK_TUNNEL_MAX_BYTES);
/** A serial client's line, carried by its gateway as it is. */
const subLine = bounded(/^[\s\S]+$/, LINK_MAX_LINE);
const degrees = (most: number) => z.number().min(-most).max(most);
/** How many samples a second sound has on the link, each way: 16 bits, one channel. */
export const LINK_SOUND_RATE = 16_000;
const ONE_SOUND_RATE = z.literal(LINK_SOUND_RATE);

const cap = <const Kind extends string, Shape extends z.ZodRawShape>(kind: Kind, shape: Shape) =>
  z.strictObject({ type: z.literal("cap"), cap: z.literal(kind), ...shape });
const bare = <const Kind extends string>(kind: Kind) => cap(kind, {});

/** One thing a client has, declared after its `hello`. */
export const LinkCapabilitySchema = z.discriminatedUnion("cap", [
  /** A JPEG camera: its full still, and the small stream's most frames a second. */
  cap("camera", {
    id: LinkNameSchema,
    width: z.number().int().min(16).max(4_096),
    height: z.number().int().min(16).max(4_096),
    fps: z.number().int().min(1).max(30),
  }),
  /** A microphone; `echo` says whether the board takes its own speaker's sound out of it. */
  cap("audio.in", { id: LinkNameSchema, rate: ONE_SOUND_RATE, echo: z.enum(["board", "none"]) }),
  cap("audio.out", { id: LinkNameSchema, rate: ONE_SOUND_RATE }),
  /** It hears the wake word itself, and streams only the turn. */
  cap("wake", { word: printable }),
  cap("sensor", {
    id: LinkNameSchema,
    family: z.enum(LINK_SENSOR_FAMILIES),
    rateHz: z.number().gt(0).max(100),
    bearingDeg: degrees(180).optional(),
    pitchDeg: degrees(180).optional(),
    fieldDeg: z.number().min(0).max(360).optional(),
  }),
  cap("input", { id: LinkNameSchema, control: z.enum(LINK_CONTROLS) }),
  /** Lights that show what the device is doing; `confirm`: it has the light that says a person's yes is waited for. */
  cap("cue", { confirm: z.boolean() }),
  /** It carries the lines of serial clients plugged into it. */
  cap("gateway", { max: z.number().int().min(1).max(8) }),
  /** A screen's own frames, or a motion controller's own lines, carried by `line`. */
  cap("display", { id: LinkNameSchema }),
  cap("motion", { id: LinkNameSchema }),
  /** It runs on a battery of its own, whose level comes in `health`. */
  bare("battery"),
  /** It sends a person's typed words and shows the reply. */
  bare("text"),
  /** It is told the time and the language. */
  bare("clock"),
  /** It is told the short form of a spoken reply, a due reminder, the numbers kept in view, a card. */
  bare("brief"),
  bare("remind"),
  bare("live"),
  bare("card"),
  /** It has pages for the home's sensors, and is told how those are that a person lets it show. `any`: also what Tavi has no word for, and what is comfortable in each room. `things`: also what the home draws, and the lights of its room. */
  cap("home", { any: z.literal(true).optional(), things: z.literal(true).optional() }),
  /** It has a page for each thing it was asked for, `holds` of them on one at the most, and says which are looked at (`seen`). */
  cap("pages", { holds: z.number().int().min(1).max(DEVICE_PAGE_HOLDS_MAX) }),
  /** It has a manifest, which says what it is: declared last. */
  ManifestCapabilitySchema,
]);
export type LinkCapability = z.infer<typeof LinkCapabilitySchema>;
export type LinkCapabilityKind = LinkCapability["cap"];

const moved = { type: z.literal("input"), id: LinkNameSchema, ageMs: u32 };

/** What a client says. */
export const LinkClientMessageSchema = z.discriminatedUnion("type", [
  /** First on every connection. `link` names the link, so a board on the motion line is never mistaken for one here. */
  z
    .strictObject({
      type: z.literal("hello"),
      link: z.literal(LINK_VERSION),
      client: LinkNameSchema,
      class: z.enum(LINK_CLASSES),
      board: printable,
      /** How many `cap` messages follow. */
      caps: z.number().int().min(0).max(LINK_MAX_CAPS),
      maxLine: z.number().int().min(LINK_MIN_LINE).max(LINK_MAX_LINE).optional(),
      token: token.optional(),
      pair: z
        .string()
        .regex(/^[0-9]{6}$/)
        .optional(),
      /** What a unit joins its household with: good for one connection. */
      ticket: JoinTokenSchema.optional(),
      /** Which unit it is, of a client that has an id of its own. */
      unit: UnitFactsSchema.optional(),
    })
    .refine(
      ({ token: known, pair, ticket }) => [known, pair, ticket].filter((proof) => proof !== undefined).length <= 1,
      "a hello has one of a token, a pairing code and a ticket",
    )
    .refine(({ ticket, unit }) => ticket === undefined || unit !== undefined, "a ticket comes with the unit it lets in"),
  /**
   * In place of `hello`, of a unit with no home whose person picked this server: it asks to be called back at `port`, where it answers whoever
   * would join it. `commit` binds it to a value of its own that it has not said yet, for a number on its screen in place of a code.
   */
  z.strictObject({
    type: z.literal("asks"),
    link: z.literal(LINK_VERSION),
    unit: UnitIdSchema,
    port: z.number().int().min(1).max(65_535),
    commit: MatchValueSchema.optional(),
  }),
  /** The value it was bound to, once it has the server's: both can reckon the number now. */
  z.strictObject({ type: z.literal("reveal"), nonce: MatchValueSchema }),
  LinkCapabilitySchema,
  /** A sensor part's reading, taken `ageMs` ago by the client's own clock: `reading.type` says which kind. Only that it has a type is checked here: whoever takes the reading checks its fields first. */
  z.strictObject({ type: z.literal("sensor"), part: LinkNameSchema, ageMs: u32, reading: z.looseObject({ type: z.string() }) }),
  /** A reading that its manifest declares, by its id there: for what no family of parts reads. */
  ReadingMessageSchema,
  /** Something its manifest declares among its events, by its id there: how a sensor is that says a state (`device-states.ts`). */
  EventMessageSchema,
  /** The faults it has, of one of the lists its manifest declares, as it read them. */
  FaultsMessageSchema,
  /** What a list of its own holds, and what became of a call: only from a client whose manifest declares the tool. */
  CatalogMessageSchema,
  AcceptMessageSchema,
  ProgressMessageSchema,
  ResultMessageSchema,
  /** What is in force of a setting its manifest declares. */
  AppliedMessageSchema,
  /** A control moved. `heldMs`, with a release and only then, is by the board's own clock, so a slow network makes no tap a hold. */
  z.discriminatedUnion("event", [
    z.strictObject({ ...moved, event: z.enum(["press", "on", "off"]) }),
    z.strictObject({ ...moved, event: z.literal("release"), heldMs: u32 }),
  ]),
  z
    .strictObject({
      type: z.literal("health"),
      ...LINK_HEALTH,
    })
    .refine(
      (health) => health.batteryPct !== undefined || (health.charging === undefined && health.batteryMv === undefined),
      "charging and batteryMv come with batteryPct",
    ),
  z.strictObject({ type: z.literal("pong"), n: u32 }),
  /** A unit keeps the root it was sent beside its own, and trusts both: `root` is the SHA-256 of that certificate. */
  z.strictObject({ type: z.literal("trusts"), root: ManifestDigestSchema }),
  /** A unit is being reset: it erases what the household gave it, and is new again. */
  z.strictObject({ type: z.literal("leaving") }),
  /** It heard the wake word itself: the sound of turn `turn` follows. */
  z.strictObject({ type: z.literal("wake"), turn: u32, ageMs: u32 }),
  z.strictObject({ type: z.literal("turn"), turn: u32, event: z.literal("end") }),
  ManifestPieceMessageSchema,
  /** A gateway carrying one of its serial clients' lines, as it is. */
  z.strictObject({ type: z.literal("sub"), client: LinkNameSchema, line: subLine }),
  z.strictObject({ type: z.literal("line"), id: LinkNameSchema, text: tunnelled }),
  /** A person's words, typed or chosen, not heard. `id` is the client's own count on this connection. */
  z.strictObject({ type: z.literal("say"), id: u32, text: words(1), lang: lang.optional() }),
  /** What the person made of a reminder or a card shown to them. */
  z.strictObject({
    type: z.literal("answer"),
    id: LinkNameSchema,
    answer: z.enum([...DEVICE_NOTICE_ANSWERS, ...DEVICE_CARD_ANSWERS]).exclude(["said"]),
  }),
  /** The person opened the chart of one of the home's readings: its pieces (`chart`) say `id`. */
  z.strictObject({ type: z.literal("open"), id: u32, ...HOME_CHART_ASK }),
  /** The person switched one of the lights that the home has: that it is so, the next `home` says. */
  z.strictObject({ type: z.literal("switch"), ...DEVICE_SWITCH }),
  /** What is looked at, as that changes and once it is welcomed: only then is it told its pages. A page counts once it has stayed for a moment. */
  z.strictObject({ type: z.literal("seen"), ...DEVICE_SEEN }),
  /** What a person did with the pages there. */
  z.strictObject({ type: z.literal("arrange"), ...DEVICE_ARRANGE }).refine(arranges, DEVICE_ARRANGE_MESSAGE),
]);
export type LinkClientMessage = z.infer<typeof LinkClientMessageSchema>;

const card = <Kind extends z.ZodType, Shape extends z.ZodRawShape>(kind: Kind, shape: Shape) =>
  z.strictObject({
    type: z.literal("card"),
    id: LinkNameSchema,
    card: kind,
    note: shownText(DEVICE_CARD_NOTE_MAX).optional(),
    /** How long it is up. */
    seconds: z.number().int().min(1).max(600),
    ...shape,
  });
const cardTitle = shownText(DEVICE_CARD_TITLE_MAX);
const piece = { type: z.literal("reply"), id: u32, n: u32 };

/** What the server says. */
export const LinkServerMessageSchema = z.discriminatedUnion("type", [
  /** Pairing worked, or the ticket was good: the client keeps this token and says it from now on. */
  z.strictObject({ type: z.literal("paired"), token }),
  /** It is known, and a person has not said yet what it is to be: it stays connected, and is welcomed once one has. */
  z.strictObject({ type: z.literal("waiting") }),
  /**
   * To a unit that asks: who this is, and that it is shown to whoever may let it in, or why not. The connection is closed after it, but
   * where it has a `nonce`, the server's value for a number: then `reveal` is waited for.
   */
  z.strictObject({
    type: z.literal("asked"),
    server: ServerIdSchema,
    name: ServerNameSchema,
    refused: z.enum(LINK_NOT_ASKED).optional(),
    nonce: MatchValueSchema.optional(),
  }),
  /** Its number is shown to whoever may let it in. The connection is closed after it. */
  z.strictObject({ type: z.literal("numbered") }),
  z.strictObject({ type: z.literal("refuse"), id: LinkNameSchema, reason: z.enum(LINK_REFUSALS) }),
  z.strictObject({ type: z.literal("welcome"), room: LinkNameSchema, hub: z.literal(LINK_VERSION) }),
  /** To a unit: the root that is to take the place of the household's, told over a connection that the one it trusts vouches for. */
  z.strictObject({ type: z.literal("root"), root: RootCertificateSchema }),
  /** To a unit that is no part of the household any more: it erases what it was given. The connection is closed after it. */
  ReleasedMessageSchema,
  ManifestWantMessageSchema,
  NamedMessageSchema,
  PeersMessageSchema,
  /** `fatal`: the connection is closed after it. `seq`, on a cable: the line it refuses. */
  z.strictObject({ type: z.literal("error"), error: z.enum(LINK_ERRORS), fatal: z.boolean(), seq: u32.optional() }),
  z.strictObject({ type: z.literal("ping"), n: u32 }),
  z.strictObject({ type: z.literal("cue"), cue: z.enum(EMBODIMENT_LIFECYCLES), confirm: z.boolean() }),
  /** One full still, tagged `look`. */
  z.strictObject({ type: z.literal("look"), camera: LinkNameSchema, look: u32 }),
  /** The small stream at this rate; 0 stops it. */
  z.strictObject({ type: z.literal("stream"), camera: LinkNameSchema, fps: z.number().int().min(0).max(30) }),
  z.strictObject({ type: z.literal("listen"), on: z.boolean() }),
  /** Stop what the speaker is playing, now. */
  z.strictObject({ type: z.literal("hush") }),
  /** Run one of the tools its manifest declares, or stop one under way. */
  CallMessageSchema,
  CancelMessageSchema,
  /** The value wanted for one of the settings its manifest declares. */
  SetMessageSchema,
  z.strictObject({ type: z.literal("sub"), client: LinkNameSchema, line: subLine }),
  z.strictObject({ type: z.literal("line"), id: LinkNameSchema, text: tunnelled }),
  /** The owner's end of a tunnel closed. */
  z.strictObject({ type: z.literal("closed"), id: LinkNameSchema }),
  z.strictObject({ type: z.literal("said"), id: u32, result: z.enum(LINK_SAID) }),
  /** A piece of a reply, in order. Only the last may be empty: it ends a reply whose words were all sent. */
  z.discriminatedUnion("last", [
    z.strictObject({ ...piece, text: words(1), last: z.literal(false) }),
    z.strictObject({ ...piece, text: words(0), last: z.literal(true) }),
  ]),
  /** The time in seconds since 1970, UTC, and how far the server's zone is ahead of it now, in minutes. */
  z.strictObject({
    type: z.literal("clock"),
    unix: u32,
    offsetMin: z.number().int().min(-720).max(840),
    lang: lang.optional(),
  }),
  /** The one thing of a spoken reply worth keeping in view. `private`: held back until the person asks for it. */
  z.strictObject({ type: z.literal("brief"), brief: deviceBriefForms(shownText), private: z.boolean().optional() }),
  z.strictObject({ type: z.literal("remind"), id: LinkNameSchema, text: shownText(80), due: u32 }),
  /** Every number kept in view, in place of those before; none takes them off. */
  z.strictObject({
    type: z.literal("live"),
    numbers: z
      .array(
        z
          .strictObject({
            title: shownText(16),
            value: shownText(12),
            change: shownText(8).optional(),
            up: z.boolean().optional(),
            state: z.enum(DEVICE_LIVE_STATES),
            at: u32,
          })
          .refine((one) => (one.change === undefined) === (one.up === undefined), "change and up come together"),
      )
      .max(DEVICE_LIVE_MAX),
  }),
  /**
   * What it shows of the home's sensors, in place of all it showed: in pieces, one after another from `n` 0 to the last of
   * `of`, each with whole rooms, doors, alarms and so on in their order. It holds once the last has come. Nothing in it: nothing
   * is to be shown.
   */
  z
    .strictObject({
      type: z.literal("home"),
      n: z
        .number()
        .int()
        .min(0)
        .max(LINK_HOME_PIECES_MAX - 1),
      of: z.number().int().min(1).max(LINK_HOME_PIECES_MAX),
      kept: DeviceHomeSchema.shape.kept,
      measures: DeviceHomeSchema.shape.measures,
      comfortable: DeviceHomeSchema.shape.comfortable,
      rooms: DeviceHomeSchema.shape.rooms.optional(),
      doors: DeviceHomeSchema.shape.doors.optional(),
      alarms: DeviceHomeSchema.shape.alarms.optional(),
      power: DeviceHomeSchema.shape.power,
      draws: DeviceHomeSchema.shape.draws,
      lightsIn: DeviceHomeSchema.shape.lightsIn,
      lights: DeviceHomeSchema.shape.lights,
    })
    .refine(({ n, of }) => n < of, LINK_HOME_MESSAGE),
  /** The last day of a reading of the home's that is kept, in place of the one before. */
  z.strictObject({ type: z.literal("spark"), ...HomeDaySchema.shape }),
  /** The page of the home that it is to open now, since a person at its device asked for what is on it. */
  z.strictObject({ type: z.literal("page"), ...HomePageSchema.shape }),
  /**
   * The pages a person asked the device for, whole and in place of all before: in pieces, as a home's. `go` and `rest` name one of them, and
   * come with the last. A board shows none of its own instead, and takes off none of what is urgent.
   */
  z
    .strictObject({
      type: z.literal("pages"),
      n: z
        .number()
        .int()
        .min(0)
        .max(DEVICE_PAGES_MAX - 1),
      of: z.number().int().min(1).max(DEVICE_PAGES_MAX),
      ...DEVICE_PAGES,
    })
    .refine(({ n, of }) => n < of, LINK_HOME_MESSAGE),
  /** What one thing on a page shows, in place of what it showed. */
  z.strictObject({ type: z.literal("fill"), ...DEVICE_FILL }).refine(fillsOne, DEVICE_FILL_MESSAGE),
  /** The numbers of the answer that is being said, for a board with those pages to draw. `private`: as a brief's. */
  z.strictObject({ type: z.literal("figures"), figures: deviceFiguresForms(shownText), private: z.boolean().optional() }),
  /** The chart that was asked for as `id` (`open`), in pieces as a home comes: of a part that is in none, nothing is known. */
  z
    .strictObject({
      type: z.literal("chart"),
      id: u32,
      n: z
        .number()
        .int()
        .min(0)
        .max(LINK_CHART_PIECES_MAX - 1),
      of: z.number().int().min(1).max(LINK_CHART_PIECES_MAX),
      ...HomeChartSchema.shape,
    })
    .refine(({ n, of }) => n < of, LINK_HOME_MESSAGE),
  /** What the person is asked, or told was done, in place of any card before. */
  z.discriminatedUnion("card", [
    z.strictObject({ type: z.literal("card"), id: LinkNameSchema, card: z.literal("gone") }),
    card(z.enum(["ask", "careful"]), { title: cardTitle }),
    card(z.enum(["set", "undone", "app"]), { title: cardTitle.optional() }),
  ]),
]);
export type LinkServerMessage = z.infer<typeof LinkServerMessageSchema>;

type HomePiece = Extract<LinkServerMessage, { readonly type: "home" }>;
/** What a home is sent as: as few messages of `LINK_HOME_PIECE_BYTES` as hold it, each with whole ones of what it lists. */
export function linkHomePieces(home: DeviceHome): readonly HomePiece[] {
  // The longest numbers there are, so that a piece is no longer once it is known which of how many it is.
  const none: HomePiece = { type: "home", n: LINK_HOME_PIECES_MAX - 1, of: LINK_HOME_PIECES_MAX };
  const pieces: HomePiece[] = [
    { ...none, ...definedOnly({ kept: home.kept, comfortable: home.comfortable, power: home.power, lightsIn: home.lightsIn }) },
  ];
  for (const list of ["measures", "rooms", "doors", "alarms", "draws", "lights"] as const)
    for (const one of home[list] ?? []) {
      const last = pieces.at(-1) ?? none;
      const longer: HomePiece = { ...last, [list]: [...(last[list] ?? []), one] };
      if (utf8Bytes(JSON.stringify(longer)) <= LINK_HOME_PIECE_BYTES) pieces[pieces.length - 1] = longer;
      else pieces.push({ ...none, [list]: [one] });
    }
  return pieces.map((piece, n) => ({ ...piece, n, of: pieces.length }));
}

type PagesPiece = Extract<LinkServerMessage, { readonly type: "pages" }>;
/** What a list of pages is sent as: as few messages of `LINK_HOME_PIECE_BYTES` as hold it, each with whole pages. */
export function linkPagesPieces({ pages, ...which }: DevicePages): readonly PagesPiece[] {
  // As if each were the last, which says more.
  const none: PagesPiece = { type: "pages", n: DEVICE_PAGES_MAX - 1, of: DEVICE_PAGES_MAX, pages: [], ...which };
  const pieces: PagesPiece[] = [none];
  for (const page of pages) {
    const last = pieces.at(-1) ?? none;
    const longer: PagesPiece = { ...last, pages: [...last.pages, page] };
    if (last.pages.length === 0 || utf8Bytes(JSON.stringify(longer)) <= LINK_HOME_PIECE_BYTES) pieces[pieces.length - 1] = longer;
    else pieces.push({ ...none, pages: [page] });
  }
  return pieces.map(({ go: _go, rest: _rest, ...piece }, n) => ({
    ...piece,
    n,
    of: pieces.length,
    ...(n === pieces.length - 1 ? definedOnly(which) : {}),
  }));
}

type ChartPiece = Extract<LinkServerMessage, { readonly type: "chart" }>;
/** Every number of a part is cut to at most so many characters, so that the part is one message: no home has such a reading. */
const cutTo = (characters: number, reads: readonly (number | null)[]): (number | null)[] => {
  const most = 10 ** characters - 1;
  const least = 1 - 10 ** (characters - 1);
  return reads.map((read) => (read === null ? null : Math.min(most, Math.max(least, read))));
};
/** The hours of a week are more than the steps of a day, so that each has four characters: one that Tavi has no word for is told by a digit less, or two, where it has more. */
function hoursOf(hours: readonly (number | null)[], digits: number | undefined): Pick<HomeChart, "hours" | "digits"> {
  if (digits === undefined) return { hours: cutTo(4, hours) };
  let less = 0;
  let told = hours;
  while (told.some((read) => read !== null && (read > 9_999 || read < -999))) {
    less += 1;
    const by = 10 ** less;
    told = hours.map((read) => (read === null ? null : Math.round(read / by) + 0));
  }
  return { digits: digits - less, hours: [...told] };
}
/** What a chart is sent as: each part that is known in a message of its own, none longer than `LINK_HOME_PIECE_BYTES`. */
export function linkChartPieces(id: number, { digits, day, past, hours }: HomeChart): readonly ChartPiece[] {
  const parts: readonly HomeChart[] = [
    ...(day === undefined ? [] : [{ day: cutTo(5, day) }]),
    ...(past === undefined ? [] : [{ past }]),
    ...(hours === undefined ? [] : [hoursOf(hours, digits)]),
  ];
  const all = parts.length === 0 ? [{}] : parts;
  return all.map((part, n) => ({ type: "chart", id, n, of: all.length, ...definedOnly({ digits }), ...part }));
}

/** A message as it was read, or why it was not. */
export type ReadLinkMessage<Message> =
  | { readonly ok: true; readonly message: Message }
  | { readonly ok: false; readonly error: Extract<LinkErrorCode, "malformed" | "version"> };

/** Checks `value` as one of `schema`'s messages: a first message in a version this side does not speak is told so, whatever else it holds. */
function checked<Message>(value: unknown, schema: z.ZodType<Message>): ReadLinkMessage<Message> {
  const parsed = schema.safeParse(value);
  if (parsed.success) return { ok: true, message: parsed.data };
  const { type, link } = (typeof value === "object" && value !== null ? value : {}) as { readonly type?: unknown; readonly link?: unknown };
  return {
    ok: false,
    error: (type === "hello" || type === "asks") && typeof link === "number" && link !== LINK_VERSION ? "version" : "malformed",
  };
}

/** A WebSocket text frame as a message of the side it is from. */
export function readLinkMessage<Message>(text: string, schema: z.ZodType<Message>): ReadLinkMessage<Message> {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { ok: false, error: "malformed" };
  }
  return checked(value, schema);
}

/** A message as its serial line, without the newline. */
export function encodeLinkLine(seq: number, { type, ...fields }: LinkClientMessage | LinkServerMessage): string {
  const body = `${String(LINK_VERSION)} ${String(seq)} ${type} ${JSON.stringify(fields)}`;
  return `${body}*${motionChecksum(body)}`;
}

export type DecodedLinkLine<Message> =
  | { readonly ok: true; readonly seq: number; readonly message: Message }
  | { readonly ok: false; readonly error: Extract<LinkErrorCode, "malformed" | "checksum" | "version">; readonly seq?: number };

/**
 * A serial line as a message of the side it is from. A refusal names the line's number where it could be read. Lines
 * are cut from the stream by `motionLineReader`, which drops one over the connection's `maxLine` whole.
 */
export function decodeLinkLine<Message>(
  line: string,
  schema: z.ZodType<Message>,
  maxLine: number = LINK_DEFAULT_LINE,
): DecodedLinkLine<Message> {
  const split = splitLine(line, maxLine);
  if (!split.ok) return split;
  const { seq, version, type, json } = split;
  // A number an `error` could not name back.
  if (seq > U32_MAX) return { ok: false, error: "malformed" };
  if (version !== LINK_VERSION) return { ok: false, error: "version", seq };
  const fields = lineFields(json);
  // The line says its type; fields that name another are a line at odds with itself.
  if (fields === undefined || (fields["type"] ?? type) !== type) return { ok: false, error: "malformed", seq };
  const read = checked({ ...fields, type }, schema);
  return read.ok ? { ok: true, seq, message: read.message } : { ok: false, error: read.error, seq };
}

export const LINK_HEADER_BYTES = 16;
/** What a binary frame carries, by its byte: a still, the small stream, sound to the server, sound to play. */
export const LINK_CHANNELS = { still: 1, stream: 2, "sound-in": 3, "sound-out": 4 } as const;
export type LinkChannel = keyof typeof LINK_CHANNELS;
/** The largest picture, the owner's own limit, and a second of 16 kHz 16-bit mono sound. */
export const LINK_JPEG_MAX_BYTES = 512 * 1_024;
export const LINK_SOUND_MAX_BYTES = 32_000;
const LAST = 1;

/** A binary frame's header. */
export interface LinkHeader {
  readonly channel: LinkChannel;
  /** Which capability, by its place among the client's `cap` messages, from 0. */
  readonly slot: number;
  /** The last frame of a turn's sound. */
  readonly last: boolean;
  /** The sender's count of frames on this channel and slot, wrapping. */
  readonly tick: number;
  /** How long ago it was taken, by the sender's own clock. */
  readonly ageMs: number;
  /** A still's `look`, a turn's number for sound, else 0. */
  readonly ref: number;
}

export type LinkFrameError = "short" | "version" | "channel" | "flags" | "empty" | "not-jpeg" | "odd-length" | "too-large";

const channelOf = (byte: number): LinkChannel | undefined =>
  (Object.keys(LINK_CHANNELS) as LinkChannel[]).find((channel) => LINK_CHANNELS[channel] === byte);

/** A frame's header and what follows it, which `linkPayloadProblem` has yet to judge. */
export function decodeLinkHeader(
  frame: Uint8Array,
):
  | { readonly ok: true; readonly header: LinkHeader; readonly payload: Uint8Array }
  | { readonly ok: false; readonly error: LinkFrameError } {
  if (frame.byteLength < LINK_HEADER_BYTES) return { ok: false, error: "short" };
  const view = new DataView(frame.buffer, frame.byteOffset, LINK_HEADER_BYTES);
  if (view.getUint8(0) !== LINK_VERSION) return { ok: false, error: "version" };
  const channel = channelOf(view.getUint8(1));
  if (channel === undefined) return { ok: false, error: "channel" };
  const flags = view.getUint8(3);
  if ((flags & ~LAST) !== 0) return { ok: false, error: "flags" };
  return {
    ok: true,
    header: {
      channel,
      slot: view.getUint8(2),
      last: flags === LAST,
      tick: view.getUint32(4, true),
      ageMs: view.getUint32(8, true),
      ref: view.getUint32(12, true),
    },
    payload: frame.subarray(LINK_HEADER_BYTES),
  };
}

/** A header and its payload as one frame. */
export function encodeLinkFrame(header: LinkHeader, payload: Uint8Array): Uint8Array {
  const frame = new Uint8Array(LINK_HEADER_BYTES + payload.byteLength);
  const view = new DataView(frame.buffer);
  view.setUint8(0, LINK_VERSION);
  view.setUint8(1, LINK_CHANNELS[header.channel]);
  view.setUint8(2, header.slot);
  view.setUint8(3, header.last ? LAST : 0);
  view.setUint32(4, header.tick, true);
  view.setUint32(8, header.ageMs, true);
  view.setUint32(12, header.ref, true);
  frame.set(payload, LINK_HEADER_BYTES);
  return frame;
}

/** Why `channel` may not carry `payload`, if it may not: a picture is a JPEG, and sound is whole samples. */
export function linkPayloadProblem(channel: LinkChannel, payload: Uint8Array): LinkFrameError | undefined {
  if (payload.byteLength === 0) return "empty";
  if (channel === "still" || channel === "stream") {
    if (payload[0] !== 0xff || payload[1] !== 0xd8) return "not-jpeg";
    return payload.byteLength > LINK_JPEG_MAX_BYTES ? "too-large" : undefined;
  }
  if (payload.byteLength % 2 !== 0) return "odd-length";
  return payload.byteLength > LINK_SOUND_MAX_BYTES ? "too-large" : undefined;
}
