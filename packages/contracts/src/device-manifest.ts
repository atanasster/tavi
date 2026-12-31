import { z } from "zod";

import { canonicalJson } from "./canonical-json.js";
import { FAULT_LEVELS } from "./device-faults.js";
import { DEVICE_MAX_CAMERAS, DeviceCameraSpecSchema } from "./device-ipc.js";
import { SETTING_LEVELS } from "./device-settings.js";
import { DisplayCapabilitiesSchema } from "./display.js";
import {
  LinkNameSchema,
  MANIFEST_CALL_MAX_MS,
  DEVICE_KINDS,
  MANIFEST_COUNTS,
  MANIFEST_MAX_BYTES,
  MANIFEST_STRING_MAX,
  ManifestPartIdSchema,
} from "./link-manifest.js";
import { MotionLimitsSchema } from "./motion-protocol.js";
import { alarmOfState, isDeviceStateKind } from "./device-states.js";
import { ENV_QUANTITIES } from "./sensor-kinds.js";
import { shownText } from "./shown-text.js";
import { isRecord } from "./util.js";

/**
 * A device's manifest: what a model of device is, what it can sense, show, say and do, and what a model may ask of it,
 * written by its maker and the same on every unit of that model at one firmware version.
 *
 * Nothing in it is a household's: no name or place a person gave it, no network, no server, no credential, no language.
 * Those are given when a device joins and are kept apart from it (`MANIFEST_HOUSEHOLD_FIELDS` are refused by name).
 *
 * It is sent, hashed and pinned as bytes: the canonical form of RFC 8785 (`canonicalJson`), whose SHA-256 is its digest.
 * What builds a firmware computes both; a board sends the bytes it was given and never makes the form itself, and
 * `readDeviceManifest` refuses anything else.
 *
 * It is read strictly, but for two places a newer device may use on an older server: a capability of a kind this
 * version does not know, and anything under `ext`. Both are passed over, and neither is ever shown to a model.
 *
 * What is marked a draft here (`Draft…`) has a shape nothing yet runs. A later version may change it.
 */

export const MANIFEST_VERSION = 1;
/** The lengths of its texts, in characters (code points). */
export const MANIFEST_TEXT = { about: 240, description: 200, title: 40 } as const;
/** What a call may take when neither its tool nor its manifest says. */
export const MANIFEST_CALL_DEFAULT_MS = 30_000;
/** The longest a task may run, and what one that names no `maxS` is given. */
export const MANIFEST_TASK_MAX_S = 86_400;
export const MANIFEST_TASK_DEFAULT_S = 3_600;

