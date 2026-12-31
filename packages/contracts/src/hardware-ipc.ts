import { z } from "zod";

import { CHAT_INSTRUCTIONS_HISTORY_MAX, ChatInstructionsTextSchema, PlacePurposeRevisionSchema } from "./chat-instructions.js";
import { DEVICE_BUTTON_GESTURES, DEVICE_MANIFEST_STATES } from "./device-ipc.js";
import { DeviceFaultSchema, FAULT_KEEPS, FAULT_LEVELS, FaultNameSchema } from "./device-faults.js";
import { ManifestDeviceSchema } from "./device-manifest.js";
import { DEVICE_THING_KINDS, DevicePageIdSchema, isPageName } from "./device-pages.js";
import { DeviceRuleAskedSchema, DeviceRuleOffersSchema, ShownDeviceRuleSchema } from "./device-rules.js";
import { SETTING_LEVELS, SettingValueSchema, ShownDeviceSettingSchema } from "./device-settings.js";
import { HOME_STATE_KINDS } from "./device-states.js";
import { DeviceVoiceSchema } from "./device-voice.js";
import { JOIN_REFUSALS, JoinTicketSchema, JoinUnitSchema } from "./device-messages.js";
import { BoardCableSchema, DeviceMissedDaysSchema, DeviceRecordSchema } from "./device-registry.js";
import { NamedDeviceIdSchema } from "./named-device.js";
import {
  DeviceShowsSchema,
  HomeShowSchema,
  HOME_HISTORY_KEEPS,
  HOME_OTHERS_MAX,
  HOME_READING_KINDS,
  HomeComfortableSchema,
  HomeNameSchema,
  HomeReadingKindSchema,
} from "./home-sensors.js";
import { DeviceHealthSchema } from "./door-ipc.js";
import { HubPortSchema, IpAddressSchema } from "./hub-ipc.js";
import { AskedAgainSchema } from "./password-input.js";
import { LinkNameSchema, MANIFEST_MAX_BYTES, ManifestDigestSchema } from "./link-manifest.js";
import { SUPPORTED_LOCALES } from "./i18n.js";
import { MATCH_CHOICES, MatchNumberSchema } from "./join.js";
import { PairingCodeSchema } from "./pairing.js";
import { PermitHolderSchema, PERMITS } from "./permits.js";
import type { SensorKind } from "./sensor-kinds.js";
import { ServerNameSchema, UnitIdSchema, WaitingUnitSchema } from "./units.js";

/**
 * The `hardware` command: the devices the owner serves, added, named and taken out while it runs. What a device itself
 * says is another command (`device`), on an endpoint of its own.
 *
 * An id and a name are read by the owner, which says what is wrong with one: here each is only bounded.
 */
const said = z.string().max(256);
const homeKinds = z.array(HomeReadingKindSchema).max(HOME_READING_KINDS.length + HOME_OTHERS_MAX);

/** The most reminders that one device's page offers to give away at once. */
export const LEFT_REMINDERS_MAX = 100;

