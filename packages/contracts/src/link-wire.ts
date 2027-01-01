import { z } from "zod";

import { callResult, CallRefSchema, u32 } from "./device-calls.js";
import { CLUSTERS, fromScale, isClusterName, toScale, type ClusterField, type ClusterValue } from "./clusters.js";
import type { DeviceDescription, DeviceSense } from "./device-description.js";
import { AcceptMessageSchema, CancelMessageSchema, ProgressMessageSchema } from "./device-messages.js";
import { settingApplied } from "./device-settings.js";
import {
  LINK_CLIENT_PLAIN,
  LINK_SERVER_PLAIN,
  LINK_WORDS_MAX_BYTES,
  LinkClientMessageSchema,
  LinkServerMessageSchema,
  type LinkClientMessage,
  type LinkServerMessage,
} from "./link.js";
import { MANIFEST_CALL_MAX_MS, type ManifestClaim } from "./link-manifest.js";
import { isValueOf, type PartAttribute, type ResolvedPart } from "./manifest-parts.js";
import { HALF_CHARACTER_MESSAGE, isWholeText } from "./shown-text.js";
import { definedOnly } from "./util.js";

/**
 * What the link carries, and what each of it says. On the wire a value, a press, a setting and a tool go by where they are
 * in the client's manifest, a path of three numbers (part, cluster, element), and a field of a command or an event by its
 * number: four kinds of message carry them all (`report`, `event`, `set` with `applied`, and `call` with what follows it).
 * Inside, both sides go by names (`link.ts`). `linkDevice` turns one into the other by the manifest, so nothing is
 * understood of a client before that is read.
 */

const pathSchema = z.string().regex(/^(?:0|[1-9][0-9]?)\/(?:0|[1-9][0-9]{0,9})\/(?:0|[1-9][0-9]{0,4})$/);
const words = z.string().max(LINK_WORDS_MAX_BYTES).refine(isWholeText, HALF_CHARACTER_MESSAGE);
const scalar = z.union([z.number(), z.boolean(), words]);
const entry = z.record(z.string(), z.union([scalar, z.array(scalar)]));
/** The most values of one message, and the most in a list. */
const VALUES_MAX = 16;
const LISTED_MAX = 64;
const listed = z.array(z.union([scalar, entry])).max(LISTED_MAX);
const few = [(all: object) => Object.keys(all).length <= VALUES_MAX, `at most ${String(VALUES_MAX)} keys`] as const;
/** By their numbers, the fields of a command or an event. */
const fields = z.record(z.string().regex(/^(?:0|[1-9][0-9]{0,2})$/), z.union([scalar, listed])).refine(...few);
/** A piece of a list that the client fills: which piece it is, and what is in it. */
const piece = z.looseObject({ n: u32, last: z.boolean() });

/** Values of its attributes as they are now, each by its path. */
export const ReportMessageSchema = z.strictObject({
  type: z.literal("report"),
  v: z.record(pathSchema, z.union([scalar, piece])).refine(...few),
  ageMs: u32,
});
/** Something that happened at one of its parts. */
export const HappenedMessageSchema = z.strictObject({ type: z.literal("event"), p: pathSchema, v: fields.optional(), ageMs: u32 });
/** The value wanted of one of its attributes. */
export const WriteMessageSchema = z.strictObject({ type: z.literal("set"), p: pathSchema, v: scalar, n: settingApplied.n.unwrap() });
/** The value in force of one that can be set. */
export const WrittenMessageSchema = z.strictObject({
  type: z.literal("applied"),
  p: pathSchema,
  v: scalar,
  status: settingApplied.status,
  reason: settingApplied.reason,
  n: settingApplied.n,
});
/** One of its commands. One with no `id` is not answered: a cue, the clock, a picture that is asked for. */
export const CommandMessageSchema = z.strictObject({
  type: z.literal("call"),
  p: pathSchema,
  v: fields.optional(),
  id: CallRefSchema.optional(),
  /** Only goes up: a device drops a call whose `n` is not above the last it took since it was welcomed. */
  n: u32.optional(),
  /** How long it stays worth starting, from when it is received. */
  ttlMs: z.number().int().min(1).max(MANIFEST_CALL_MAX_MS).optional(),
});
/** The end of a call that was taken: exactly one. */
export const ResultWireSchema = z.strictObject({
  type: z.literal("result"),
  id: CallRefSchema,
  outcome: callResult.outcome,
  ref: callResult.ref,
  reason: callResult.reason,
  /** What it answers, by the numbers of its fields. */
  v: fields.optional(),
  /** What it did, where that is not what was asked: by the numbers of the command's fields. */
  applied: fields.optional(),
  verified: callResult.verified,
  latched: callResult.latched,
});