/** Invisible and bidirectional characters are taken out wherever a manifest's texts are shown. */
const title = shownText(MANIFEST_TEXT.title);
/** An id the maker gives a state, a catalog, a setting, a question or a stage; a reviewed name, never a sentence. */
const id = z.string().regex(/^[a-z][a-z0-9_]{0,23}$/);
/** A tool's name. With a handle of 24 it still fits the 64 characters a model's tool name has. */
const toolName = z.string().regex(/^[a-z][a-z0-9_]{0,31}$/);
const design = z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/);
const listOf = <Item extends z.ZodType>(item: Item, most: number) => z.array(item).min(1).max(most);
const range = { min: z.number(), max: z.number() };
/** A unit as UCUM writes it (`Cel`, `%`, `m/s2`, `[degF]`): its characters, and none that could open a tag. */
const unit = z.string().regex(/^[A-Za-z0-9%'"*+\-./()[\]{}^_#]{1,16}$/);
const seconds = (most: number) => z.number().int().min(1).max(most);
const ms = (most: number) => z.number().int().min(0).max(most);

/** What the thing is. Everything but `model` is optional, and none of it is a source of capability. */
export const ManifestDeviceSchema = z.strictObject({
  /** The design's id. */
  model: design,
  /** What its maker calls it; a server makes a first handle from it. */
  title: title.optional(),
  /** Who made it, as they say: shown to a person, never trusted. */
  maker: title.optional(),
  board: design.optional(),
  firmware: z
    .string()
    .regex(/^[0-9A-Za-z][0-9A-Za-z.+-]{0,31}$/)
    .optional(),
  /** Until which month its maker updates it. */
  support: z.strictObject({ until: z.string().regex(/^[0-9]{4}-(0[1-9]|1[0-2])$/) }).optional(),
});
/** What a screen does with what it does not hold. */
export const MANIFEST_OVERFLOWS = ["truncate", "page", "scroll"] as const;

/** How a device answers a person: it speaks, it shows, it is typed to, or it has no answer of its own. */
export const MANIFEST_CHANNELS = ["speech", "screen", "text", "none"] as const;
/** What a device does when its server goes quiet, for a body and for a task alike. */
export const MANIFEST_ON_QUIET = ["continue", "pause", "stop", "return"] as const;

/** When a device can be reached: at any time, when it wakes, or while it is here. */
export const DEVICE_REACH_MODES = ["always", "sleeps", "comes"] as const;

/** What a device can do, one object a feature. A device lists what it uses, not all its parts could do. */
export const ManifestCapabilitiesSchema = z.object({
  hears: z
    .strictObject({
      mics: z.number().int().min(1).max(16),
      rateHz: z.number().int().min(8_000).max(48_000),
      /** What opens its microphone: a press, a wake word it hears itself, or nothing (it is always open). */
      trigger: z.enum(["push", "wake", "open"]),
      /** Whether the board takes its own speaker's sound out of what it hears. */
      echo: z.enum(["board", "none"]),
    })
    .optional(),
  speaks: z
    .strictObject({
      rateHz: z.number().int().min(8_000).max(48_000),
      /** `half`: it does not hear while it speaks. */
      duplex: z.enum(["half", "full"]),
      volume: z.strictObject(range).optional(),
    })
    .optional(),
  /** Its screen, as a screen declares itself, and what becomes of text that does not fit. */
  shows: DisplayCapabilitiesSchema.safeExtend({ overflow: z.enum(MANIFEST_OVERFLOWS).optional() }).optional(),
  sees: listOf(DeviceCameraSpecSchema, DEVICE_MAX_CAMERAS).optional(),
  moves: z
    .strictObject({
      kind: z.enum(["head", "base", "arm"]),
      /** The built-in goals it takes; an arm has none and is moved by tools of its own. */
      goals: z.array(z.enum(["look_at", "turn", "move"])).max(3),
      limits: MotionLimitsSchema.partial().optional(),
      deadmanMs: ms(60_000).optional(),
      /** The time it says it stops within. */
      stopMs: ms(60_000).optional(),
      /** What stopped means for it. */
      onStop: z.enum(["hold", "brake", "set_down", "sit"]).optional(),
      onLinkLoss: z.enum(MANIFEST_ON_QUIET).optional(),
      /** The longest it goes on by itself after a lost link. */
      aloneS: seconds(MANIFEST_TASK_MAX_S).optional(),
      /** `shared`: an app, a schedule, a button or the device itself moves it too. */
      control: z.enum(["server", "shared"]).optional(),
      /** It detects people and animals by itself. */
      detectsPeople: z.boolean().optional(),
      /** How long it announces itself before a move asked for from afar. */
      warnS: seconds(60).optional(),
      reachMm: z.number().int().min(1).max(10_000).optional(),
      payloadG: z.number().int().min(0).max(100_000).optional(),
      gripperMm: z.number().int().min(0).max(1_000).optional(),
    })
    .optional(),
  inputs: listOf(
    z.strictObject({
      id: LinkNameSchema,
      kind: z.enum(["button", "switch", "touch"]),
      gestures: z
        .array(z.enum(["tap", "double_tap", "hold"]))
        .max(3)
        .optional(),
      /** It is meant to answer an approval. Whether it may is the server's to say. */
      approves: z.boolean().optional(),
    }),
    MANIFEST_COUNTS.inputs,
  ).optional(),
  /** Lights that say what the device is doing; `confirm`: one of them says a person's yes is waited for. */
  lights: z.strictObject({ confirm: z.boolean() }).optional(),
  power: z.strictObject({ source: z.enum(["battery", "mains", "usb"]), gauge: z.boolean().optional() }).optional(),
  /**
   * Whether it can be reached at any time, sleeps, and then how often it wakes, or comes and goes, as what is in a car
   * does: its being away is then no news, and what it last measured is told with the time it was so.
   */
  reach: z
    .strictObject({ mode: z.enum(DEVICE_REACH_MODES), wakes: z.strictObject({ everyS: seconds(MANIFEST_TASK_MAX_S) }).optional() })
    .optional(),
});

/** A number it measures. With no `everyS` it is stale a minute after it came. */
export const ManifestReadingSchema = z.strictObject({
  id: LinkNameSchema,
  /** One of `ENV_QUANTITIES` where one fits; else a name in the same form. */
  quantity: z.string().regex(/^[a-z][A-Za-z0-9]{0,31}$/),
  /** What it is called where Tavi has no word of its own for the quantity: on a page, a screen and in a chat. */
  title: title.optional(),
  unit,
  min: z.number().optional(),
  max: z.number().optional(),
  /** The least change it reports. */
  step: z.number().positive().optional(),
  /** The least and the most time between two reports; `setting` names the setting that says how long it is now, in seconds. */
  everyS: z.strictObject({ min: seconds(MANIFEST_TASK_MAX_S), max: seconds(MANIFEST_TASK_MAX_S), setting: id.optional() }).optional(),
  /**
   * The setting that is added to what its sensor says, in the reading's unit, before the device sends it: a person who has
   * something better to go by can put it right.
   */
  correctedBy: id.optional(),
  /** The tool that measures it now, which only reads and needs no input. */
  refreshedBy: toolName.optional(),
});

/**
 * Something it reports that happened: a sensor kind's name (`button.pressed`) where one fits. Or a sensor of its own that
 * says a state and no number, by the kind of what it watches (`DEVICE_STATE_KINDS`): a door, a leak, a room.
 */
export const ManifestEventSchema = z.strictObject({
  id: LinkNameSchema,
  kind: z
    .string()
    .max(48)
    .regex(/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/),
});

/** A draft. A state of its own, from a fixed list of values. */
export const DraftManifestStateSchema = z.strictObject({ id, values: listOf(id, MANIFEST_COUNTS.values) });
/** A list the device fills while it is connected (its poses, its rooms). */
export const ManifestCatalogSchema = z.strictObject({
  id,
  title: title.optional(),
  max: z.number().int().min(1).max(MANIFEST_COUNTS.entries),
});
/** A list the device keeps codes of its faults in. */
export const ManifestFaultListSchema = z.strictObject({
  id,
  title,
  /** How much a new code in it matters, until a person says otherwise. */
  level: z.enum(FAULT_LEVELS),
  /** What the codes are, such as the standard they come from: a model knows how to read them by it. */
  about: shownText(MANIFEST_TEXT.about).optional(),
});
export type ManifestFaultList = Readonly<z.infer<typeof ManifestFaultListSchema>>;
const settingBase = {
  id,
  title: title.optional(),
  /** Who may change it over the wire: nobody, for `safety` and `private`. A server may raise it and never lower it. */
  level: z.enum(SETTING_LEVELS),
  /** Whether the device holds it over a restart. */
  keeps: z.boolean().optional(),
  applies: z.enum(["now", "restart"]).optional(),
};
/** A value others may choose, with its range and its default. Never free text. */
export const ManifestSettingSchema = z.discriminatedUnion("type", [
  z.strictObject({
    ...settingBase,
    type: z.literal("integer"),
    min: z.number().int(),
    max: z.number().int(),
    step: z.number().int().positive().optional(),
    default: z.number().int(),
    unit: unit.optional(),
  }),
  z.strictObject({
    ...settingBase,
    type: z.literal("number"),
    ...range,
    step: z.number().positive().optional(),
    default: z.number(),
    unit: unit.optional(),
  }),
  z.strictObject({ ...settingBase, type: z.literal("boolean"), default: z.boolean() }),
  z.strictObject({ ...settingBase, type: z.literal("string"), values: listOf(id, MANIFEST_COUNTS.values), default: id }),
]);
/** What a rule that a manifest suggests may do. */
export const MANIFEST_SUGGESTED_ACTS = ["ask", "tell", "say", "show", "stop"] as const;
/**
 * An event or a button of its own by its id, one thing to do then, and what kind of device to do it at. It has no words
 * and names no device: both are the household's. One that names nothing it declares is passed over.
 */
const ManifestSuggestionSchema = z.strictObject({ on: id, do: z.enum(MANIFEST_SUGGESTED_ACTS), to: z.enum(DEVICE_KINDS).optional() });

/** A draft. Something it may ask, with fixed answers, and what it does when nobody answers. */
export const DraftManifestQuestionSchema = z.strictObject({
  id,
  title,
  answers: z.array(id).min(2).max(MANIFEST_COUNTS.answers),
  default: id,
  waitS: seconds(3_600),
  audience: z.enum(["person", "model"]).optional(),
  urgent: z.boolean().optional(),
});

/** An id from one of the manifest's catalogs. */
const fromCatalog = z.strictObject({ type: z.literal("string"), from: id });
/** A string held to one set of characters, repeated: a pattern a server can run on any input. */
const setPattern = z.string().regex(/^\^\[(?:(?:a-z|A-Z|0-9|[ _.,:+])+-?|-)\](?:\+|\*|\{[0-9]{1,3}(?:,[0-9]{0,3})?\})\$$/);
/** One thing a tool takes. */
export const ManifestPropertySchema = z.union([
  z.strictObject({
    type: z.literal("integer"),
    minimum: z.number().int().optional(),
    maximum: z.number().int().optional(),
    default: z.number().int().optional(),
    unit: unit.optional(),
  }),
  z.strictObject({
    type: z.literal("number"),
    minimum: z.number().optional(),
    maximum: z.number().optional(),
    default: z.number().optional(),
    unit: unit.optional(),
  }),
  z.strictObject({ type: z.literal("boolean"), default: z.boolean().optional() }),
  z.strictObject({ type: z.literal("string"), enum: listOf(LinkNameSchema, MANIFEST_COUNTS.ids), default: LinkNameSchema.optional() }),
  z.strictObject({
    type: z.literal("string"),
    maxLength: z.number().int().min(1).max(MANIFEST_STRING_MAX),
    pattern: setPattern.optional(),
  }),
  fromCatalog,
  z.strictObject({
    type: z.literal("array"),
    items: fromCatalog,
    maxItems: z.number().int().min(1).max(MANIFEST_COUNTS.ids),
  }),
]);
export type ManifestProperty = z.infer<typeof ManifestPropertySchema>;

/** What a tool takes: a flat object of a few typed values, a small subset of JSON Schema. */
export const ManifestInputSchema = z.strictObject({
  type: z.literal("object"),
  properties: z.record(toolName, ManifestPropertySchema).refine((all) => Object.keys(all).length <= MANIFEST_COUNTS.properties, {
    message: `at most ${String(MANIFEST_COUNTS.properties)} keys`,
  }),
  required: z.array(toolName).max(MANIFEST_COUNTS.properties).optional(),
});

/** How a tool runs, which its schema cannot say. */
export const ManifestExecSchema = z.strictObject({
  /** `gesture`: a bounded movement in place. `move`: any other. */
  class: z.enum(["read", "write", "gesture", "move"]),
  /** The part it moves: one mover at a time for each. */
  part: ManifestPartIdSchema.optional(),
  maxMs: z.number().int().min(100).max(MANIFEST_CALL_MAX_MS).optional(),
  /** Whether a call under way can be cancelled. */
  cancel: z.boolean().optional(),
  minIntervalMs: ms(MANIFEST_CALL_MAX_MS).optional(),
  /** `person`: never offered to a model. */
  audience: z.enum(["model", "person"]).optional(),
  /** The stages it may say it is at. */
  stages: listOf(id, MANIFEST_COUNTS.stages).optional(),
  /** A draft: the call starts a task, which outlives it. */
  task: z
    .strictObject({
      maxS: seconds(MANIFEST_TASK_MAX_S).optional(),
      /** A new start takes the place of one that runs, in place of being refused. */
      replaces: z.boolean().optional(),
      onQuiet: z.strictObject({ does: z.enum(MANIFEST_ON_QUIET), afterS: seconds(MANIFEST_TASK_MAX_S) }).optional(),
    })
    .optional(),
});

/** A tool of its own. One with no annotations is taken for a write that is not idempotent. */
export const ManifestToolSchema = z.strictObject({
  name: toolName,
  title: title.optional(),
  description: shownText(MANIFEST_TEXT.description),
  inputSchema: ManifestInputSchema,
  annotations: z.strictObject({ readOnlyHint: z.boolean().optional(), idempotentHint: z.boolean().optional() }).optional(),
  exec: ManifestExecSchema,
});
export type ManifestTool = z.infer<typeof ManifestToolSchema>;
export type ManifestSetting = z.infer<typeof ManifestSettingSchema>;

/** One part of a device made of several boards, each with its own hardware. */
export const ManifestPartSchema = z.strictObject({
  id: ManifestPartIdSchema,
  device: ManifestDeviceSchema.optional(),
  capabilities: ManifestCapabilitiesSchema.optional(),
  readings: listOf(ManifestReadingSchema, MANIFEST_COUNTS.readings).optional(),
  events: listOf(ManifestEventSchema, MANIFEST_COUNTS.events).optional(),
  tools: listOf(ManifestToolSchema, MANIFEST_COUNTS.tools).optional(),
});

type Path = readonly PropertyKey[];
/** What a manifest and each of its parts list alike. */
type Body = Omit<z.infer<typeof ManifestPartSchema>, "id" | "device">;
/** The parsed manifest its rules read: `DeviceManifestSchema`'s, before them. */
type Shape = z.infer<typeof ManifestShapeSchema>;

const under = (at: Path, found: Path | undefined): Path | undefined => (found === undefined ? undefined : [...at, ...found]);
/** The first of `items` that `find` finds fault with, and where in it. */
function firstIn<Item>(items: readonly Item[] | undefined, find: (item: Item) => Path | undefined): Path | undefined {
  for (const [index, item] of (items ?? []).entries()) {
    const found = under([index], find(item));
    if (found !== undefined) return found;
  }
  return undefined;
}
/** Where a value is that came before in its list. */
const repeatIn = (values: readonly (string | number)[] | undefined): Path | undefined => {
  const index = (values ?? []).findIndex((value, at, all) => all.indexOf(value) !== at);
  return index === -1 ? undefined : [index];
};
const repeatedId = (list: readonly { readonly id: string }[] | undefined): Path | undefined => repeatIn(list?.map((item) => item.id));
/** The manifest itself, then each of its parts, with where it is. */
const bodiesOf = (manifest: Shape): readonly { readonly at: Path; readonly body: Body }[] => [
  { at: [], body: manifest },
  ...(manifest.parts ?? []).map((body, index) => ({ at: ["parts", index], body })),
];
const inBodies = (manifest: Shape, find: (body: Body) => Path | undefined): Path | undefined => {
  for (const { at, body } of bodiesOf(manifest)) {
    const found = under(at, find(body));
    if (found !== undefined) return found;
  }
  return undefined;
};
const inTools = (manifest: Shape, find: (tool: ManifestTool) => Path | undefined): Path | undefined =>
  inBodies(manifest, (body) => under(["tools"], firstIn(body.tools, find)));
const inProperties = (tool: ManifestTool, bad: (property: ManifestProperty) => boolean): Path | undefined => {
  const found = Object.entries(tool.inputSchema.properties).find(([, property]) => bad(property));
  return found === undefined ? undefined : ["inputSchema", "properties", found[0]];
};

/** A reading, an event and a tool are named alone in a message, so a name is one of the whole device's, parts included. */
function repeatedAcross(manifest: Shape): Path | undefined {
  for (const list of ["readings", "events", "tools"] as const) {
    const seen = new Set<string>();
    for (const { at, body } of bodiesOf(manifest))
      for (const [index, item] of (body[list] ?? []).entries()) {
        const name = "name" in item ? item.name : item.id;
        if (seen.has(name)) return [...at, list, index];
        seen.add(name);
      }
  }
  return undefined;
}
const findRepeat = (manifest: Shape): Path | undefined =>
  repeatedAcross(manifest) ??
  inBodies(
    manifest,
    ({ capabilities }) =>
      under(["capabilities", "inputs"], repeatedId(capabilities?.inputs)) ??
      under(["capabilities", "sees"], repeatedId(capabilities?.sees)) ??
      under(["capabilities", "moves", "goals"], repeatIn(capabilities?.moves?.goals)) ??
      under(
        ["capabilities", "inputs"],
        firstIn(capabilities?.inputs, (input) => under(["gestures"], repeatIn(input.gestures))),
      ),
  ) ??
  inTools(
    manifest,
    ({ inputSchema, exec }) =>
      under(["inputSchema", "required"], repeatIn(inputSchema.required)) ??
      under(["exec", "stages"], repeatIn(exec.stages)) ??
      Object.entries(inputSchema.properties)
        .map(([name, property]) =>
          under(["inputSchema", "properties", name, "enum"], "enum" in property ? repeatIn(property.enum) : undefined),
        )
        .find((found) => found !== undefined),
  ) ??
  under(["parts"], repeatedId(manifest.parts)) ??
  under(["states"], repeatedId(manifest.states)) ??
  under(["catalogs"], repeatedId(manifest.catalogs)) ??
  under(["settings"], repeatedId(manifest.settings)) ??
  under(["questions"], repeatedId(manifest.questions)) ??
  under(["faults"], repeatedId(manifest.faults)) ??
  under(
    ["states"],
    firstIn(manifest.states, (state) => under(["values"], repeatIn(state.values))),
  ) ??
  under(
    ["settings"],
    firstIn(manifest.settings, (setting) => (setting.type === "string" ? under(["values"], repeatIn(setting.values)) : undefined)),
  ) ??
  under(
    ["questions"],
    firstIn(manifest.questions, (question) => under(["answers"], repeatIn(question.answers))),
  );

const within = (value: number | undefined, min: number | undefined, max: number | undefined): boolean =>
  value === undefined || ((min === undefined || value >= min) && (max === undefined || value <= max));
/** A least that is above its greatest, or a default outside the two. */
const badRange = (min: number | undefined, max: number | undefined, value?: number): boolean =>
  !within(min, undefined, max) || !within(value, min, max);
/** Whether a pattern's `{least,most}` has them the wrong way round, which no engine compiles. */
const badRepeat = (pattern: string | undefined): boolean => {
  const [, least, most] = /\{(\d+),(\d+)\}\$$/.exec(pattern ?? "") ?? [];
  return least !== undefined && most !== undefined && Number(least) > Number(most);
};
const badProperty = (property: ManifestProperty): boolean => {
  if (property.type === "integer" || property.type === "number") return badRange(property.minimum, property.maximum, property.default);
  if ("maxLength" in property) return badRepeat(property.pattern);
  return "enum" in property && property.default !== undefined && !property.enum.includes(property.default);
};
const findBadRange = (manifest: Shape): Path | undefined =>
  inBodies(manifest, ({ capabilities, readings }) => {
    const volume = capabilities?.speaks?.volume;
    if (badRange(volume?.min, volume?.max)) return ["capabilities", "speaks", "volume"];
    return under(
      ["readings"],
      firstIn(readings, ({ min, max, everyS }) => (badRange(min, max) ? [] : badRange(everyS?.min, everyS?.max) ? ["everyS"] : undefined)),
    );
  }) ??
  inTools(manifest, (tool) => inProperties(tool, badProperty)) ??
  under(
    ["settings"],
    firstIn(manifest.settings, (setting) => {
      if (setting.type === "boolean") return undefined;
      const bad =
        setting.type === "string" ? !setting.values.includes(setting.default) : badRange(setting.min, setting.max, setting.default);
      return bad ? [] : undefined;
    }),
  ) ??
  under(
    ["questions"],
    firstIn(manifest.questions, (question) => (question.answers.includes(question.default) ? undefined : ["default"])),
  );

/** An `everyS.setting` that is no whole number of seconds among the manifest's settings, which are the whole device's. */
const findNoEvery = (manifest: Shape): Path | undefined => {
  const inSeconds = new Set(
    (manifest.settings ?? []).flatMap((setting) => (setting.type === "integer" && setting.unit === "s" ? [setting.id] : [])),
  );
  return inBodies(manifest, ({ readings }) =>
    under(
      ["readings"],
      firstIn(readings, ({ everyS }) =>
        everyS?.setting === undefined || inSeconds.has(everyS.setting) ? undefined : ["everyS", "setting"],
      ),
    ),
  );
};

/** A `correctedBy` that is no number in the reading's own unit among the manifest's settings. */
const findNoCorrection = (manifest: Shape): Path | undefined => {
  const unitOf = new Map(
    (manifest.settings ?? []).flatMap((setting) =>
      setting.type === "integer" || setting.type === "number" ? [[setting.id, setting.unit] as const] : [],
    ),
  );
  return inBodies(manifest, ({ readings }) =>
    under(
      ["readings"],
      firstIn(readings, ({ correctedBy, unit: own }) =>
        correctedBy === undefined || unitOf.get(correctedBy) === own ? undefined : ["correctedBy"],
      ),
    ),
  );
};
/** A `refreshedBy` that is no tool of the manifest which can be called with nothing and only reads. */
const findNoRefresh = (manifest: Shape): Path | undefined => {
  const refreshes = new Set(
    [manifest, ...(manifest.parts ?? [])]
      .flatMap(({ tools = [] }) => tools)
      .flatMap(({ name, exec, inputSchema }) => (exec.class === "read" && (inputSchema.required ?? []).length === 0 ? [name] : [])),
  );
  return inBodies(manifest, ({ readings }) =>
    under(
      ["readings"],
      firstIn(readings, ({ refreshedBy }) => (refreshedBy === undefined || refreshes.has(refreshedBy) ? undefined : ["refreshedBy"])),
    ),
  );
};

const catalogsOf = (property: ManifestProperty): readonly string[] =>
  property.type === "array" ? [property.items.from] : "from" in property ? [property.from] : [];
const findNoCatalog = (manifest: Shape): Path | undefined => {
  const catalogs = new Set((manifest.catalogs ?? []).map((catalog) => catalog.id));
  return inTools(manifest, (tool) => inProperties(tool, (property) => catalogsOf(property).some((from) => !catalogs.has(from))));
};
const findNotTaken = (manifest: Shape): Path | undefined =>
  inTools(manifest, ({ inputSchema }) => {
    const index = (inputSchema.required ?? []).findIndex((name) => !Object.hasOwn(inputSchema.properties, name));
    return index === -1 ? undefined : ["inputSchema", "required", index];
  });
const findMovingRead = (manifest: Shape): Path | undefined =>
  inTools(manifest, ({ annotations, exec }) =>
    annotations?.readOnlyHint === true && exec.class !== "read" ? ["annotations", "readOnlyHint"] : undefined,
  );

/** A sensor that says a state, under the id of a reading: a home names the two alike, and would take one for the other. */
const findStateOfReading = (manifest: Shape): Path | undefined => {
  const readings = new Set(bodiesOf(manifest).flatMap(({ body }) => (body.readings ?? []).map((reading) => reading.id)));
  return inBodies(manifest, ({ events }) =>
    under(
      ["events"],
      firstIn(events, (event) => (isDeviceStateKind(event.kind) && readings.has(event.id) ? ["id"] : undefined)),
    ),
  );
};

/** An alarm sensor on a device that comes and goes: while it is away nobody would hear it, and nobody would be told so. */
const findAlarmThatLeaves = (manifest: Shape): Path | undefined =>
  bodiesOf(manifest).some(({ body }) => body.capabilities?.reach?.mode === "comes")
    ? inBodies(manifest, ({ events }) =>
        under(
          ["events"],
          firstIn(events, ({ kind }) => (isDeviceStateKind(kind) && alarmOfState(kind) !== undefined ? ["kind"] : undefined)),
        ),
      )
    : undefined;

/** The rules a manifest's schema cannot say, by the message each is refused with. */
export const MANIFEST_RULES = {
  unique: "ids, names and values are unique within their list, and a reading's, an event's and a tool's across the parts too",
  range: "a least value is not above its greatest, and a default is one of the values allowed",
  required: "a tool requires only what it takes",
  catalog: "from names one of the manifest's catalogs",
  readOnly: "a tool that says it only reads is of class read",
  every: "everyS names one of the manifest's settings, an integer in s",
  corrected: "correctedBy names one of the manifest's settings, a number in the reading's unit",
  refreshed: "refreshedBy names one of the manifest's tools, which only reads and requires nothing",
  state: "a sensor that says a state has an id that none of the manifest's readings has",
  comes: "a device that comes and goes has no leak, smoke or carbon monoxide sensor",
} as const;
/** Where each rule is broken, for a report to say. */
const FIND: Readonly<Record<keyof typeof MANIFEST_RULES, (manifest: Shape) => Path | undefined>> = {
  unique: findRepeat,
  range: findBadRange,
  required: findNotTaken,
  catalog: findNoCatalog,
  readOnly: findMovingRead,
  every: findNoEvery,
  corrected: findNoCorrection,
  refreshed: findNoRefresh,
  state: findStateOfReading,
  comes: findAlarmThatLeaves,
};

const ManifestShapeSchema = z.strictObject({
  manifest: z.literal(MANIFEST_VERSION),
  device: ManifestDeviceSchema,
  /** One sentence on what the thing is or does, for a model and a person. Never where it is. */
  about: shownText(MANIFEST_TEXT.about).optional(),
  style: z.strictObject({ channel: z.enum(MANIFEST_CHANNELS) }).optional(),
  capabilities: ManifestCapabilitiesSchema.optional(),
  readings: listOf(ManifestReadingSchema, MANIFEST_COUNTS.readings).optional(),
  events: listOf(ManifestEventSchema, MANIFEST_COUNTS.events).optional(),
  states: listOf(DraftManifestStateSchema, MANIFEST_COUNTS.states).optional(),
  /** The lists it keeps its faults in, whose codes it sends (`device-faults.ts`). */
  faults: listOf(ManifestFaultListSchema, MANIFEST_COUNTS.faults).optional(),
  catalogs: listOf(ManifestCatalogSchema, MANIFEST_COUNTS.catalogs).optional(),
  settings: listOf(ManifestSettingSchema, MANIFEST_COUNTS.settings).optional(),
  questions: listOf(DraftManifestQuestionSchema, MANIFEST_COUNTS.questions).optional(),
  tools: listOf(ManifestToolSchema, MANIFEST_COUNTS.tools).optional(),
  /** What its maker would have it set off by itself: a person who agrees makes a rule of it, with a device of theirs. */
  suggests: listOf(ManifestSuggestionSchema, MANIFEST_COUNTS.suggests).optional(),
  limits: z
    .strictObject({
      /** The longest message it reads. */
      messageBytes: z.number().int().min(128).max(65_536).optional(),
      /** What a call may take when its tool names no `maxMs`. */
      callMs: z.number().int().min(100).max(MANIFEST_CALL_MAX_MS).optional(),
    })
    .optional(),
  parts: listOf(ManifestPartSchema, MANIFEST_COUNTS.parts).optional(),
  /** Anything else, under names of its maker's choosing. Passed over. */
  ext: z.record(z.string(), z.unknown()).optional(),
});
const held = (rule: keyof typeof MANIFEST_RULES) => (manifest: Shape) => FIND[rule](manifest) === undefined;
export const DeviceManifestSchema = ManifestShapeSchema.refine(held("unique"), MANIFEST_RULES.unique)
  .refine(held("range"), MANIFEST_RULES.range)
  .refine(held("required"), MANIFEST_RULES.required)
  .refine(held("catalog"), MANIFEST_RULES.catalog)
  .refine(held("readOnly"), MANIFEST_RULES.readOnly)
  .refine(held("every"), MANIFEST_RULES.every)
  .refine(held("corrected"), MANIFEST_RULES.corrected)
  .refine(held("refreshed"), MANIFEST_RULES.refreshed)
  .refine(held("state"), MANIFEST_RULES.state)
  .refine(held("comes"), MANIFEST_RULES.comes);
export type DeviceManifest = z.infer<typeof DeviceManifestSchema>;

/** Whether a reading's quantity is one the server already keeps for a room. */
export const isRoomQuantity = (quantity: string): quantity is (typeof ENV_QUANTITIES)[number] =>
  (ENV_QUANTITIES as readonly string[]).includes(quantity);

/** How UCUM, or a maker in a hurry, writes the one unit that each of a room's quantities is kept in. */
const ROOM_UNITS: Readonly<Record<(typeof ENV_QUANTITIES)[number], readonly string[]>> = {
  temperatureC: ["Cel"],
  humidityPct: ["%"],
  illuminanceLux: ["lx"],
  co2Ppm: ["[ppm]", "ppm"],
  airQualityIndex: ["1"],
  noiseDb: ["dB", "dB[SPL]", "dBA", "dB(A)"],
  pressureHpa: ["hPa", "mbar"],
};
/** Whether a figure in `unit` is one of `quantity` as it stands: 70 in `[degF]` is not 70 °C. */
export const isRoomUnit = (quantity: (typeof ENV_QUANTITIES)[number], unit: string): boolean => ROOM_UNITS[quantity].includes(unit);

/** A figure of a maker's own as anybody is told it: to four digits that count, and with no unit where UCUM writes `1`. */
export function makersFigure(value: number, unit: string | undefined): { readonly value: number; readonly unit?: string } {
  const figure = Math.abs(value) >= 1_000 ? Math.round(value) : Number(value.toPrecision(4));
  return { value: figure, ...(unit === undefined || unit === "" || unit === "1" ? {} : { unit }) };
}

/**
 * What a household gives a device and a manifest never holds: what it is called and where it is, its network, its
 * server and what proves it to it, its languages and its clock. Refused by name anywhere a manifest has a field, `ext`
 * and a capability of an unknown kind included, where nothing else would. A key is compared in lower case with every
 * character but `a` to `z` and `0` to `9` left out.
 */
export const MANIFEST_HOUSEHOLD_FIELDS = [
  "handle",
  "name",
  "alias",
  "aliases",
  "area",
  "areas",
  "room",
  "rooms",
  "place",
  "places",
  "location",
  "latitude",
  "longitude",
  "address",
  "household",
  "owner",
  "network",
  "networks",
  "wifi",
  "server",
  "serverurl",
  "hub",
  "huburl",
  "host",
  "hostname",
  "url",
  "ip",
  "cert",
  "certs",
  "certificate",
  "certificates",
  "apikey",
  "pair",
  "setupcode",
  "peers",
  "language",
  "languages",
  "lang",
  "locale",
  "timezone",
  "tz",
] as const;
/** Refused as a part of a longer key too (`wifiPassword`): what opens a household's network or server. */
export const MANIFEST_HOUSEHOLD_WORDS = ["ssid", "psk", "password", "passphrase", "secret", "credential", "token"] as const;
const HOUSEHOLD: ReadonlySet<string> = new Set(MANIFEST_HOUSEHOLD_FIELDS);
function isHouseholdKey(key: string): boolean {
  const plain = key.toLowerCase().replace(/[^a-z0-9]/g, "");
  return HOUSEHOLD.has(plain) || MANIFEST_HOUSEHOLD_WORDS.some((word) => plain.includes(word));
}

const pointer = (path: readonly PropertyKey[]): string =>
  path.map((step) => `/${String(step).replace(/~/g, "~0").replace(/\//g, "~1")}`).join("");

/**
 * Where the first key is that `bad` says is one, as a JSON pointer: first in the order of the canonical bytes, whose
 * keys are sorted by UTF-16 code units (JavaScript's own order puts whole numbers first).
 */
function findKey(node: unknown, bad: (key: string, path: Path) => boolean | "skip", path: Path = []): string | undefined {
  if (Array.isArray(node)) {
    for (const [index, item] of node.entries()) {
      const found = findKey(item, bad, [...path, index]);
      if (found !== undefined) return found;
    }
    return undefined;
  }
  if (!isRecord(node)) return undefined;
  for (const key of Object.keys(node).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))) {
    const said = bad(key, path);
    if (said === "skip") continue;
    if (said) return pointer([...path, key]);
    const found = findKey(node[key], bad, [...path, key]);
    if (found !== undefined) return found;
  }
  return undefined;
}
/** Whether `path` is one of a manifest's own tools, or of a part's. */
const isTool = (path: Path): boolean =>
  (path.length === 2 && path[0] === "tools") || (path.length === 4 && path[0] === "parts" && path[2] === "tools");