export const HardwarePayloadSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("list") }),
  /** One of them, with the manifests it sent as a person reviews them. */
  z.strictObject({ action: z.literal("show"), id: said }),
  /** What one is, can do and is like now (`DeviceFactsSchema`): of their own and the household's, for anybody at home. */
  z.strictObject({ action: z.literal("facts"), id: said }),
  /** With no `id`, one made of its name. */
  z.strictObject({ action: z.literal("add"), id: said.optional(), name: said.optional() }),
  z.strictObject({ action: z.literal("rename"), id: said, name: said }),
  /** The next thing said to it begins with nothing before it: its chat keeps what was said, and Tavi is not given it. */
  z.strictObject({ action: z.literal("fresh"), id: said }),
  /** Where it stands; null when nobody says. */
  z.strictObject({ action: z.literal("area"), id: said, area: said.nullable() }),
  /**
   * Whose it is, and with that whose memory, reminders and accounts it answers from: `household`, or a person by their id or
   * name; null for nobody's in particular.
   */
  z.strictObject({
    action: z.literal("belongs"),
    id: said,
    to: said.nullable(),
    /** Its purpose is the next holder's to read and change; without it, theirs begins empty. */
    keepPurpose: z.literal(true).optional(),
  }),
  /**
   * What the device is for, which everything said to it is answered by: read with neither, saved with `text` against the
   * revision that was read. The household's is an admin's, and a person's own theirs alone. `history` adds the earlier ones.
   */
  z
    .strictObject({
      action: z.literal("purpose"),
      id: said,
      text: ChatInstructionsTextSchema.optional(),
      expectedRevision: z.number().int().nonnegative().optional(),
      /** Whose it was as it was read: what one wrote for a device of their own is not saved for whoever has it by then. */
      expectedHolder: said.optional(),
      history: z.literal(true).optional(),
    })
    .refine((asked) => new Set([asked.text, asked.expectedRevision, asked.expectedHolder].map((one) => one === undefined)).size === 1, {
      message: "a purpose is saved with the revision and the holder it was read at",
    }),
  /**
   * Gives the household those reminders of the asker's that were set at this device, which is the household's now and says them no
   * more. Each is named: one set since is given by nobody who did not see it.
   */
  z.strictObject({ action: z.literal("give-reminders"), id: said, reminders: z.array(said).min(1).max(LEFT_REMINDERS_MAX) }),
  /** What it is, in the household's own words, kept beside its maker's sentence; null for none. */
  z.strictObject({ action: z.literal("about"), id: said, about: z.string().max(1_024).nullable() }),
  /**
   * How it speaks and what its chat may use: what is named is changed, the rest stays, and null is as the household has it.
   * `voice` is one that is set up for the door, or for a device with a sidecar of its own one that the sidecar knows.
   */
  z.strictObject({
    action: z.literal("speech"),
    id: said,
    language: z.enum(SUPPORTED_LOCALES).nullable().optional(),
    voice: said.nullable().optional(),
    tools: z.array(said).max(64).nullable().optional(),
  }),
  /**
   * What its screen shows of the home's sensors, always and only when it is asked for: each list in place of the one before,
   * and none with an empty one. A list that is not there stays, but for a kind that the other one takes.
   */
  z.strictObject({ action: z.literal("shows"), id: said, shows: DeviceShowsSchema.optional(), asked: DeviceShowsSchema.optional() }),
  /** What one of its buttons asks in its chat when a person presses it; null for nothing. */
  z.strictObject({
    action: z.literal("button"),
    id: said,
    button: said,
    say: z.string().max(1_024).nullable(),
    lang: z.enum(SUPPORTED_LOCALES).optional(),
    on: z.enum(DEVICE_BUTTON_GESTURES).optional(),
  }),
  /**
   * What the chats of `who` may be told of it from now on: `person:<principal>` or `device:<id>`, or the name of an admin or a
   * device. Nothing with an empty `can`.
   */
  z.strictObject({ action: z.literal("permit"), id: said, who: said, can: z.array(z.enum(PERMITS)).max(PERMITS.length) }),
  /** What it sets off by itself, which only an owner that runs can say: no more than that, or once a rule is made or taken away. */
  z.strictObject({ action: z.literal("rules"), id: said }),
  z.strictObject({ action: z.literal("add-rule"), id: said, rule: DeviceRuleAskedSchema }),
  z.strictObject({ action: z.literal("remove-rule"), id: said, rule: said }),
  /** Its settings, which only an owner that runs can say: no more than that, or once one is changed. */
  z.strictObject({ action: z.literal("settings"), id: said }),
  /** One of them, of its board where it has several with that setting: another value, whether that holds when it is changed at the device, or who may change it. */
  z.strictObject({
    action: z.literal("set"),
    id: said,
    board: said.optional(),
    setting: said,
    value: SettingValueSchema.optional(),
    pinned: z.boolean().optional(),
    level: z.enum(SETTING_LEVELS).optional(),
  }),
  /** Its readings among the home's sensors, which only an owner that runs can say: no more than that, or once something is changed. */
  z.strictObject({ action: z.literal("home"), id: said }),
  /**
   * Puts `reading` in this room, which is made where it is none yet; null, in none. With no reading, all of them that a room can
   * have: of several of one kind the first that is in no room, and the others stay where they are.
   */
  z.strictObject({
    action: z.literal("room"),
    id: said,
    board: said.optional(),
    reading: said.optional(),
    room: said.nullable(),
  }),
  /** Its doors, alarms and presence sensors, which only an owner that runs can say. Of its own: whoever is older asks for none. */
  z.strictObject({ action: z.literal("watches"), id: said }),
  /**
   * Puts one of those in this room, which is made where it is none yet (null: in none), calls it `name` (null: nothing of its
   * own), or says of a door that it is a window. What is not asked stays as it is; with no room and no name it is in no home.
   */
  z.strictObject({
    action: z.literal("place"),
    id: said,
    board: said.optional(),
    sensor: said,
    room: said.nullable().optional(),
    name: z.string().max(200).nullable().optional(),
    is: z.enum(["door", "window"]).optional(),
  }),
  /**
   * What the whole home remembers from now on beside what it does, and no more, and for how long. What changes is said, and not
   * what comes of it: a page may not know what somebody else turned on since, and what is no more remembered is deleted.
   */
  z.strictObject({
    action: z.literal("remember"),
    id: said,
    on: homeKinds.optional(),
    off: homeKinds.optional(),
    keep: z.enum(HOME_HISTORY_KEEPS).optional(),
  }),
  /**
   * When the device `screen` shows `kinds` of every room: without them, those that this one measures. `on`: always, or with
   * `asked` for some minutes once somebody asks for them. Not `on`: not always any more, and with `asked: false` never.
   */
  z.strictObject({
    action: z.literal("screen"),
    id: said,
    screen: said,
    on: z.boolean(),
    asked: z.boolean().optional(),
    kinds: DeviceShowsSchema.min(1).optional(),
  }),
  /**
   * What is comfortable in the whole home, or in one room of it; null, as it is until somebody says, and of a room as in the
   * rest of the home. `outside`: in that room nothing is.
   */
  z.strictObject({
    action: z.literal("comfortable"),
    id: said,
    room: HomeNameSchema.optional(),
    outside: z.boolean().optional(),
    temperature: HomeComfortableSchema.shape.temperature.nullable(),
    humidity: HomeComfortableSchema.shape.humidity.nullable(),
  }),
  /** Has it measure now what one of its readings is of, and waits for that. */
  z.strictObject({ action: z.literal("measure"), id: said, board: said.optional(), reading: said }),
  /**
   * Puts a reading right by one that a person trusts more: what that shows now, in the reading's unit. It is measured first
   * where it can be, and the setting that corrects it becomes what it was and the difference. Null, as its maker sent it.
   */
  z.strictObject({ action: z.literal("correct"), id: said, board: said.optional(), reading: said, shows: z.number().nullable() }),
  /** The pages on its screen of what somebody asked it for, which only an owner that runs can say: no more than that, or once one is changed. */
  z.strictObject({ action: z.literal("pages"), id: said }),
  /** One of them gets a name, or with null none, or is taken off: it can be put back at the device for ten minutes. */
  z.strictObject({
    action: z.literal("page"),
    id: said,
    page: DevicePageIdSchema,
    name: said.refine(isPageName, "a name has a letter in it").nullable(),
  }),
  z.strictObject({ action: z.literal("remove-page"), id: said, page: DevicePageIdSchema }),
  /**
   * After how many days without a word the person of a device that comes and goes is told, null for never, and whether what
   * such a one, or one that says which faults it has, last said is kept. What is kept already goes with that. What is not
   * named stays.
   */
  z.strictObject({
    action: z.literal("away"),
    id: said,
    missedAfterDays: DeviceMissedDaysSchema.nullable().optional(),
    keepsSaid: z.boolean().optional(),
  }),
  /**
   * The faults it says it has, which only an owner that runs can say: no more than that, or once something is changed. `list`,
   * of its board where several have one of that name, with how much a new code in it matters, null for as its maker says;
   * `keeps`: for how long one is kept once it is gone.
   */
  z.strictObject({
    action: z.literal("faults"),
    id: said,
    board: said.optional(),
    list: said.optional(),
    level: z.enum(FAULT_LEVELS).nullable().optional(),
    keeps: z.enum(FAULT_KEEPS).optional(),
  }),
  /** Whether its own screen may approve what stays on this computer. */
  z.strictObject({ action: z.literal("approvals"), id: said, on: z.boolean() }),
  /** Serves it no longer. While an alarm of its sounds, only with `sounding`: whoever asks was told of that. */
  z.strictObject({ action: z.literal("remove"), id: said, sounding: z.literal(true).optional(), password: AskedAgainSchema }),
  /** Takes one of its boards out, with what was approved of it: `sounding` as for the whole. */
  z.strictObject({
    action: z.literal("forget"),
    id: said,
    board: said,
    sounding: z.literal(true).optional(),
    password: AskedAgainSchema,
  }),
  /**
   * A code for one board to join it with, at the door: in the place of `replaces`, when that is named, whose alarm is not
   * told any more once the new one is called something else: `sounding` as for `forget`.
   */
  z.strictObject({
    action: z.literal("pair"),
    id: said,
    replaces: said.optional(),
    sounding: z.literal(true).optional(),
    password: AskedAgainSchema,
  }),
  /** Says that a board of its is plugged into this port of the owner's own computer: `board`, or one named here. */
  z.strictObject({ action: z.literal("plug"), id: said, board: said.optional(), cable: BoardCableSchema }),
  /** The serial ports of the owner's own computer that nobody has said a board of a device is on. */
  z.strictObject({ action: z.literal("ports") }),
  /** Has the door listen on one of them for ten minutes: the board that says there who it is waits with the units. */
  z.strictObject({ action: z.literal("listen"), cable: BoardCableSchema }),
  /** Hands over the manifest of a board that names one it cannot send: a person approves it as one that the board sent. */
  z.strictObject({ action: z.literal("describe"), id: said, board: said, text: z.string().max(MANIFEST_MAX_BYTES) }),
  /**
   * Puts a manifest that waits in force: the board's, or the device's own. `digest` is the one the person was shown, so
   * one that came since is not approved unseen; `marked` says they saw what in it reads like an instruction. `keepsSaid`: as
   * `away` takes it, of one that says it comes and goes, or which faults it has.
   */
  z.strictObject({
    action: z.literal("approve"),
    id: said,
    board: said.optional(),
    digest: ManifestDigestSchema,
    marked: z.literal(true).optional(),
    keepsSaid: z.boolean().optional(),
    password: AskedAgainSchema,
  }),
  /** What one unit joins this household with, for whoever hands it over. */
  z.strictObject({
    action: z.literal("ticket"),
    /** What the unit is to call itself; one made at random, else. */
    board: said.optional(),
    password: AskedAgainSchema,
  }),
  /** The units that can be joined over the home network: those that announce themselves, or the one at an address. */
  z.strictObject({ action: z.literal("nearby"), at: said.optional() }),
  /** What a new device finds this server by; with a name, an admin has it listed as that from now on, or with null as the one made of its id. The owner reads it, and says what is wrong with one. */
  z.strictObject({ action: z.literal("server"), name: z.string().max(256).nullable().optional() }),
  /** Whether the home's boards may reach this Tavi: on, the door's program is run too, at every login where the rest of Tavi starts then. */
  z.strictObject({ action: z.literal("door"), on: z.boolean(), password: AskedAgainSchema }),
  /** The units whose person picked this server on their own screen: they ask to be added, and show a code there, or a number. */
  z.strictObject({ action: z.literal("asking") }),
  /** Takes one of them off that list: it is told that it was turned away, and is not listed again for ten minutes. */
  z.strictObject({ action: z.literal("turn-away"), at: said, unit: UnitIdSchema }),
  /**
   * Proves the setup code of the unit there and hands it a ticket: it then waits with the rest. With no `code`, that of a
   * unit whose button was just pressed. The code is kept nowhere. With a `number`, the one that a person found on its screen among
   * those of `numbers`: a wrong one ends it, and `later` is
   * that nobody has said yes on the unit yet. Both together are no request.
   */
  z.strictObject({
    action: z.literal("join"),
    at: said,
    unit: UnitIdSchema,
    code: z.string().max(128).optional(),
    number: MatchNumberSchema.optional(),
    password: AskedAgainSchema,
  }),
  /**
   * The numbers to find the one on the screen of a unit that asks among: none for one that shows a code. `none`: a person says that the
   * unit shows none of these, and its number is over.
   */
  z.strictObject({ action: z.literal("numbers"), at: said, unit: UnitIdSchema, none: z.literal(true).optional() }),
  /** `describe`, of a unit that waits. */
  z.strictObject({ action: z.literal("describe-unit"), unit: UnitIdSchema, text: z.string().max(MANIFEST_MAX_BYTES) }),
  /** The units that joined with one, and the boards on cables, that wait for a person to say what they are to be. */
  z.strictObject({ action: z.literal("units") }),
  /**
   * Makes a unit that waits a board of the device `into`, in the place of `replaces` when that is named; or else a device by
   * itself, with an id made of its name, or of what its maker calls it. `cameAt` and `digest` are of the unit as the person was
   * shown it: one that joined again since is not let in unseen, and the description they saw is approved with it. `sounding` as
   * for `forget`, where it takes a place under another name than that board had, and `keepsSaid` as for `approve`.
   */
  z.strictObject({
    action: z.literal("accept"),
    unit: UnitIdSchema,
    cameAt: z.iso.datetime(),
    id: said.optional(),
    name: said.optional(),
    area: said.optional(),
    about: z.string().max(1_024).optional(),
    /** Whose it is from the start, as `belongs` takes it; nobody's in particular, else. Of a device of its own only. */
    belongs: said.optional(),
    into: said.optional(),
    replaces: said.optional(),
    /** What the household calls the board; what it calls itself, else. */
    board: said.optional(),
    digest: ManifestDigestSchema.optional(),
    marked: z.literal(true).optional(),
    keepsSaid: z.boolean().optional(),
    sounding: z.literal(true).optional(),
    password: AskedAgainSchema,
  }),
  /** Turns one away: the token it was given is good for nothing. */
  z.strictObject({ action: z.literal("decline"), unit: UnitIdSchema }),
]);
export type HardwarePayload = z.infer<typeof HardwarePayloadSchema>;

