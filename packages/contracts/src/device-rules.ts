import { MANIFEST_SUGGESTED_ACTS } from "./device-manifest.js";
import { DEVICE_KINDS } from "./link-manifest.js";
import { z } from "zod";

import { NamedDeviceIdSchema } from "./named-device.js";
import { LinkNameSchema } from "./link-manifest.js";
import type { AsyncRepository } from "./persistence-types.js";

/**
 * What a device served by name sets off by itself: something happens at it, and one thing is done, with no model asked
 * whether it should be. A person makes each rule, out of what that device was approved to report. A rule is no permit: it
 * does the one thing it says, and lets no chat do it.
 */

/** The most rules one device has. */
export const DEVICE_RULES_MAX = 16;
/** The longest sentence a rule says. */
export const DEVICE_RULE_WORDS_MAX = 500;

/** What a rule may wait for. The mute switch is none of them: it says that nothing is to happen. */
export const DEVICE_RULE_EVENTS = [
  "button.pressed",
  "presence.entered",
  "presence.left",
  "motion.tap",
  "motion.pickup",
  /** It lies on its side: not that it was set upright again. */
  "motion.tilt",
  "motion.fall",
  /** It stands at an edge: not that it left one. */
  "range.cliff",
] as const;
export type DeviceRuleEventKind = (typeof DEVICE_RULE_EVENTS)[number];

const DeviceRuleEventSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("button.pressed"), button: LinkNameSchema }),
  z.strictObject({ kind: z.enum(DEVICE_RULE_EVENTS).exclude(["button.pressed"]) }),
]);

const words = z
  .string()
  .trim()
  .min(1)
  .max(DEVICE_RULE_WORDS_MAX)
  .regex(/^[^\p{Cc}]+$/u);
const value = z.union([z.string().max(1_024), z.number(), z.boolean(), z.array(z.string().max(64)).max(16)]);

/** The parts of a rule that name others: by `device`, and a chat or a device by `end`. */
const ruleOf = <Device extends z.ZodType, End extends z.ZodType>(device: Device, end: End) => ({
  when: DeviceRuleEventSchema,
  does: z.discriminatedUnion("do", [
    /** Says it to the device's own chat, as if a person there had: the one act that a model answers. */
    z.strictObject({ do: z.literal("ask"), words }),
    /** Has a device say or show something, or do one of the things it declares. */
    z.strictObject({
      do: z.literal("call"),
      device,
      tool: z.string().min(1).max(64),
      input: z.record(z.string().min(1).max(64), value).optional(),
    }),
    /** Ends whatever a device is doing: what it says, what a chat had it do, and what it moves where it has a `stop` of its own. */
    z.strictObject({ do: z.literal("stop"), device }),
    /** Leaves the words in a chat that has a short name, or says them to another device's own chat. */
    z.strictObject({ do: z.literal("tell"), to: end, words }),
  ]),
  /**
   * The one thing that is looked at first, as it is remembered of a device: nothing is asked of it, and what is too old
   * to go by is no yes. A stop has none: it is always sent.
   */
  while: z
    .union([
      z.strictObject({ device, reading: z.string().min(1).max(64), above: z.number() }),
      z.strictObject({ device, reading: z.string().min(1).max(64), below: z.number() }),
      z.strictObject({ device, somebody: z.boolean() }),
    ])
    .optional(),
});

/** One end of a rule that tells: a chat by its id, or a device. */
const DeviceRuleEndSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("chat"), id: z.string().min(1).max(128) }),
  z.strictObject({ kind: z.literal("device"), id: NamedDeviceIdSchema }),
]);

const said = z.string().trim().min(1).max(80);
/** A rule as a person says it: every device by its handle or its id, a chat by its short name. */
export const DeviceRuleAskedSchema = z.strictObject(ruleOf(said, said));
export type DeviceRuleAsked = Readonly<z.infer<typeof DeviceRuleAskedSchema>>;

