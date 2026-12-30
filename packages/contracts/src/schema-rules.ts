import { DEVICE_PROTOCOL_SINCE } from "./device-since.js";
import { DEVICE_STATE_KINDS } from "./device-states.js";
import { z } from "zod";

import {
  DEVICE_ANSWER_SCHEMAS,
  DEVICE_COMMANDS,
  DeviceDecideResultSchema,
  DeviceDiscoverySchema,
  DeviceDisplayResultSchema,
  DeviceEffectSchema,
  DeviceFrameResultSchema,
  DeviceInputResultSchema,
  DeviceInterruptResultSchema,
  DevicePartialResultSchema,
  DevicePayloadSchema,
  DeviceSensorResultSchema,
  DeviceClockResultSchema,
  DeviceSimulateResultSchema,
  DeviceSettingsResultSchema,
  DeviceSpokenResultSchema,
  DeviceBriefResultSchema,
  DeviceCallAnswerResultSchema,
  DeviceCardResultSchema,
  DeviceManifestResultSchema,
  DeviceNoticeResultSchema,
  DevicePagesResultSchema,
  DeviceTimingResultSchema,
  DeviceUtteranceResultSchema,
  DeviceWakeResultSchema,
  DeviceWatchResultSchema,
  SPEECH_SOURCE_MESSAGE,
  FIGURES_MESSAGE,
} from "./device-ipc.js";
import { DISPLAY_APPROVAL_ARM_MS, DisplayCapabilitiesSchema, DisplayFrameSchema, DisplayInputSchema } from "./display.js";
import { EmbodimentCueSchema, EmbodimentGazeSchema, MeasuredSpeechSchema, SpeechTrackSchema } from "./embodiment.js";
import { DeviceClientEventSchema } from "./events.js";
import { InspectEventSchema, InspectPayloadSchema, InspectSnapshotSchema, InspectWatchResultSchema, IpcInspectSchema } from "./inspect.js";
import { IpcEventSchema, IpcHelloSchema, IpcReadySchema, IpcRequestSchema, IpcResponseSchema } from "./ipc.js";
import { DEVICE_ARRANGE_MESSAGE, DEVICE_FILL_MESSAGE, DEVICE_HALVED_MESSAGE, DEVICE_PAGES_MESSAGE } from "./device-pages.js";
import { HomeChartSchema } from "./home-charts.js";
import { HOME_COMFORTABLE_MESSAGE, HOME_OTHER_MESSAGE, HOME_KEPT_MESSAGE } from "./home-sensors.js";
import { LinkClientMessageSchema, LinkServerMessageSchema, LINK_HOME_MESSAGE } from "./link.js";
import {
  DeviceManifestSchema,
  ManifestCatalogSchema,
  DraftManifestQuestionSchema,
  ManifestSettingSchema,
  DraftManifestStateSchema,
  MANIFEST_HOUSEHOLD_FIELDS,
  MANIFEST_HOUSEHOLD_WORDS,
  MANIFEST_RULES,
} from "./device-manifest.js";
import { DEVICE_MESSAGES } from "./device-messages.js";
import { ControllerMotionFrameSchema, MotionEnvelopeSchema, MotionLimitsSchema, OwnerMotionFrameSchema } from "./motion-protocol.js";
import { PackManifestSchema } from "./packs.js";
import { InviteSchema, PairingSchema, PersonSchema, SignInSchema } from "./people.js";
import { HintMishearing, HintPhrase, RECOGNITION_HINTS_BYTES_MESSAGE, RECOGNITION_HINTS_MAX_BYTES } from "./recognition-hints.js";
import { HALF_CHARACTER_MESSAGE } from "./shown-text.js";
import { RANGE_DISTANCE_MESSAGE, SENSOR_KINDS, SensorDataSchema, VISUAL_OBJECTS_MAX } from "./sensor-kinds.js";
import { TEXT_REF_DEPTH_MAX, TEXT_REF_PARAMS_MAX, TextRefSchema } from "./text-ref.js";
import { STALE_WEB_PATTERN_MESSAGE } from "./tool-policy.js";