/** One of a device's manifests: what waits for a person, else what is in force. */
const manifest = {
  /** Null for a device that is one thing. */
  board: LinkNameSchema.nullable(),
  state: z.enum(DEVICE_MANIFEST_STATES),
  digest: ManifestDigestSchema,
  sentAt: z.string(),
  /** When one of this board's was approved last. */
  approvedAt: z.string().nullable(),
  /** What its maker says it is and has. Absent for one that this release cannot read. */
  declares: z
    .strictObject({
      device: ManifestDeviceSchema,
      capabilities: z.array(z.string()).readonly(),
      readings: z.array(z.string()).readonly(),
      events: z.array(z.string()).readonly(),
      tools: z.array(z.string()).readonly(),
      settings: z.array(z.string()).readonly(),
      /** Its lists of faults, whose codes are kept unless its person says otherwise. */
      faults: z.array(z.string()).readonly(),
      /** Its buttons, by the ids that a rule and a question name them by. */
      buttons: z.array(z.string()).readonly(),
      /** Its buttons that may say yes to a card, once it is approved and while the board is on this computer's cable. */
      confirms: z.array(z.string()).readonly(),
      /** It comes and goes: what it last said is kept while it is away, unless its person says otherwise. */
      comes: z.literal(true).optional(),
    })
    .optional(),
};
export const HardwareManifestSchema = z.strictObject(manifest);
export type HardwareManifest = z.infer<typeof HardwareManifestSchema>;
export const HardwareManifestReviewSchema = z.strictObject({
  ...manifest,
  /** Its maker's texts, cleaned, each with where it is; `marked`: it reads like an instruction, or hid characters. */
  texts: z.array(z.strictObject({ at: z.string(), text: z.string(), marked: z.boolean() })).readonly(),
  /** All of it, its texts cleaned. */
  manifest: z.record(z.string(), z.unknown()).optional(),
  /** What is another than in the one in force, field by field. */
  changes: z
    .strictObject({
      fields: z.array(z.strictObject({ field: z.string(), before: z.string().optional(), after: z.string().optional() })).readonly(),
      more: z.number().int().nonnegative(),
    })
    .optional(),
  /** The other devices it is approved for: one model's manifest is the same on every unit. */
  alsoOn: z.array(z.string()).readonly(),
});
export type HardwareManifestReview = z.infer<typeof HardwareManifestReviewSchema>;