/** The first field of a household's. A tool's own name, and what it calls its inputs, are the maker's. */
const householdField = (manifest: unknown): string | undefined =>
  findKey(manifest, (key, path) => (isTool(path) && (key === "name" || key === "inputSchema") ? "skip" : isHouseholdKey(key)));

type Issue = z.core.$ZodIssue;
/** What is wrong, and where: inside a union, in the one of its shapes that the value is nearest to. */
function innermost(issue: Issue): { readonly path: Path; readonly why: string } {
  if (issue.code === "invalid_union") {
    const [nearest] = issue.errors
      .filter((branch) => !branch.some(({ path }) => path[0] === "type"))
      .sort((one, other) => one.length - other.length);
    const [inner] = nearest ?? [];
    if (inner !== undefined) {
      const found = innermost(inner);
      return { path: [...issue.path, ...found.path], why: found.why };
    }
  }
  return { path: issue.path, why: issue.message };
}

/**
 * Why a manifest is refused: longer than `MANIFEST_MAX_BYTES`; not a JSON object in UTF-8, or nested past `MANIFEST_MAX_DEPTH`; not in its
 * canonical form; of a version this server does not read; holding a household's field; or against the schema.
 */
export const MANIFEST_ERRORS = ["too-large", "malformed", "not-canonical", "version", "household", "invalid"] as const;
export type ManifestErrorCode = (typeof MANIFEST_ERRORS)[number];
export type ReadDeviceManifest =
  | { readonly ok: true; readonly manifest: DeviceManifest }
  /** `at`: where, as a JSON pointer, for `household` and `invalid`; `why`: the first thing wrong there. */
  | { readonly ok: false; readonly error: ManifestErrorCode; readonly at?: string; readonly why?: string };