/**
 * The device-facing contracts as JSON Schema (draft 2020-12), for a sidecar, firmware or screen written in another
 * language: `scripts/export-schemas.mjs` writes `docs/schemas/*.json` from `contractJsonSchemas()`, and a test fails
 * when the files are not what it gives now.
 *
 * JSON Schema cannot say everything Zod checks: a refinement (`.refine`, `.superRefine`) is code. So every
 * refinement in an exported schema has an entry in `SCHEMA_RULES`, written beside the node it constrains as
 * `x-tavi-rules`. A refinement with no
 * entry fails the export. A UTF-8 byte limit also gives `maxLength` (a code point is at least a byte, so the bound
 * holds), and a key limit `maxProperties`.
 *
 * Not on the owner's path: a subpath of its own (`@tavi/contracts/schema-rules`), loaded only by the export and its
 * tests.
 */

/** One refinement, named once: `rule` is its stable id, `text` what it requires. */
export interface SchemaRule {
  readonly rule: string;
  readonly text: string;
  /** The refinement's own message, or a pattern for a family of them (a byte limit per field). */
  readonly message?: string | RegExp;
  /** A refinement with no message (`.superRefine`): the schema that carries it. */
  readonly schema?: z.ZodType;
  /** A key limit the rule gives an object, as `maxProperties`, when its message does not say it ("at most N keys"). */
  readonly maxProperties?: number;
}