/** What a device tells of itself and of what is before it, beside its readings and presses. */
export const HARDWARE_NOTICED_KINDS = [
  "range.distance",
  "range.cliff",
  "motion.tilt",
  "motion.pickup",
  "motion.tap",
  "motion.fall",
] as const satisfies readonly SensorKind[];

/** What the device, or one of its boards, says now. */
export const HardwareReportSchema = z.strictObject({
  /** Null for a device that is one thing. */
  board: LinkNameSchema.nullable(),
  /** It comes and goes: a `stale` reading of it is what was so before it left. */
  comes: z.literal(true).optional(),
  /**
   * The last of each reading it was let report, with when it was taken; `stale` once it is too old to go by. One that its
   * manifest gives a name of its own has that `id` and the `unit` it says, and what its maker calls it as `title`. `saidAt`
   * is when the device said it, later than `at` where it said again what it had.
   */
  readings: z
    .array(
      z.strictObject({
        quantity: z.string(),
        id: z.string().optional(),
        unit: z.string().optional(),
        title: z.string().optional(),
        value: z.number(),
        at: z.string(),
        saidAt: z.string().optional(),
        stale: z.boolean(),
      }),
    )
    .readonly(),
  /** The last of each thing it told of itself and of what is before it. A `range.distance` with no `distanceMm` found nothing near. */
  noticed: z
    .array(
      z.strictObject({
        kind: z.enum(HARDWARE_NOTICED_KINDS),
        distanceMm: z.number().optional(),
        edge: z.boolean().optional(),
        upright: z.boolean().optional(),
        at: z.string(),
      }),
    )
    .readonly()
    .optional(),
  /** The last press of a button or a pad. */
  pressed: z.strictObject({ button: z.string(), at: z.string() }).optional(),
  /** The last it said of its battery, of one that does not say how it is now. */
  battery: z.strictObject({ pct: z.number(), charging: z.boolean().optional(), at: z.string() }).optional(),
  /** What its lists of its own hold, in words, of those its description in force has: `added` is new since `changedAt`. */
  lists: z
    .array(
      z.strictObject({
        name: z.string(),
        entries: z.array(z.string()).readonly(),
        added: z.array(z.string()).readonly(),
        changedAt: z.string().optional(),
      }),
    )
    .readonly()
    .optional(),
  /** How it is, of a board that is connected. */
  health: DeviceHealthSchema.extend({ at: z.string() }).optional(),
  /** The digest of the manifest it names, while nobody has given its text. */
  names: ManifestDigestSchema.optional(),
});
export type HardwareReport = z.infer<typeof HardwareReportSchema>;