/** How deep a manifest nests at most, `ext` included. */
export const MANIFEST_MAX_DEPTH = 32;

/** How deep the objects and arrays of a JSON text nest, read without recursion. */
function depthOf(json: string): number {
  let depth = 0;
  let deepest = 0;
  for (const [mark] of json.matchAll(/"(?:[^"\\]|\\.)*"|[[\]{}]/g)) {
    if (mark === "[" || mark === "{") deepest = Math.max(deepest, (depth += 1));
    else if (mark === "]" || mark === "}") depth -= 1;
  }
  return deepest;
}

/** A manifest as it was sent. The checks run in the order of `MANIFEST_ERRORS`, and the first that fails is the answer. */
export function readDeviceManifest(bytes: Uint8Array): ReadDeviceManifest {
  if (bytes.byteLength > MANIFEST_MAX_BYTES) return { ok: false, error: "too-large" };
  let sent: string;
  let value: unknown;
  let canonical: string;
  try {
    sent = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    if (depthOf(sent) > MANIFEST_MAX_DEPTH) return { ok: false, error: "malformed" };
    value = JSON.parse(sent);
    canonical = canonicalJson(value);
  } catch {
    return { ok: false, error: "malformed" };
  }
  // Half of a surrogate pair is no character: JSON can spell one and RFC 8785 has no form for it.
  if (!isRecord(value) || /(?<!\\)(?:\\\\)*\\ud[89a-f]/i.test(canonical)) return { ok: false, error: "malformed" };
  if (canonical !== sent) return { ok: false, error: "not-canonical" };
  if (value["manifest"] !== MANIFEST_VERSION) return { ok: false, error: "version" };
  const household = householdField(value);
  if (household !== undefined) return { ok: false, error: "household", at: household };
  // JavaScript's own word: a parsed record drops it without saying so, and another language's would not.
  const reserved = findKey(value, (key) => key === "__proto__");
  if (reserved !== undefined) return { ok: false, error: "invalid", at: reserved, why: "no key is __proto__" };
  const shape = ManifestShapeSchema.safeParse(value);
  if (!shape.success) {
    const [issue] = shape.error.issues;
    const { path, why } = issue === undefined ? { path: [], why: "" } : innermost(issue);
    return { ok: false, error: "invalid", at: pointer(path), why };
  }
  for (const rule of Object.keys(MANIFEST_RULES) as (keyof typeof MANIFEST_RULES)[]) {
    const at = FIND[rule](shape.data);
    if (at !== undefined) return { ok: false, error: "invalid", at: pointer(at), why: MANIFEST_RULES[rule] };
  }
  return { ok: true, manifest: shape.data };
}

/** A manifest and each of its parts: the bodies that declare something. */
export const manifestBodies = (manifest: DeviceManifest) => [manifest, ...(manifest.parts ?? [])];

/** Whether it says that the device, or a part of it, comes and goes: that it is away is then no fault of its. */
export const comesAndGoes = (manifest: DeviceManifest | undefined): boolean =>
  manifest !== undefined && manifestBodies(manifest).some(({ capabilities }) => capabilities?.reach?.mode === "comes");