export const SCHEMA_RULES: readonly SchemaRule[] = [
  { rule: "utf8-bytes", text: "The string's UTF-8 encoding is at most the stated number of bytes.", message: /^at most \d+ bytes$/ },
  { rule: "max-keys", text: "At most the stated number of keys.", message: /^at most \d+ keys$/ },
  { rule: "device.utterance.words", text: "An utterance's text is not blank.", message: "an utterance needs words" },
  {
    rule: "device.source.direction-or-beam",
    text: "A speech source names an azimuthDeg, a beam, or both.",
    message: SPEECH_SOURCE_MESSAGE,
  },
  {
    rule: "device.hints.bytes",
    text: `The recognition hints are at most ${String(RECOGNITION_HINTS_MAX_BYTES)} bytes as JSON.`,
    message: RECOGNITION_HINTS_BYTES_MESSAGE,
  },
  {
    rule: "device.hints.phrase",
    text: "A hint's phrase is a name, not an instruction: a few words, no marks of a sentence or of code, no words that give orders.",
    schema: HintPhrase,
  },
  {
    rule: "device.hints.mishearing",
    text: "A hint's soundsLike is a mishearing, not an everyday word such as yes, no or stop.",
    schema: HintMishearing,
  },
  { rule: "device.manifests.unique", text: "No two manifests are of one board.", message: "a board has one manifest" },
  { rule: "link.home.kept", text: "A home names each kind of reading that is kept once.", message: HOME_KEPT_MESSAGE },
  {
    rule: "device.pages.named",
    text: "Each page, and each thing on them, has a number of its own; go and rest name one of the pages.",
    message: DEVICE_PAGES_MESSAGE,
  },
  {
    rule: "device.pages.halved",
    text: "In reading order the depths of a page's things are those of the leaves of one tree, each part halved whole: 0; or 1 and 1; or 1, 2 and 2.",
    message: DEVICE_HALVED_MESSAGE,
  },
  { rule: "device.fill.one", text: "A thing shows a price or a weather: one of the two, not both.", message: DEVICE_FILL_MESSAGE },
  {
    rule: "device.arrange.names",
    text: "remove names a page and nothing else; back a page or nothing; take a thing; move a thing, and a page or none for a new one; swap a thing and the one it changes places with.",
    message: DEVICE_ARRANGE_MESSAGE,
  },
  {
    rule: "device.figures.some",
    text: "An answer that is drawn has three days or two parts at the least, and not every one of them is nothing.",
    message: FIGURES_MESSAGE,
  },
  {
    rule: "device.home.others",
    text: "What a reading is now, rounded to its digits and as a whole number of them, is at most 30000 either way: 129000 is told by -1 digits, as 12900 tens.",
    message: HOME_OTHER_MESSAGE,
  },
  { rule: "link.home.comfortable", text: "What is comfortable begins under where it ends.", message: HOME_COMFORTABLE_MESSAGE },
  { rule: "device.cameras.unique", text: "No two cameras share an id.", message: "camera ids are unique" },
  {
    rule: "device.sensor.event-or-kind",
    text: "A sensor observation names exactly one of event and kind.",
    message: "a sensor observation names its event or its kind, one of the two",
  },
  {
    rule: "motion.hello.limits",
    text: "A controller hello before version 4 names its limits.",
    message: "a controller before version 4 names its limits",
  },
  {
    rule: "motion.hello.display",
    text: "Only a version 4 controller hello has a display.",
    message: "only a version 4 controller has a screen",
  },
  {
    rule: "text.whole",
    text: "The string holds no half of a surrogate pair.",
    message: HALF_CHARACTER_MESSAGE,
  },
  {
    rule: "link.hello.proof",
    text: "A client's hello has at most one of a token, a pairing code and a ticket.",
    message: "a hello has one of a token, a pairing code and a ticket",
  },
  {
    rule: "link.home.piece",
    text: "A piece of a home, or of a chart, is one of as many as it says: n is less than of.",
    message: LINK_HOME_MESSAGE,
  },
  {
    rule: "link.hello.unit",
    text: "A client's hello with a ticket has its unit.",
    message: "a ticket comes with the unit it lets in",
  },
  {
    rule: "link.health.battery",
    text: "A client's charging and batteryMv come only beside its batteryPct.",
    message: "charging and batteryMv come with batteryPct",
  },
  {
    rule: "link.live.moved",
    text: "A number's change and up come together, or neither does.",
    message: "change and up come together",
  },
  {
    rule: "manifest.unique",
    text: "Ids, names and values are unique within their list: every list of ids, names, values, answers, stages, faults, goals, gestures and required inputs. A reading's id, an event's and a tool's name are each unique in the whole manifest, its parts included.",
    message: MANIFEST_RULES.unique,
  },
  {
    rule: "manifest.range",
    text: "A least value is not above its greatest (a pattern's {least,most} included), and a default is one of the values allowed.",
    message: MANIFEST_RULES.range,
  },
  { rule: "manifest.tool.required", text: "A tool requires only properties it has.", message: MANIFEST_RULES.required },
  { rule: "manifest.tool.from", text: "A property's from names one of the manifest's catalogs.", message: MANIFEST_RULES.catalog },
  {
    rule: "manifest.every",
    text: "A reading's everyS.setting names one of the manifest's settings, an integer whose unit is s.",
    message: MANIFEST_RULES.every,
  },
  {
    rule: "manifest.corrected",
    text: "A reading's correctedBy names one of the manifest's settings, an integer or a number whose unit is the reading's.",
    message: MANIFEST_RULES.corrected,
  },
  {
    rule: "manifest.refreshed",
    text: "A reading's refreshedBy names one of the manifest's tools, of class read, that requires no input.",
    message: MANIFEST_RULES.refreshed,
  },
  {
    rule: "manifest.state",
    text: `An event whose kind is a sensor's state (${DEVICE_STATE_KINDS.join(", ")}) has an id that no reading of the manifest has, its parts included.`,
    message: MANIFEST_RULES.state,
  },
  {
    rule: "manifest.comes",
    text: "A manifest whose reach, or that of a part of it, has the mode comes has no event of the kinds safety.water, safety.smoke and safety.co.",
    message: MANIFEST_RULES.comes,
  },
  { rule: "manifest.tool.read-only", text: "A tool whose readOnlyHint is true is of class read.", message: MANIFEST_RULES.readOnly },
  { rule: "display.catalog.unique", text: "Catalog entries are unique.", message: "catalog entries are unique" },
  { rule: "display.text.sizes-order", text: "Text sizes are smallest first, each once.", message: "sizes are smallest first, each once" },
  {
    rule: "display.text.sizes-default",
    text: "The first text size is the default one: its lines and columns are text.lines and text.columns.",
    message: "the first text size is the default one, whose grid is text.lines and text.columns",
  },
  {
    rule: "display.card.approval-slot",
    text: "A card takes the approval slot exactly when its kind is approval.",
    message: "an approval and only an approval takes the approval slot",
  },
  {
    rule: "display.card.tainted",
    text: "A tainted card never takes the approval slot.",
    message: "a tainted card never takes the approval slot",
  },
  {
    rule: "display.card.approval-arm",
    text: `An approval card's armMs is at least ${String(DISPLAY_APPROVAL_ARM_MS)}.`,
    message: "an approval is armed for at least DISPLAY_APPROVAL_ARM_MS",
  },
  {
    rule: "display.card.choices",
    text: "A card has choices exactly when its kind is choice.",
    message: "a choice card, and only one, has choices",
  },
  { rule: "display.card.choice-ids", text: "A card's choice ids are unique.", message: "choice ids are unique" },
  { rule: "display.clear.card-id", text: "Only a clear of a card names a cardId.", message: "only a card is cleared by its id" },
  { rule: "display.scene.slots", text: "A scene has at most one card per slot.", message: "one card a slot" },
  { rule: "display.scene.card-ids", text: "A scene's card ids are unique.", message: "card ids are unique" },
  {
    rule: "display.input.card",
    text: "An accept, decline, cancel or select names its card.",
    message: "an answer names its card",
  },
  {
    rule: "display.input.choice",
    text: "An input names a choiceId exactly when its action is select.",
    message: "a select, and only a select, names a choice",
  },
  {
    rule: "sensor.visual-objects",
    text: `At most ${String(VISUAL_OBJECTS_MAX)} objects are named, and a zone key (<label>Zone) only beside its label.`,
    schema: SENSOR_KINDS["visual.objects"].data,
  },
  { rule: "sensor.range-distance", text: "A range reading names exactly one of distanceMm and noReturn.", message: RANGE_DISTANCE_MESSAGE },
  {
    rule: "text-ref.params",
    text: `A text reference has at most ${String(TEXT_REF_PARAMS_MAX)} parameters.`,
    message: "too many parameters",
    maxProperties: TEXT_REF_PARAMS_MAX,
  },
  { rule: "text-ref.depth", text: `A text reference nests at most ${String(TEXT_REF_DEPTH_MAX)} deep.`, message: "nested too deeply" },
  {
    rule: "tool-pattern.web",
    text: 'A tool pattern is not a dotted "web." one: web_search, web_fetch or web_* name those tools.',
    message: STALE_WEB_PATTERN_MESSAGE,
  },
  {
    rule: "plain-text.line",
    text: "One line of plain text, not blank once the white space at its ends is trimmed: no line break, control character or bidirectional formatting character.",
    message: "one line, with no control or bidirectional characters",
  },
  {
    rule: "people.name.visible",
    text: "A person's name has at least one character that shows.",
    message: "a name needs a character that shows",
  },
  {
    rule: "time-zone",
    text: "A time zone: a name or alias in the IANA database, or a UTC offset such as +02:00.",
    message: "expected an IANA time zone such as Europe/Berlin",
  },
  {
    rule: "packs.ids",
    text: "Pack ids are unique, and every id a profile, needs or uses names is a listed pack's.",
    schema: PackManifestSchema,
  },
];