export const ServedDeviceSchema = DeviceRecordSchema.extend({
  reports: z.array(HardwareReportSchema).readonly(),
  manifests: z.array(HardwareManifestSchema).readonly(),
  /** The folder its sidecar connects through, on the owner's computer. */
  folder: z.string(),
  /** Its endpoint is open. */
  answers: z.boolean(),
  /** A board of it, or its sidecar, is connected now. */
  connected: z.boolean(),
  /**
   * It comes and goes, by a description that is in force; `awaySince`: when it was last here, while it is away. `untold`: the
   * heartbeat of who asks does not tell them that it is missed, since that is off, or does not look at the devices.
   */
  comes: z.strictObject({ awaySince: z.string().optional(), untold: z.literal(true).optional() }).optional(),
  /** It says which faults it has, by a description that is in force. */
  hasFaults: z.literal(true).optional(),
});
export type ServedDeviceInfo = z.infer<typeof ServedDeviceSchema>;

/** Who a device could be given to. */
export const DeviceTakersSchema = z.strictObject({
  /** People have accounts here. Without, a device that is not the household's is the main admin's, whoever it was given to. */
  accountsOn: z.boolean(),
  /** Everybody beside the household, the main admin first. */
  people: z.array(z.strictObject({ id: z.string(), name: z.string() })).readonly(),
});
export type DeviceTakers = z.infer<typeof DeviceTakersSchema>;

export const HardwareListSchema = z.strictObject({
  devices: z.array(ServedDeviceSchema).readonly(),
  /** Whether boards can dial in: `unheard` while the door is on with no `tavi door serve` running. Absent with no owner. */
  door: z.enum(["on", "off", "unheard"]).optional(),
  takers: DeviceTakersSchema,
  /** The home's rooms by name, in the order they are shown: a device stands in one of them. */
  rooms: z.array(z.string()).readonly(),
});
export type HardwareList = z.infer<typeof HardwareListSchema>;
/** One whose chats could be told of a device, with what they may be. */
export const HardwarePermitSchema = z.strictObject({
  holder: PermitHolderSchema,
  name: z.string(),
  can: z.array(z.enum(PERMITS)).readonly(),
  /** A person who is no admin: they may be let do what is in `PERMITS_FOR_MEMBERS`, and nothing else. */
  member: z.literal(true).optional(),
});
export type HardwarePermit = z.infer<typeof HardwarePermitSchema>;
/** Whose a device is. */
export const DeviceWhoseSchema = DeviceTakersSchema.extend({
  /** Whom it answers as now: a person's id, or the household's. */
  answersAs: z.string(),
});
export type DeviceWhose = z.infer<typeof DeviceWhoseSchema>;