export const LinkClientWireSchema = z.discriminatedUnion("type", [
  ...LINK_CLIENT_PLAIN,
  ReportMessageSchema,
  HappenedMessageSchema,
  WrittenMessageSchema,
  AcceptMessageSchema,
  ProgressMessageSchema,
  ResultWireSchema,
]);
export type LinkClientWire = z.infer<typeof LinkClientWireSchema>;
export const LinkServerWireSchema = z.discriminatedUnion("type", [
  ...LINK_SERVER_PLAIN,
  WriteMessageSchema,
  CommandMessageSchema,
  CancelMessageSchema,
]);
export type LinkServerWire = z.infer<typeof LinkServerWireSchema>;

/** One thing a client has, by which the server gives it work. */
export type LinkCapability =
  /** A JPEG camera: its full still, and the small stream's most frames a second. */
  | { readonly cap: "camera"; readonly id: string; readonly width: number; readonly height: number; readonly fps: number }
  /** A microphone; `echo` says whether the board takes its own speaker's sound out of it. */
  | { readonly cap: "audio.in"; readonly id: string; readonly rate: number; readonly echo: "board" | "none" }
  | { readonly cap: "audio.out"; readonly id: string; readonly rate: number }
  /** It hears the wake word itself, and streams only the turn. */
  | { readonly cap: "wake"; readonly word: string }
  | ({ readonly cap: "sensor"; readonly rateHz: number } & Omit<DeviceSense, "rateHz">)
  /** A button, a button held to talk, a mute switch. */
  | { readonly cap: "input"; readonly id: string; readonly control: "button" | "talk" | "mute" }
  /** Lights that show what the device is doing; `confirm`: it has the light that says a person's yes is waited for. */
  | { readonly cap: "cue"; readonly confirm: boolean }
  /** It carries the lines of serial clients plugged into it. */
  | { readonly cap: "gateway"; readonly max: number }
  /** A screen's own frames, or a motion controller's own lines, carried by `line`. */
  | { readonly cap: "display" | "motion"; readonly id: string }
  /** It runs on a battery of its own; it sends a person's typed words and shows the reply; it is told the time; and what its screen is told. */
  | { readonly cap: "battery" | "text" | "clock" | "brief" | "remind" | "live" | "card" }
  /** It has pages for the home's sensors. `any`: also what Tavi has no word for, and what is comfortable in each room. `things`: also what the home draws, and the lights of its room. */
  | { readonly cap: "home"; readonly any?: true; readonly things?: true }
  /** It has a page for each thing it was asked for, `holds` of them on one at the most, and says which are looked at (`seen`). */
  | { readonly cap: "pages"; readonly holds: number };
export type LinkCapabilityKind = LinkCapability["cap"];

/** What a picture is taken to be, of a camera that does not say. */
const CAMERA = { edge: 640, fps: 1 } as const;
/** How often a part that does not say so is taken to be read. */
const SENSE_HZ = 10;

/** One thing a client has, with the number of its part, by which a binary frame names it. */
export interface LinkSlot {
  readonly slot: number;
  readonly capability: LinkCapability;
}