/** One JSON Schema file: its name, what it holds, and the schemas in its `$defs` by id. */
interface SchemaFile {
  readonly file: string;
  readonly title: string;
  readonly description: string;
  readonly defs: Readonly<Record<string, z.ZodType>>;
  /** More, written at the top of the file as it is. */
  readonly extra?: Readonly<Record<string, unknown>>;
}

/** The answer schemas by id, so a shared one is one `$def`. */
const DEVICE_ANSWERS: Readonly<Record<string, z.ZodType>> = {
  DeviceWakeResult: DeviceWakeResultSchema,
  DeviceUtteranceResult: DeviceUtteranceResultSchema,
  DevicePartialResult: DevicePartialResultSchema,
  DeviceInterruptResult: DeviceInterruptResultSchema,
  DeviceSpokenResult: DeviceSpokenResultSchema,
  DeviceBriefResult: DeviceBriefResultSchema,
  DeviceNoticeResult: DeviceNoticeResultSchema,
  DevicePagesResult: DevicePagesResultSchema,
  DeviceCardResult: DeviceCardResultSchema,
  HomeChart: HomeChartSchema,
  DeviceCallAnswerResult: DeviceCallAnswerResultSchema,
  DeviceManifestResult: DeviceManifestResultSchema,
  DeviceTimingResult: DeviceTimingResultSchema,
  DeviceDecideResult: DeviceDecideResultSchema,
  DeviceSettingsResult: DeviceSettingsResultSchema,
  DeviceWatchResult: DeviceWatchResultSchema,
  DeviceDisplayResult: DeviceDisplayResultSchema,
  DeviceInputResult: DeviceInputResultSchema,
  DeviceFrameResult: DeviceFrameResultSchema,
  DeviceSensorResult: DeviceSensorResultSchema,
  DeviceSimulateResult: DeviceSimulateResultSchema,
  DeviceClockResult: DeviceClockResultSchema,
};