export const HardwareShownSchema = z.strictObject({
  device: ServedDeviceSchema,
  reviews: z.array(HardwareManifestReviewSchema).readonly(),
  /** The voices that are set up for the door beside each language's own. */
  voices: z.array(z.strictObject({ name: DeviceVoiceSchema, lang: z.enum(SUPPORTED_LOCALES) })).readonly(),
  /** The tools its own chat could be held to (`speech`); none with no owner. */
  tools: z.array(z.string()).readonly(),
  /** Everybody who could be given a permit for it: each admin, each other device, itself, and, where it says which faults it has, each member. */
  permits: z.array(HardwarePermitSchema).readonly(),
  whose: DeviceWhoseSchema,
  /**
   * The asker's own reminders that were set at it and that it does not say, for being the household's; `prompt` is what one
   * has an agent do, which everybody at home could read once it was given. Absent from an older owner.
   */
  left: z
    .array(z.strictObject({ reminderId: z.string(), text: z.string(), prompt: z.string().optional() }))
    .readonly()
    .optional(),
});
export type HardwareShown = z.infer<typeof HardwareShownSchema>;
/** What `purpose` answers: what the device is for now, and with `history` what it was for before, newest first. */
export const HardwarePurposeSchema = z.strictObject({
  id: z.string(),
  /** Whom the device belongs to, whose purpose this is; what a save sends back as `expectedHolder`. */
  holder: z.string(),
  /** 0 when nobody ever said; what a save sends back as `expectedRevision`. */
  revision: z.number().int().nonnegative(),
  current: PlacePurposeRevisionSchema.nullable(),
  revisions: z.array(PlacePurposeRevisionSchema).max(CHAT_INSTRUCTIONS_HISTORY_MAX).optional(),
});
export type HardwarePurpose = z.infer<typeof HardwarePurposeSchema>;
/** What `rename` answers a member, of a device of their own: what else is known of it is an admin's. */
export const HardwareRenamedSchema = z.strictObject({ id: z.string(), name: z.string() });
export type HardwareRenamed = z.infer<typeof HardwareRenamedSchema>;
/** What every action that changes a device answers: the device as it is now, or as it was when it was taken out. */
export const HardwareChangeSchema = z.strictObject({ device: ServedDeviceSchema });
export type HardwareChange = z.infer<typeof HardwareChangeSchema>;

/** What a device's rules are, asked for or changed. */
export const HardwareRulesSchema = HardwareChangeSchema.extend({
  rules: z.array(ShownDeviceRuleSchema).readonly(),
  offers: DeviceRuleOffersSchema,
});
export type HardwareRules = z.infer<typeof HardwareRulesSchema>;
/** What `settings` and `set` answer. */
export const HardwareSettingsSchema = HardwareChangeSchema.extend({
  settings: z.array(ShownDeviceSettingSchema).readonly(),
  /** Something of it is connected, to take another value now. */
  connected: z.boolean(),
});
export type HardwareSettings = z.infer<typeof HardwareSettingsSchema>;
/** One of a device's lists of faults, with what it held as each part of the device last read it. */
export const HardwareFaultListSchema = z.strictObject({
  board: LinkNameSchema.nullable(),
  id: z.string(),
  title: z.string(),
  about: z.string().optional(),
  level: z.enum(FAULT_LEVELS),
  /** What its maker says, where a person says otherwise. */
  made: z.enum(FAULT_LEVELS).optional(),
  /** Empty while it was not read yet. */
  read: z
    .array(
      z.strictObject({
        from: FaultNameSchema.nullable(),
        at: z.iso.datetime(),
        /** There were more codes than these. */
        more: z.literal(true).optional(),
        /** Those that are there and those that are gone, the last to come first. */
        faults: z
          .array(DeviceFaultSchema.pick({ code: true, firstSeen: true, lastSeen: true, goneSince: true, timesBack: true }))
          .readonly(),
      }),
    )
    .readonly(),
});
export type HardwareFaultList = z.infer<typeof HardwareFaultListSchema>;
/** What `faults` answers. */
export const HardwareFaultsSchema = HardwareChangeSchema.extend({ lists: z.array(HardwareFaultListSchema).readonly() });
export type HardwareFaults = z.infer<typeof HardwareFaultsSchema>;
/** A reading that a device's manifest declares, and what it is among the home's sensors. */
export const DeviceReadingSchema = z.strictObject({
  board: LinkNameSchema.nullable(),
  id: z.string(),
  quantity: z.string(),
  unit: z.string(),
  /** What its maker calls it. */
  title: z.string().optional(),
  /** The kind a room has it as; absent where a room cannot have it, in a unit that is not the one its quantity is kept in. */
  is: HomeReadingKindSchema.optional(),
  room: HomeNameSchema.optional(),
  /** The settings of its board that say how often it comes, and what is added to it. */
  every: z.string().optional(),
  /** Only where it may be set from here now. */
  correctedBy: z.string().optional(),
  /** It can be measured now, which takes no longer than this. */
  measureMs: z.number().int().positive().optional(),
});
export type DeviceReading = z.infer<typeof DeviceReadingSchema>;
/** What `home`, `room`, `remember` and `comfortable` answer. */
export const HardwareHomeSchema = HardwareChangeSchema.extend({
  readings: z.array(DeviceReadingSchema).readonly(),
  /** The home's rooms, in the order they are shown. */
  rooms: z.array(HomeNameSchema).readonly(),
  /** What the whole home remembers; none, nothing. */
  history: z.strictObject({ kinds: z.array(HomeReadingKindSchema).readonly(), keep: z.enum(HOME_HISTORY_KEEPS) }).optional(),
  /** Where somebody said what is comfortable; and in which rooms it is otherwise, or nothing is. */
  comfortable: HomeComfortableSchema,
  otherwise: z
    .array(z.strictObject({ room: HomeNameSchema, comfortable: HomeComfortableSchema.optional(), outside: z.literal(true).optional() }))
    .readonly(),
  /** The devices that show something, with what each shows of the home, always and once it is asked. */
  screens: z
    .array(z.strictObject({ id: NamedDeviceIdSchema, name: z.string(), shows: DeviceShowsSchema, asked: DeviceShowsSchema }))
    .readonly(),
  /** All of the home that a screen may be let show, with what its maker calls one that Tavi has no word for. None from a server of before this. */
  has: z
    .array(z.strictObject({ kind: HomeShowSchema, title: z.string().optional() }))
    .readonly()
    .optional(),
  /** False where the home's sensors are not read: it can be told, and nothing comes of it. */
  reads: z.boolean(),
});
export type HardwareHome = z.infer<typeof HardwareHomeSchema>;
/** A door, an alarm or a presence sensor that a device's manifest declares, where it is in the home, and how it was last. */
export const DeviceWatchSchema = z.strictObject({
  board: LinkNameSchema.nullable(),
  id: z.string(),
  is: z.enum(HOME_STATE_KINDS),
  /** What a person calls it. */
  name: HomeNameSchema.optional(),
  room: HomeNameSchema.optional(),
  /**
   * What it said last: absent while it has said nothing, and of a presence sensor, as who is there has a permit of its own.
   * `on`: open, or sounding, since then. `lost`: it is not heard any more, so how it is now is not known.
   */
  said: z.strictObject({ on: z.boolean(), since: z.iso.datetime(), heard: z.iso.datetime(), lost: z.boolean() }).optional(),
});
export type DeviceWatch = z.infer<typeof DeviceWatchSchema>;
/**
 * What may be told of one now: `on` is open or sounding, `off` closed or quiet, `lost` that it is not heard and so not known,
 * `alarm-lost` that it sounded and is not heard any more, which stays an alarm. `isAway`: whoever says it is not reached just
 * now, so that nobody knows whether any of them is heard.
 */