/** What a client has, as its manifest says it. */
export function linkSlotsOf({ capabilities, parts }: DeviceDescription): readonly LinkSlot[] {
  const {
    hears,
    speaks,
    shows,
    pages,
    cards,
    clock,
    sees = [],
    moves = [],
    inputs = [],
    lights,
    power,
    senses = [],
    carries,
  } = capabilities;
  const numberOf = (id: string): number => parts.find((part) => part.id === id)?.number ?? 0;
  const at = (id: string, capability: LinkCapability): LinkSlot => ({ slot: numberOf(id), capability });
  const board = (capability: LinkCapability): LinkSlot => ({ slot: 0, capability });
  const fills = (what: string): boolean => pages?.fills.includes(what) === true;
  return [
    ...sees.map(({ id, width, height, maxEdge = CAMERA.edge, fps = CAMERA.fps }) =>
      at(id, { cap: "camera", id, width: width ?? maxEdge, height: height ?? maxEdge, fps }),
    ),
    ...(hears === undefined ? [] : [at(hears.id, { cap: "audio.in", id: hears.id, rate: hears.rateHz, echo: hears.echo })]),
    ...(hears?.word === undefined ? [] : [at(hears.id, { cap: "wake", word: hears.word })]),
    ...(speaks === undefined ? [] : [at(speaks.id, { cap: "audio.out", id: speaks.id, rate: speaks.rateHz })]),
    ...senses.map(({ rateHz = SENSE_HZ, ...sense }) => at(sense.id, { cap: "sensor", rateHz, ...sense })),
    ...inputs.map(({ id, talks }) => at(id, { cap: "input", id, control: talks === true ? "talk" : "button" })),
    // Its mute switch is the microphone's own, and goes by that part.
    ...(hears?.mutes === true ? [at(hears.id, { cap: "input", id: hears.id, control: "mute" })] : []),
    ...(lights === undefined ? [] : [board({ cap: "cue", confirm: lights.confirm })]),
    ...(carries === undefined ? [] : [board({ cap: "gateway", max: carries })]),
    ...(shows?.draws === true ? [at(shows.id, { cap: "display", id: shows.id })] : []),
    ...moves.flatMap(({ id, lines }) => (lines === true ? [at(id, { cap: "motion", id })] : [])),
    ...(power?.gauge === true ? [board({ cap: "battery" })] : []),
    ...(fills("replies") ? [board({ cap: "text" })] : []),
    ...(clock === true ? [board({ cap: "clock" })] : []),
    ...(fills("brief") ? [board({ cap: "brief" })] : []),
    ...(fills("live") ? [board({ cap: "live" })] : []),
    ...(cards === true ? [board({ cap: "remind" }), board({ cap: "card" })] : []),
    ...(fills("home")
      ? [board({ cap: "home", ...(fills("any") ? { any: true as const } : {}), ...(fills("things") ? { things: true as const } : {}) })]
      : []),
    ...(pages?.holds === undefined ? [] : [board({ cap: "pages", holds: pages.holds })]),
  ];
}

type Plain = Readonly<Record<string, unknown>>;
type Numbered = Record<string, unknown>;

/** One value as the wire has it: an `enum` by its place, and a number in the standard's steps. */
function wired(form: ClusterValue, value: unknown): unknown {
  if (Array.isArray(value)) return form.of === "enum" ? value.map((one) => placeIn(form, one)) : value;
  if (form.type === "enum") return placeIn(form, value);
  if (typeof value !== "number" || form.scale === undefined) return value;
  // A range of 254 steps is told in whole percent: its ends stay in it on the way back.
  return Math.min(form.max ?? Infinity, Math.max(form.min ?? -Infinity, toScale(form.scale, value)));
}
const placeIn = ({ values = [], numbers }: ClusterValue, value: unknown): number => {
  const place = values.indexOf(String(value));
  return numbers?.[place] ?? place;
};
/** The value that the wire has so; undefined for one that it cannot be. */
function unwired(form: ClusterValue, value: unknown): unknown {
  const named = (one: unknown): unknown =>
    typeof one === "number" ? form.values?.[form.numbers === undefined ? one : form.numbers.indexOf(one)] : undefined;
  if (Array.isArray(value)) {
    const all = form.of === "enum" ? value.map(named) : value;
    return form.type === "list" && !all.includes(undefined) ? all : undefined;
  }
  const said = form.type === "enum" ? named(value) : value;
  if (form.type === "list" || !isValueOf(form, said)) return undefined;
  return typeof said === "number" ? fromScale(form.scale, said) : said;
}