const idOfAnswer = (schema: z.ZodType): string => {
  const found = Object.entries(DEVICE_ANSWERS).find(([, answer]) => answer === schema);
  if (found === undefined) throw new Error("a device answer schema has no id");
  return found[0];
};

/** A request on `device.sock`: only its commands, and never a `caller`, which only the web bridge names. Its `device` payload is `DevicePayload` in `device.schema.json`. */
const DeviceRequestSchema = IpcRequestSchema.omit({ caller: true }).extend({ command: z.enum(DEVICE_COMMANDS) });
/** An event frame on `device.sock`: only the events an owner sends a device. */
const DeviceEventFrameSchema = IpcEventSchema.extend({ event: DeviceClientEventSchema });

const sensorKindId = (kind: string): string => `SensorKind.${kind}`;

export const SCHEMA_FILES: readonly SchemaFile[] = [
  {
    file: "device.schema.json",
    title: "Tavi device socket: payloads, answers and events",
    description:
      "What a device's sidecar sends the owner on device.sock (DevicePayload, the device command's payload), what the owner answers each action with (x-tavi-answers), and the events it sends a device (DeviceEvent).",
    defs: {
      DevicePayload: DevicePayloadSchema,
      ...DEVICE_ANSWERS,
      DeviceEffect: DeviceEffectSchema,
      DeviceEvent: DeviceClientEventSchema,
      DeviceDiscovery: DeviceDiscoverySchema,
    },
    extra: {
      "x-tavi-answers": Object.fromEntries(
        Object.entries(DEVICE_ANSWER_SCHEMAS).map(([action, schema]) => [action, `#/$defs/${idOfAnswer(schema)}`]),
      ),
    },
  },
  {
    file: "device-wire.schema.json",
    title: "Tavi device socket: frames",
    description:
      "The newline-delimited JSON frames on device.sock: the client's hello and request, the owner's ready, response and event. ",
    defs: {
      Hello: IpcHelloSchema,
      Ready: IpcReadySchema,
      Request: DeviceRequestSchema,
      Response: IpcResponseSchema,
      EventFrame: DeviceEventFrameSchema,
      TextRef: TextRefSchema,
    },
  },
  {
    file: "link.schema.json",
    title: "Tavi link: a thin client and the server it dials",
    description:
      "Version 1 of the link's messages, each way, as a WebSocket text frame holds them, with their type. A serial line carries the same fields without it, the type being the line's.",
    defs: { LinkClientMessage: LinkClientMessageSchema, LinkServerMessage: LinkServerMessageSchema },
  },
  {
    file: "device-manifest.schema.json",
    title: "Tavi device manifest: what a model of device declares of itself",
    description:
      "Version 1 of the manifest a device is built with, the same on every unit of a model. It is sent, hashed and pinned as its RFC 8785 canonical bytes, at most 8,192 of them, and one that holds a household's field anywhere is refused: a key that is one of x-tavi-household-fields, or holds one of x-tavi-household-words, once it is in lower case and every character but a to z and 0 to 9 is out of it. The name and the inputSchema of a tool of the manifest's, or of a part's, are the maker's and are not looked at. A key __proto__ is refused anywhere, as invalid. A definition whose name begins Draft may still change.",
    defs: {
      DeviceManifest: DeviceManifestSchema,
      DraftManifestState: DraftManifestStateSchema,
      ManifestCatalog: ManifestCatalogSchema,
      ManifestSetting: ManifestSettingSchema,
      DraftManifestQuestion: DraftManifestQuestionSchema,
    },
    extra: { "x-tavi-household-fields": MANIFEST_HOUSEHOLD_FIELDS, "x-tavi-household-words": MANIFEST_HOUSEHOLD_WORDS },
  },
  {
    file: "device-messages.schema.json",
    title: "Tavi device messages: a manifest, a name, calls, readings and a join",
    description:
      "What a device with a manifest and its server say to each other, and what is said while a device joins a household. A definition whose name begins Draft may still change.",
    defs: Object.fromEntries(DEVICE_MESSAGES.map(({ schemaName, schema }) => [schemaName, schema])),
  },
  {
    file: "motion.schema.json",
    title: "Tavi motion line",
    description:
      "The frames on the line between the owner and a motion controller, each way, and the limits and envelope a controller names.",
    defs: {
      OwnerMotionFrame: OwnerMotionFrameSchema,
      ControllerMotionFrame: ControllerMotionFrameSchema,
      MotionLimits: MotionLimitsSchema,
      MotionEnvelope: MotionEnvelopeSchema,
    },
  },
  {
    file: "display.schema.json",
    title: "Tavi screens",
    description: "The frames a screen is sent, what a screen says it can show, and what a person did on it.",
    defs: { DisplayFrame: DisplayFrameSchema, DisplayCapabilities: DisplayCapabilitiesSchema, DisplayInput: DisplayInputSchema },
  },
  {
    file: "embodiment.schema.json",
    title: "Tavi embodiment cues",
    description: "What the agent's body is told: the cue, where to attend, and the speech track a mouth and a head move with.",
    defs: {
      EmbodimentCue: EmbodimentCueSchema,
      EmbodimentGaze: EmbodimentGazeSchema,
      SpeechTrack: SpeechTrackSchema,
      MeasuredSpeech: MeasuredSpeechSchema,
    },
  },
  {
    file: "sensors.schema.json",
    title: "Tavi sensor kinds",
    description: "An observation's data on the wire (SensorData), and each sensor kind's own data (x-tavi-kinds).",
    defs: {
      SensorData: SensorDataSchema,
      ...Object.fromEntries(Object.entries(SENSOR_KINDS).map(([kind, { data }]) => [sensorKindId(kind), data])),
    },
    extra: { "x-tavi-kinds": Object.fromEntries(Object.keys(SENSOR_KINDS).map((kind) => [kind, `#/$defs/${sensorKindId(kind)}`])) },
  },
  {
    file: "inspect.schema.json",
    title: "Tavi inspector feed",
    description:
      "The inspect command on the owner's own socket (InspectPayload), a watch's answer (InspectWatchResult), the inspect frames it carries (InspectFrame), each with one InspectEvent, and a snapshot's answer (InspectSnapshot): ids and numbers, never text a person or a model wrote.",
    defs: {
      InspectPayload: InspectPayloadSchema,
      InspectWatchResult: InspectWatchResultSchema,
      InspectFrame: IpcInspectSchema,
      InspectEvent: InspectEventSchema,
      InspectSnapshot: InspectSnapshotSchema,
    },
  },
  {
    file: "people.schema.json",
    title: "Tavi people and sign-ins",
    description:
      "A household hub's people (Person), the devices signed in (SignIn), its single-use links (Invite) and a device waiting to be let in (Pairing). None carries a password, a token or a digest of one.",
    defs: { Person: PersonSchema, SignIn: SignInSchema, Invite: InviteSchema, Pairing: PairingSchema },
  },
  {
    file: "packs.schema.json",
    title: "Tavi capability packs",
    description: "packs.json in a release folder: the packs, their packages and costs, and each install shape's packs.",
    defs: { PackManifest: PackManifestSchema },
  },
];