export function watchedAs({ is, said }: DeviceWatch, isAway = false): "never" | "lost" | "off" | "on" | "alarm-lost" {
  if (said === undefined) return "never";
  if (!said.lost && !isAway) return said.on ? "on" : "off";
  return said.on && is !== "door" && is !== "window" ? "alarm-lost" : "lost";
}
/** What `watches` and `place` answer. */
export const HardwareWatchesSchema = HardwareChangeSchema.extend({
  watches: z.array(DeviceWatchSchema).readonly(),
  /** The home's rooms, in the order they are shown. */
  rooms: z.array(HomeNameSchema).readonly(),
  /** The home reads sensors now: `tavi.sensors` is on. */
  reads: z.boolean(),
});
export type HardwareWatches = z.infer<typeof HardwareWatchesSchema>;
/** What `measure` answers: what the reading is now. */
export const HardwareMeasuredSchema = HardwareChangeSchema.extend({ value: z.number() });
export type HardwareMeasured = z.infer<typeof HardwareMeasuredSchema>;
/** What `correct` answers: what is added to the reading, and what it showed before that, where it was put right by another. */
export const HardwareCorrectedSchema = HardwareSettingsSchema.extend({
  correction: z.number(),
  measured: z.number().optional(),
  /** The device has not taken it yet: it holds once it has. */
  waits: z.literal(true).optional(),
});
export type HardwareCorrected = z.infer<typeof HardwareCorrectedSchema>;
/** What `pages`, `page` and `remove-page` answer: nothing of when any was looked at. */
export const HardwarePagesSchema = HardwareChangeSchema.extend({
  pages: z
    .array(
      z.strictObject({
        id: DevicePageIdSchema,
        /** What somebody called it. */
        name: z.string().optional(),
        on: z.array(z.strictObject({ kind: z.enum(DEVICE_THING_KINDS), title: z.string() })).readonly(),
        /** It is there when nobody is, in place of the clock. */
        rests: z.literal(true).optional(),
      }),
    )
    .readonly(),
  /** A screen that has such pages is connected. */
  connected: z.boolean(),
});
export type HardwarePages = z.infer<typeof HardwarePagesSchema>;
/** What `permit` answers: `permits` as `show` has it. */
export const HardwarePermittedSchema = HardwareChangeSchema.extend({ permits: HardwareShownSchema.shape.permits });
export type HardwarePermitted = z.infer<typeof HardwarePermittedSchema>;

export const HardwarePluggedSchema = HardwareChangeSchema.extend({
  /** Which of its boards that is. */
  board: LinkNameSchema,
  /** A `tavi door serve` is running, to open the port. */
  running: z.boolean(),
});
export type HardwarePlugged = z.infer<typeof HardwarePluggedSchema>;

export const HardwarePortsSchema = z.strictObject({ ports: z.array(z.string()).readonly() });
export type HardwarePorts = z.infer<typeof HardwarePortsSchema>;
/** What `listen` answers. */
export const HardwareListeningSchema = z.strictObject({ port: z.string(), until: z.iso.datetime() });
export type HardwareListening = z.infer<typeof HardwareListeningSchema>;