/** What each field of a command or an event is called inside: `{ Cue: "cue" }`. */
type Called = Readonly<Record<string, string>>;
export interface LinkBridge {
  /** Its message inside, with what is always so of it. */
  readonly type: string;
  readonly element: string;
  readonly called: Called;
  /** The key inside that names the part, of what a client may have several of. */
  readonly part?: string;
  /** What is always so of the message inside, or of the fields on the wire. */
  readonly inside?: Plain;
  readonly fixed?: Plain;
  /** It says when it happened. */
  readonly aged?: true;
}
const CARD = "Messages.PresentMessagesRequest";
/** The server's own calls, none of which is a tool. */
const CALLS: readonly LinkBridge[] = [
  { type: "cue", element: "Cue.Cue", called: { Cue: "cue", Confirm: "confirm" } },
  { type: "look", element: "Look.Look", called: { Look: "look" }, part: "camera" },
  { type: "stream", element: "Look.Stream", called: { Fps: "fps" }, part: "camera" },
  { type: "listen", element: "Hearing.Listen", called: { On: "on" } },
  { type: "hush", element: "Speech.Hush", called: {} },
  { type: "named", element: "Board.Named", called: { Handle: "handle", Name: "name", Area: "area" } },
  { type: "clock", element: "TimeSynchronization.SetUtcTime", called: { UtcTime: "unix", OffsetMin: "offsetMin", Language: "lang" } },
  { type: "remind", element: CARD, called: { MessageId: "id", MessageText: "text", StartTime: "due" }, fixed: { Kind: "remind" } },
  { type: "card", element: "Messages.CancelMessagesRequest", called: { MessageIds: "id" }, inside: { card: "gone" } },
  { type: "card", element: CARD, called: { MessageId: "id", MessageText: "title", Duration: "seconds", Kind: "card", Note: "note" } },
];
/** What happens at a client. */
const EVENTS: readonly LinkBridge[] = [
  {
    type: "input",
    element: "Switch.InitialPress",
    called: {},
    part: "id",
    inside: { event: "press" },
    fixed: { NewPosition: 1 },
    aged: true,
  },
  {
    ...{ type: "input", element: "Switch.ShortRelease", called: { HeldMs: "heldMs" }, part: "id" },
    ...{ inside: { event: "release" }, fixed: { PreviousPosition: 1 }, aged: true },
  },
  { type: "wake", element: "Hearing.Woke", called: { Turn: "turn" }, aged: true },
  { type: "turn", element: "Hearing.TurnEnded", called: { Turn: "turn" }, inside: { event: "end" } },
  { type: "say", element: "Pages.Typed", called: { Id: "id", Text: "text", Language: "lang" } },
  { type: "open", element: "Pages.Opened", called: { Id: "id", Room: "room", Reading: "reading", Ago: "ago" } },
  { type: "seen", element: "Pages.Seen", called: { Things: "things", Light: "light", Home: "home" } },
  { type: "arrange", element: "Pages.Arranged", called: { Do: "do", Page: "page", Thing: "thing", With: "with" } },
  { type: "switch", element: "Pages.Switched", called: { Light: "light", On: "on" } },
  { type: "answer", element: "Messages.MessageComplete", called: { MessageId: "id", ResponseId: "answer" } },
  { type: "leaving", element: "Board.Leaving", called: {} },
];

/** What a board says of itself every so often, by its attributes. */
const HEALTH = {
  "GeneralDiagnostics.UpTime": "uptime",
  "Board.Rssi": "rssi",
  "Board.HeapFree": "heapFree",
  "Board.TempC": "tempC",
  "PowerSource.BatPercentRemaining": "batteryPct",
  "PowerSource.BatVoltage": "batteryMv",
  "PowerSource.BatChargeState": "charging",
} as const;
/** How the standard says whether a battery charges: the door keeps that, and not whether it is full. */
export const CHARGING = { yes: "IsCharging", no: "IsNotCharging" } as const;
const HEALTH_AT = /* @__PURE__ */ new Map(
  Object.entries(HEALTH).flatMap(([name, figure]) => {
    const [cluster = "", attribute = ""] = name.split(".");
    const of = isClusterName(cluster) ? CLUSTERS[cluster] : undefined;
    const at = of?.attributes?.[attribute];
    return of === undefined || at === undefined ? [] : [[`${String(of.id)}/${String(at.id)}`, figure] as const];
  }),
);
/** Which figure of a board's health an attribute is, by its cluster's number and its own: for what goes by a description and has no manifest. */
export const healthFigureAt = (cluster: number, attribute: number): (typeof HEALTH)[keyof typeof HEALTH] | undefined =>
  HEALTH_AT.get(`${String(cluster)}/${String(attribute)}`);
/** A figure of a board's health, of what its attribute says. */
function figureOf(name: keyof typeof HEALTH, form: ClusterValue, sent: unknown): unknown {
  const value = unwired(form, sent);
  if (name === "PowerSource.BatPercentRemaining") return typeof value === "number" ? Math.round(value) : undefined;
  // It is kept in thousandths inside, too.
  if (name === "PowerSource.BatVoltage") return value === undefined ? undefined : sent;
  return name === "PowerSource.BatChargeState" ? value === CHARGING.yes : value;
}
function healthSent(name: keyof typeof HEALTH, form: ClusterValue, value: unknown): unknown {
  if (name === "PowerSource.BatVoltage") return value;
  return wired(form, name === "PowerSource.BatChargeState" ? (value === true ? CHARGING.yes : CHARGING.no) : value);
}