export const DeviceRuleSchema = z.strictObject({
  id: z.string().regex(/^[a-z0-9-]{1,64}$/),
  /** The device it is a rule of, at which the thing happens. */
  device: NamedDeviceIdSchema,
  ...ruleOf(NamedDeviceIdSchema, DeviceRuleEndSchema),
});
export type DeviceRule = Readonly<z.infer<typeof DeviceRuleSchema>>;
export type DeviceRuleAction = DeviceRule["does"];
export type DeviceRuleTest = NonNullable<DeviceRule["while"]>;

/** Every device that `rule` names beside its own, each once. */
export const devicesOfRule = ({ does, while: test }: Pick<DeviceRule, "does" | "while">): readonly string[] => [
  ...new Set([
    ...("device" in does ? [does.device] : []),
    ...(does.do === "tell" && does.to.kind === "device" ? [does.to.id] : []),
    ...(test === undefined ? [] : [test.device]),
  ]),
];

/** What became of a rule the last time that what it waits for happened. */
export const DEVICE_RULE_ENDS = [
  "done",
  /** Its test said no, or what it looks at is not known now. */
  "not-now",
  /** It ran too often, or the time before had not ended yet. */
  "too-often",
  /** What it is to act on is not there, does not do that any more, or did not take it. */
  "could-not",
] as const;
export type DeviceRuleEnd = (typeof DEVICE_RULE_ENDS)[number];

/** A rule as a person is shown it. */
export const ShownDeviceRuleSchema = z.strictObject({
  ...DeviceRuleSchema.shape,
  /** To everybody but whom the devices speak for, one that tells a chat of that person's says no more than that it does. */
  does: z.union([DeviceRuleSchema.shape.does, z.strictObject({ do: z.literal("tell-private") })]),
  /** What each device and chat that it names is called, by its id: not a chat that has no short name any more. */
  names: z.record(z.string(), z.string()),
  /** Whether it can act now, by what its device and the other were approved to do. */
  inForce: z.boolean(),
  /** The last time it was set off since the owner started. */
  last: z.strictObject({ at: z.string(), end: z.enum(DEVICE_RULE_ENDS) }).optional(),
});
export type ShownDeviceRule = Readonly<z.infer<typeof ShownDeviceRuleSchema>>;

/** What a rule of a device can be made of, as things are approved now: what a page lets a person choose from. */
export const DeviceRuleOffersSchema = z.strictObject({
  when: z.array(DeviceRuleEventSchema),
  /** Whether it has a chat of its own to ask. */
  asks: z.boolean(),
  /** Every device, itself too. */
  devices: z.array(
    z.strictObject({
      id: NamedDeviceIdSchema,
      name: z.string(),
      /** What it can be had do that takes nothing but words, or nothing at all. */
      does: z.array(z.string()),
      /** What it measures that a rule may look at, and whether it senses somebody there. */
      readings: z.array(z.string()),
      senses: z.boolean(),
      /** Whether it has a chat of its own to tell. */
      answers: z.boolean(),
    }),
  ),
  /** What its maker suggests, with the devices of that kind that there are: none is a rule until a person makes it. */
  suggested: z.array(
    z.strictObject({
      when: DeviceRuleEventSchema,
      do: z.enum(MANIFEST_SUGGESTED_ACTS),
      to: z.enum(DEVICE_KINDS).optional(),
      devices: z.array(NamedDeviceIdSchema),
    }),
  ),
  /** The chats that have a short name, for whom the devices speak for. */
  chats: z.array(z.strictObject({ id: z.string(), handle: z.string() })),
});
export type DeviceRuleOffers = Readonly<z.infer<typeof DeviceRuleOffersSchema>>;

interface DeviceRuleRepositoryPortDefinition {
  /** All of them, or those of one device, in the order they were made. One goes with any device or chat that it names. */
  list(device?: string): readonly DeviceRule[];
  /** Refuses one too many for its device, and one that names a device or a chat which is not there. */
  add(rule: DeviceRule, now: string): DeviceRule;
  /** Whether there was one. */
  remove(device: string, id: string): boolean;
}
export type DeviceRuleRepositoryPort = AsyncRepository<DeviceRuleRepositoryPortDefinition>;