export const HardwareUnitSchema = WaitingUnitSchema.extend({
  /** What it says it is, once its description is here. */
  review: HardwareManifestReviewSchema.optional(),
  /** The board it was before it was reset, whose place is still there. */
  was: z.strictObject({ device: NamedDeviceIdSchema, board: LinkNameSchema }).optional(),
});
export type HardwareUnit = z.infer<typeof HardwareUnitSchema>;
export const HardwareUnitsSchema = z.strictObject({ units: z.array(HardwareUnitSchema).readonly() });
export type HardwareUnits = z.infer<typeof HardwareUnitsSchema>;
export const HardwareAcceptedSchema = HardwareChangeSchema.extend({ board: LinkNameSchema });
export type HardwareAccepted = z.infer<typeof HardwareAcceptedSchema>;
export const HardwareDeclinedSchema = z.strictObject({ unit: UnitIdSchema });
export type HardwareDeclined = z.infer<typeof HardwareDeclinedSchema>;
/** What `describe-unit` answers: the unit whose description is here now. */
export const HardwareDescribedSchema = z.strictObject({ unit: UnitIdSchema });
export type HardwareDescribed = z.infer<typeof HardwareDescribedSchema>;
/** A unit on the network: its own word, which nothing has proved yet. */
export const NearbyUnitSchema = z.strictObject({
  /** Where it answers, an address and a port. */
  at: z.string(),
  says: JoinUnitSchema,
  /** The devices a person approved the description for that it says it has. */
  sameAs: z.array(z.string()).readonly(),
});
export type NearbyUnit = z.infer<typeof NearbyUnitSchema>;
export const HardwareNearbySchema = z.strictObject({ units: z.array(NearbyUnitSchema).readonly() });
export type HardwareNearby = z.infer<typeof HardwareNearbySchema>;
/** One that asks to be added, since `since`. */
export const AskingUnitSchema = NearbyUnitSchema.extend({ since: z.iso.datetime() });
export type AskingUnit = z.infer<typeof AskingUnitSchema>;
/** What `asking` and `turn-away` answer: the one that has asked longest first. */
export const HardwareAskingSchema = z.strictObject({ units: z.array(AskingUnitSchema).readonly() });
export type HardwareAsking = z.infer<typeof HardwareAskingSchema>;
/** What `numbers` answers: one of them is on the unit's screen, and which is not said. */
export const HardwareNumbersSchema = z.strictObject({ numbers: z.array(MatchNumberSchema).max(MATCH_CHOICES).readonly() });
export type HardwareNumbers = z.infer<typeof HardwareNumbersSchema>;
export const HardwareServerSchema = z.strictObject({
  name: ServerNameSchema,
  /** A person chose that name. */
  given: z.boolean(),
  door: z.enum(["on", "off", "unheard"]),
  port: HubPortSchema,
  /** Where on the home network it is, while the door is on. */
  addresses: z.array(z.string()).readonly(),
  /** Why a device that looks for it may not find it. */
  hidden: z.enum(["wsl", "container"]).optional(),
});
export type HardwareServer = z.infer<typeof HardwareServerSchema>;
/** How the door is once it was turned on or off. */
export const HardwareDoorSchema = z.strictObject({
  door: z.enum(["on", "off", "unheard"]),
  /** While boards can join: whether its program comes back by itself after a restart (`login`), or runs until then (`now`). */
  kept: z.enum(["login", "now"]).optional(),
  /** Why no board can join yet, though it is on. */
  unkept: z
    .discriminatedUnion("why", [
      /** Nothing here runs a program for this account: a person does, with this command. */
      z.strictObject({ why: z.literal("by-hand"), command: z.string() }),
      /** An administrator's service does, and is stopped. */
      z.strictObject({ why: z.literal("service"), path: z.string() }),
      /** The service manager was asked to, and said this. */
      z.strictObject({ why: z.literal("failed"), said: z.string() }),
      /** It runs, and could open no address: the port is taken, or this computer is on no home network. */
      z.strictObject({ why: z.literal("closed"), port: HubPortSchema }),
      /** It was started, and has not said that it listens. */
      z.strictObject({ why: z.literal("starting") }),
    ])
    .optional(),
});
export type HardwareDoor = z.infer<typeof HardwareDoorSchema>;
export const HardwareJoinSchema = z.discriminatedUnion("state", [
  /** It has its ticket, and comes to the door by itself. */
  z.strictObject({ state: z.literal("joined"), unit: UnitIdSchema }),
  /** Not its code; `left` more may be tried. */
  z.strictObject({ state: z.literal("wrong"), left: z.number().int().nonnegative() }),
  /** It takes no code just now: after wrong ones, or with its button not pressed. */
  z.strictObject({ state: z.literal("later") }),
  /** The code was right, and it kept no ticket. */
  z.strictObject({ state: z.literal("refused"), why: z.enum(JOIN_REFUSALS) }),
]);
export type HardwareJoin = z.infer<typeof HardwareJoinSchema>;
export const HardwareTicketSchema = z.strictObject({
  ticket: JoinTicketSchema,
  expiresAt: z.iso.datetime(),
  /** A `tavi door serve` is running, for the unit to dial. */
  running: z.boolean(),
});
export type HardwareTicket = z.infer<typeof HardwareTicketSchema>;

export const HardwarePairingSchema = z.strictObject({
  device: ServedDeviceSchema,
  code: PairingCodeSchema,
  expiresAt: z.iso.datetime(),
  /** Where the board dials. */
  port: HubPortSchema,
  addresses: z.array(IpAddressSchema).readonly(),
  /** A `tavi door serve` is running, to answer there. */
  running: z.boolean(),
});
export type HardwarePairing = z.infer<typeof HardwarePairingSchema>;