/** A message inside as it goes over the wire, or `nowhere` for what the client has no element for. */
export type Wired<Wire> = Wire | "nowhere";
/** What a message on the wire says: nothing, where it is of an element this manifest has not; `malformed`, where a value cannot be so. */
export type Unwired<Message> = readonly Message[] | "malformed";

/** A client by its manifest, as the link goes by it. */
export interface LinkDevice {
  readonly claim: ManifestClaim;
  readonly description: DeviceDescription;
  readonly slots: readonly LinkSlot[];
  readonly server: {
    readonly send: (message: LinkServerMessage) => Wired<LinkServerWire>;
    readonly read: (wire: LinkServerWire) => Unwired<LinkServerMessage>;
  };
  readonly client: {
    readonly send: (message: LinkClientMessage) => Wired<LinkClientWire>;
    readonly read: (wire: LinkClientWire) => Unwired<LinkClientMessage>;
  };
}

/** The types of messages that these are. */
const typesOf = (schemas: readonly z.ZodType[]): readonly string[] =>
  schemas.flatMap((schema) => {
    const { shape, options } = schema as unknown as {
      readonly shape?: { readonly type: z.ZodLiteral<string> };
      readonly options?: readonly z.ZodType[];
    };
    return shape === undefined ? typesOf(options ?? []) : [shape.type.value];
  });
const CLIENT_PLAIN: ReadonlySet<string> = new Set(typesOf(LINK_CLIENT_PLAIN));
const SERVER_PLAIN: ReadonlySet<string> = new Set(typesOf(LINK_SERVER_PLAIN));
/** A message that is on the wire as it is here, which each side can say and read before the manifest is known: undefined for any other. */
export const plainOfClient = (message: LinkClientWire): LinkClientMessage | undefined =>
  CLIENT_PLAIN.has(message.type) ? (message as LinkClientMessage) : undefined;
export const plainToClient = (message: LinkServerMessage): LinkServerWire | undefined =>
  SERVER_PLAIN.has(message.type) ? (message as LinkServerWire) : undefined;

/** Every element of the parts, by `Cluster.Element` and by its path. */
function elementsOf(parts: readonly ResolvedPart[]) {
  const attributes = new Map<string, { readonly name: string; readonly part: ResolvedPart; readonly attribute: PartAttribute }>();
  const commands = new Map<string, { readonly name: string; readonly part: ResolvedPart }>();
  const events = new Map<string, { readonly name: string; readonly part: ResolvedPart }>();
  for (const part of parts) {
    for (const [name, attribute] of part.attributes) attributes.set(attribute.path, { name, part, attribute });
    for (const [name, { path }] of part.commands) commands.set(path, { name, part });
    for (const [name, { path }] of part.events) events.set(path, { name, part });
  }
  return { attributes, commands, events };
}

/** Fields by their numbers, of what is said inside by the names `called`. */
function numbered(forms: ReadonlyMap<string, ClusterField>, called: Called, message: Plain, fixed: Plain = {}): Numbered {
  return Object.fromEntries(
    [...forms].flatMap(([name, form]) => {
      const value = fixed[name] ?? message[called[name] ?? ""];
      return value === undefined ? [] : [[String(form.id), wired(form, value)] as const];
    }),
  );
}
/** The other way round. One that is unknown is passed over; one that cannot be so gives nothing. */
function calledBy(forms: ReadonlyMap<string, ClusterField>, called: Called, sent: Plain): Plain | undefined {
  const found: Record<string, unknown> = {};
  for (const [name, form] of forms) {
    const value = sent[String(form.id)];
    const key = called[name];
    if (value === undefined || key === undefined) continue;
    const read = unwired(form, value);
    if (read === undefined) return undefined;
    found[key] = read;
  }
  return found;
}
const withoutEmpty = (v: Numbered): { readonly v?: Numbered } => (Object.keys(v).length === 0 ? {} : { v });
/** Flat values by names that both sides know, for what a tool takes and answers. */
const byNumber = (forms: ReadonlyMap<string, ClusterField>, values: Plain): Numbered =>
  Object.fromEntries(
    Object.entries(values).flatMap(([name, value]) => {
      const form = forms.get(name);
      return form === undefined ? [] : [[String(form.id), wired(form, value)] as const];
    }),
  );