/** The custom checks a node carries, each with its message when it has one. */
function customChecksOf(schema: unknown): readonly { readonly message: string | undefined }[] {
  const checks = (schema as { _zod?: { def?: { checks?: unknown } } })._zod?.def?.checks;
  if (!Array.isArray(checks)) return [];
  return checks.flatMap((check: { _zod?: { def?: { check?: unknown; error?: unknown } } }) => {
    const def = check._zod?.def;
    if (def?.check !== "custom") return [];
    const error = def.error;
    const message = typeof error === "function" ? (error as () => unknown)() : error;
    return [{ message: typeof message === "string" ? message : undefined }];
  });
}

/** The rule a check on `schema` is, if it has one. */
function ruleOf(schema: unknown, message: string | undefined): SchemaRule | undefined {
  return SCHEMA_RULES.find((entry) =>
    entry.schema !== undefined
      ? entry.schema === schema && message === undefined
      : message !== undefined && (typeof entry.message === "string" ? entry.message === message : entry.message?.test(message) === true),
  );
}

const limitOf = (message: string | undefined, unit: "bytes" | "keys"): number | undefined => {
  const match = message === undefined ? null : new RegExp(`^at most (\\d+) ${unit}$`).exec(message);
  return match === null ? undefined : Number(match[1]);
};