function byName(forms: ReadonlyMap<string, ClusterField>, values: Plain): Plain | undefined {
  const found: Record<string, unknown> = {};
  for (const [number, value] of Object.entries(values)) {
    const [name, form] = [...forms].find(([, { id }]) => String(id) === number) ?? [];
    if (name === undefined || form === undefined) return undefined;
    const read = unwired(form, value);
    if (read === undefined) return undefined;
    found[name] = read;
  }
  return found;
}

/** Bridges between the names and the numbers of the client that has this manifest. */
export function linkDevice(claim: ManifestClaim, description: DeviceDescription): LinkDevice {
  const { parts, readings, events, settings, tools, catalogs, faults } = description;
  const elements = elementsOf(parts);
  const readingAt = new Map(readings.map((one) => [one.path, one]));
  const stateAt = new Map(
    events.flatMap((one) => (one.state === undefined ? [] : [[one.state.path, { ...one, state: one.state }] as const])),
  );
  const settingAt = new Map(settings.map((one) => [one.path, one]));
  const toolAt = new Map(tools.map((one) => [one.path, one]));
  const catalogAt = new Map(catalogs.map((one) => [one.path, one]));
  const faultAt = new Map(faults.map((one) => [one.path, one]));
  const formAt = (path: string): PartAttribute | undefined => elements.attributes.get(path)?.attribute;
  /** The tools of the calls that are under way, by their ids: a result is read by what its command answers. */
  const called = new Map<string, (typeof tools)[number]>();
  const isCalled = (id: string, tool: (typeof tools)[number]): void => {
    called.delete(id);
    called.set(id, tool);
    if (called.size > CALLS_MOST) called.delete(called.keys().next().value ?? "");
  };
  const partWith = (kind: "commands" | "events", element: string, id: unknown): ResolvedPart | undefined =>
    parts.find((part) => part[kind].has(element) && (id === undefined || (part.id ?? "board") === id));

  /** One of the fixed messages by its path and the numbers of its fields. */
  const bridged = (kind: "commands" | "events", bridges: readonly LinkBridge[], message: Plain): Numbered | undefined => {
    const bridge = bridges.find(
      ({ type, inside = {} }) => type === message["type"] && Object.entries(inside).every(([key, value]) => message[key] === value),
    );
    if (bridge === undefined) return undefined;
    const part = partWith(kind, bridge.element, bridge.part === undefined ? undefined : message[bridge.part]);
    const element = part?.[kind].get(bridge.element);
    if (element === undefined) return undefined;
    return { p: element.path, ...withoutEmpty(numbered(element.fields, bridge.called, message, bridge.fixed)) };
  };
  /** The other way round: undefined for what is none of them, null for what cannot be so. */
  const unbridged = (
    kind: "commands" | "events",
    bridges: readonly LinkBridge[],
    { p, v = {} }: { readonly p: string; readonly v?: Plain | undefined },
  ): { readonly bridge: LinkBridge; readonly message: Plain } | null | undefined => {
    const at = elements[kind].get(p);
    const element = at?.part[kind].get(at.name);
    if (at === undefined || element === undefined) return undefined;
    const isIt = ({ element: name, fixed = {} }: LinkBridge): boolean =>
      name === at.name &&
      // A reminder is told from a card by its kind; that a button stands at 1 is not looked at.
      Object.entries(fixed).every(([field, value]) => {
        const form = element.fields.get(field);
        return form?.type !== "enum" || unwired(form, v[String(form.id)]) === value;
      });
    const bridge = bridges.find(isIt);
    if (bridge === undefined) return undefined;
    const read = calledBy(element.fields, bridge.called, v);
    if (read === undefined) return null;
    const { type, inside = {}, part } = bridge;
    return { bridge, message: { type, ...inside, ...(part === undefined ? {} : { [part]: at.part.id ?? "board" }), ...read } };
  };

  const toClient = (message: LinkServerMessage): Wired<LinkServerWire> => {
    const plain = plainToClient(message);
    if (plain !== undefined) return plain;
    if (message.type === "cancel") return message;
    if (message.type === "call") {
      const tool = tools.find(({ name }) => name === message.tool);
      if (tool === undefined) return "nowhere";
      const { type, id, n, ttlMs } = message;
      isCalled(id, tool);
      return { type, p: tool.path, id, n, ttlMs, ...withoutEmpty(byNumber(tool.takes, message.input)) } as LinkServerWire;
    }
    if (message.type === "set") {
      const setting = settings.find(({ id }) => id === message.id);
      const form = setting === undefined ? undefined : formAt(setting.path);
      if (setting === undefined || form === undefined) return "nowhere";
      return { type: "set", p: setting.path, v: wired(form, message.value) as number, n: message.n };
    }
    const wire = bridged("commands", CALLS, message);
    return wire === undefined ? "nowhere" : ({ type: "call", ...wire } as LinkServerWire);
  };
  const fromServer = (wire: LinkServerWire): Unwired<LinkServerMessage> => {
    const checked = (message: Plain): Unwired<LinkServerMessage> => {
      const read = LinkServerMessageSchema.safeParse(message);
      return read.success ? [read.data] : "malformed";
    };
    if (wire.type === "set") {
      const setting = settingAt.get(wire.p);
      const form = formAt(wire.p);
      if (setting === undefined || form === undefined) return [];
      return checked({ type: "set", id: setting.id, value: unwired(form, wire.v), n: wire.n });
    }
    if (wire.type !== "call") return [wire as LinkServerMessage];
    const tool = toolAt.get(wire.p);
    if (tool !== undefined) {
      const input = byName(tool.takes, wire.v ?? {});
      if (wire.id !== undefined) isCalled(wire.id, tool);
      return checked({ type: "call", tool: tool.name, id: wire.id, n: wire.n, ttlMs: wire.ttlMs, input });
    }
    const said = unbridged("commands", CALLS, wire);
    if (said === null) return "malformed";
    return said === undefined ? [] : checked(said.message);
  };

  const fromClient = (message: LinkClientMessage): Wired<LinkClientWire> => {
    const report = (path: string | undefined, value: unknown, ageMs: number): Wired<LinkClientWire> =>
      path === undefined ? "nowhere" : ({ type: "report", v: { [path]: value }, ageMs } as LinkClientWire);
    switch (message.type) {
      case "reading": {
        const at = readings.find(({ id }) => id === message.id);
        const form = at === undefined ? undefined : formAt(at.path);
        return report(at?.path, form === undefined ? undefined : wired(form, message.value), message.ageMs);
      }
      case "event": {
        const at = [...stateAt.values()].find(({ id }) => id === message.id);
        const isOn = message.data?.["on"] === true;
        const is = at?.state.on[0];
        // A door that is open is false on the wire, and a leak true: what it is not is the other.
        return report(at?.state.path, isOn ? is : typeof is === "boolean" ? !is : 0, message.ageMs);
      }
      case "faults": {
        const { type: _type, list, ...rest } = message;
        return report(faults.find(({ id }) => id === list)?.path, rest, 0);
      }
      case "catalog": {
        const { type: _type, id: list, ...rest } = message;
        return report(catalogs.find(({ id }) => id === list)?.path, rest, 0);
      }
      case "applied": {
        const { id, value, ...rest } = message;
        const setting = settings.find((one) => one.id === id);
        const form = setting === undefined ? undefined : formAt(setting.path);
        if (setting === undefined || form === undefined) return "nowhere";
        return { ...rest, p: setting.path, v: wired(form, value) as number };
      }
      case "result": {
        const { output, applied, ...rest } = message;
        const tool = called.get(message.id);
        called.delete(message.id);
        const answered = tool === undefined || output === undefined ? {} : withoutEmpty(byNumber(tool.answers, output));
        const did = tool === undefined || applied === undefined ? {} : { applied: byNumber(tool.takes, applied) };
        return { ...rest, ...answered, ...did } as LinkClientWire;
      }
      case "health": {
        const { type: _type, ...figures } = message;
        const v: Numbered = {};
        for (const [path, { name, attribute }] of elements.attributes) {
          if (!Object.hasOwn(HEALTH, name)) continue;
          const which = name as keyof typeof HEALTH;
          const value = figures[HEALTH[which]];
          if (value !== undefined) v[path] = healthSent(which, attribute, value);
        }
        return { type: "report", v: v as Record<string, number>, ageMs: 0 };
      }
      case "input":
        if (message.event === "on" || message.event === "off") {
          const [path] = [...elements.attributes].find(([, { name }]) => name === "Hearing.Muted") ?? [];
          return report(path, message.event === "on", message.ageMs);
        }
        break;
      case "accept":
      case "progress":
        return message;
      default:
        break;
    }
    const plain = CLIENT_PLAIN.has(message.type) ? (message as LinkClientWire) : undefined;
    if (plain !== undefined) return plain;
    const wire = bridged("events", EVENTS, message);
    return wire === undefined ? "nowhere" : ({ type: "event", ...wire, ageMs: "ageMs" in message ? message.ageMs : 0 } as LinkClientWire);
  };

  /** What one value that is reported says inside; undefined for one that is of nothing here. */
  const reported = (path: string, value: unknown, ageMs: number): Plain | "malformed" | undefined => {
    const at = elements.attributes.get(path);
    if (at === undefined) return undefined;
    const { name, attribute } = at;
    const reading = readingAt.get(path);
    if (reading !== undefined) {
      const read = unwired(attribute, value);
      return read === undefined ? "malformed" : { type: "reading", id: reading.id, value: read, ageMs };
    }
    const state = stateAt.get(path);
    if (state !== undefined) {
      if (unwired(attribute, value) === undefined) return "malformed";
      return { type: "event", id: state.id, ageMs, data: { on: state.state.on.includes(value as number | boolean) } };
    }
    const list = catalogAt.get(path);
    if (list !== undefined) return { ...(value as Plain), type: "catalog", id: list.id };
    const codes = faultAt.get(path);
    if (codes !== undefined) return { ...(value as Plain), type: "faults", list: codes.id };
    if (name !== "Hearing.Muted") return undefined;
    return typeof value === "boolean" ? { type: "input", id: at.part.id ?? "board", event: value ? "on" : "off", ageMs } : "malformed";
  };
  const read = (wire: LinkClientWire): Unwired<LinkClientMessage> => {
    const checked = (all: readonly Plain[]): Unwired<LinkClientMessage> => {
      const messages: LinkClientMessage[] = [];
      for (const message of all) {
        const one = LinkClientMessageSchema.safeParse(message);
        if (!one.success) return "malformed";
        messages.push(one.data);
      }
      return messages;
    };
    switch (wire.type) {
      case "report": {
        const said: Plain[] = [];
        const health: Record<string, unknown> = {};
        for (const [path, value] of Object.entries(wire.v)) {
          const at = elements.attributes.get(path);
          if (at !== undefined && Object.hasOwn(HEALTH, at.name)) {
            const which = at.name as keyof typeof HEALTH;
            const figure = figureOf(which, at.attribute, value);
            if (figure === undefined) return "malformed";
            health[HEALTH[which]] = figure;
            continue;
          }
          const one = reported(path, value, wire.ageMs);
          if (one === "malformed") return one;
          if (one !== undefined) said.push(one);
        }
        // Whether it charges says nothing without how full it is.
        const { batteryPct, batteryMv, charging, ...others } = health;
        const battery = batteryPct === undefined ? {} : definedOnly({ batteryPct, batteryMv, charging });
        const figures = { ...others, ...battery };
        return checked([...said, ...(Object.keys(figures).length === 0 ? [] : [{ type: "health", ...figures }])]);
      }
      case "event": {
        const said = unbridged("events", EVENTS, wire);
        if (said === null) return "malformed";
        return said === undefined ? [] : checked([{ ...said.message, ...(said.bridge.aged === true ? { ageMs: wire.ageMs } : {}) }]);
      }
      case "applied": {
        const { p, v, ...rest } = wire;
        const setting = settingAt.get(p);
        const form = formAt(p);
        if (setting === undefined || form === undefined) return [];
        return checked([{ ...rest, id: setting.id, value: unwired(form, v) }]);
      }
      case "result": {
        const { v, applied, ...rest } = wire;
        const tool = called.get(wire.id);
        called.delete(wire.id);
        // A field that it does not declare is told to nobody.
        const output = tool === undefined || v === undefined ? undefined : byName(tool.answers, v);
        const did = tool === undefined || applied === undefined ? undefined : byName(tool.takes, applied);
        return checked([definedOnly({ ...rest, output, applied: did })]);
      }
      default:
        return [wire as LinkClientMessage];
    }
  };
  return {
    claim,
    description,
    slots: linkSlotsOf(description),
    server: { send: toClient, read: fromServer },
    client: { send: fromClient, read },
  };
}
/** The same tables for the other languages: `docs/schemas/clusters.json` holds them. */
export const LINK_BRIDGES = { calls: CALLS, events: EVENTS, health: HEALTH } as const;
/** How many calls' tools are remembered: more than any client has under way. */
const CALLS_MOST = 64;