/** A refinement no rule names: its file and message (or none). */
export interface UnruledRefinement {
  readonly file: string;
  readonly message: string | undefined;
}

/** One file as JSON Schema; the refinements with no rule are collected in `unruled`. */
function fileSchema(file: SchemaFile, unruled: UnruledRefinement[]): Record<string, unknown> {
  const registry = z.registry<{ id: string }>();
  for (const [id, schema] of Object.entries(file.defs)) if (!registry.has(schema)) registry.add(schema, { id });
  const out = z.toJSONSchema(registry, {
    target: "draft-2020-12",
    io: "input",
    unrepresentable: "throw",
    // Inline: a reader sees each frame whole. Only the schemas a file names (`defs`) are referred to by id.
    reused: "inline",
    uri: (id) => `#/$defs/${id}`,
    override: (context) => {
      const node: unknown = context.zodSchema;
      const json = context.jsonSchema as Record<string, unknown>;
      const rules: { rule: string; text: string }[] = [];
      for (const { message } of customChecksOf(node)) {
        const rule = ruleOf(node, message);
        if (rule === undefined) {
          unruled.push({ file: file.file, message });
          continue;
        }
        if (!rules.some((one) => one.rule === rule.rule)) rules.push({ rule: rule.rule, text: rule.text });
        const bytes = limitOf(message, "bytes");
        if (bytes !== undefined && json["type"] === "string") json["maxLength"] = Math.min(Number(json["maxLength"] ?? bytes), bytes);
        const keys = limitOf(message, "keys") ?? rule.maxProperties;
        if (keys !== undefined && json["type"] === "object") json["maxProperties"] = keys;
      }
      if (rules.length > 0) json["x-tavi-rules"] = rules;
      // A device protocol version after 9 added it: a sidecar sends it, and is sent it, only at that version or later.
      const since = DEVICE_PROTOCOL_SINCE.get(context.zodSchema as unknown as z.ZodType);
      // The link has no such versions: a client says what it takes by its capabilities.
      if (since !== undefined && file.file !== "link.schema.json") json["x-tavi-since"] = since;
      // `.readonly()` is a TypeScript matter; on the wire it would read as "the client must not change this".
      delete json["readOnly"];
    },
  });
  // Shared pieces come out under `__shared`, referred to from each root: hoist them beside the roots. One a named
  // root is a reference to (a recursive schema's body) takes the root's name; any other is `shared.<n>`.
  const sharedRef = (id: string): string => `#/$defs/__shared#/$defs/${id}`;
  const roots = Object.entries(out.schemas).filter(([id]) => id !== "__shared");
  const shared = (out.schemas["__shared"] as { $defs?: Record<string, unknown> } | undefined)?.$defs ?? {};
  const names = new Map<string, string>();
  for (const id of Object.keys(shared)) {
    const owner = roots.find(([, schema]) => (schema as { $ref?: unknown }).$ref === sharedRef(id));
    names.set(id, owner === undefined ? `shared.${id}` : `${owner[0]}.body`);
  }
  const defs: Record<string, unknown> = {};
  for (const [id, schema] of roots) {
    const { $schema: _schema, $id: _id, ...rest } = schema as Record<string, unknown>;
    defs[id] = rest;
  }
  for (const [id, schema] of Object.entries(shared)) defs[names.get(id) ?? id] = schema;
  const text = JSON.stringify({
    $schema: "https://json-schema.org/draft/2020-12/schema",
    $id: `https://github.com/atanasster/tavi/blob/main/docs/schemas/${file.file}`,
    title: file.title,
    description: file.description,
    ...file.extra,
    $defs: defs,
  });
  return JSON.parse(
    text.replaceAll(/"#\/\$defs\/__shared#\/\$defs\/([^"]+)"/g, (_, id: string) => JSON.stringify(`#/$defs/${names.get(id) ?? id}`)),
  ) as Record<string, unknown>;
}

/** Every file, by name, and the refinements no rule names (the export refuses to write while there are any). */
export function contractJsonSchemas(): {
  readonly files: Readonly<Record<string, Record<string, unknown>>>;
  readonly unruled: readonly UnruledRefinement[];
} {
  const unruled: UnruledRefinement[] = [];
  const files = Object.fromEntries(SCHEMA_FILES.map((file) => [file.file, fileSchema(file, unruled)]));
  return { files, unruled };
}
