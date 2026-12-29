import { z } from "zod";

import { plainTextSchema } from "./ideas.js";
import { IdSchema, TimestampSchema } from "./ids.js";
import { LocaleSchema, OPERATOR_NAME_MAX, TimeZoneSchema } from "./workspace-settings.js";

/**
 * The people of a household hub: who Tavi knows, the devices each is signed in on, and the single-use links that let
 * one in. A person is a principal with a name and a role; an account is a person with a password. No schema here
 * carries a password, a token or a digest of one: those stay with the owner.
 */

/** The two roles. An admin changes settings and invites people; both have a private Home of their own. */
export const PERSON_ROLES = ["admin", "member"] as const;
export const PersonRoleSchema = z.enum(PERSON_ROLES);
export type PersonRole = z.infer<typeof PersonRoleSchema>;

/**
 * What a request must be to be answered, least first: `member` is anyone signed in, `admin` a person with that role,
 * and `terminal` never a page, whoever is signed in on it.
 */
export const ACCESS_LEVELS = ["member", "admin", "terminal"] as const;
export type AccessLevel = (typeof ACCESS_LEVELS)[number];

/**
 * Where a person stands: `active` can sign in; `no-sign-in` is known from a
 * messaging channel only; `removed` was taken out, and their data waits to be purged.
 */
export const PERSON_STATES = ["active", "no-sign-in", "removed"] as const;
export const PersonStateSchema = z.enum(PERSON_STATES);
export type PersonState = z.infer<typeof PersonStateSchema>;

/**
 * What two spellings of one name share: a household has one "Sam", however it is typed. Characters that show nothing
 * are dropped here only: a script or an emoji may need one, so the name itself keeps it.
 */
export const personNameKey = (name: string): string =>
  name
    .normalize("NFKC")
    .replaceAll(/\p{Default_Ignorable_Code_Point}/gu, "")
    .trim()
    .replaceAll(/\s+/gu, " ")
    .toLowerCase();

/** What a person is called, in any script: one line of plain text, as long as the workspace's own `operator.name` may be. */
export const PersonNameSchema = plainTextSchema(OPERATOR_NAME_MAX, false).refine(
  (name) => personNameKey(name) !== "",
  "a name needs a character that shows",
);

/** A person, as every reader is shown one. */
export const PersonSchema = z.strictObject({
  /** The principal their chats, memory and reminders are kept under. */
  principalId: IdSchema,
  name: PersonNameSchema,
  role: PersonRoleSchema,
  /** The main admin: the one who set Tavi up. Never removed, never made a member. */
  primary: z.boolean(),
  state: PersonStateSchema,
  /** Their own language and time zone; `null` for the household's. */
  language: LocaleSchema.nullable(),
  timezone: TimeZoneSchema.nullable(),
  createdAt: TimestampSchema,
  removedAt: TimestampSchema.nullable(),
});
export type Person = z.infer<typeof PersonSchema>;

/**
 * Whom a device in a shared room answers as: everybody at home, and nobody in particular. It has chats, reminders and a
 * memory as a person has, and is no person: it cannot sign in, be invited, be shared with or be taken out, and it is
 * never an admin. No person and no sender may be given this id.
 */
export const HOUSEHOLD_PRINCIPAL_ID = "household";
export const isHousehold = (principalId: string | undefined): boolean => principalId === HOUSEHOLD_PRINCIPAL_ID;

/** How long what somebody taken out left here is kept, for them to be given a copy, before it is erased. */
export const PERSON_KEEP_DAYS = 30;
/** When what somebody taken out at `removedAt` left here is erased. */
export const personErasedAt = (removedAt: string): string =>
  new Date(Date.parse(removedAt) + PERSON_KEEP_DAYS * 24 * 60 * 60 * 1000).toISOString();

/** Before a person's name where a change records who made it, so a name can never read as one of the owner's own labels. */
const PERSON_ACTOR_PREFIX = "person:";

/** What a change records when somebody signed in made it. */
export const personActor = (name: string): string => `${PERSON_ACTOR_PREFIX}${name}`;

/** Who made a change, as it is shown: a person's name, or the label as it is. */
export const actorWords = (actor: string): string =>
  actor.startsWith(PERSON_ACTOR_PREFIX) ? actor.slice(PERSON_ACTOR_PREFIX.length) : actor;

/** How a sign-in reached Tavi. Shown to the person; never a reason to trust them more. */
export const SIGN_IN_VIAS = ["loopback", "lan", "tailscale", "public"] as const;
export const SignInViaSchema = z.enum(SIGN_IN_VIAS);
export type SignInVia = z.infer<typeof SignInViaSchema>;

/** A device's label, made from its browser's own description of itself: "Safari on iPhone". */
export const SignInLabelSchema = plainTextSchema(80, false);

/** One device signed in as one person. */
export const SignInSchema = z.strictObject({
  id: IdSchema,
  principalId: IdSchema,
  label: SignInLabelSchema,
  via: SignInViaSchema,
  /** "Keep me signed in": it lasts from its last use, not from when it began. */
  keep: z.boolean(),
  createdAt: TimestampSchema,
  lastSeenAt: TimestampSchema,
  expiresAt: TimestampSchema,
  endedAt: TimestampSchema.nullable(),
});
export type SignIn = z.infer<typeof SignInSchema>;

/** What a single-use link does: makes an account, or sets a new password. */
export const INVITE_KINDS = ["invite", "reset"] as const;
export type InviteKind = (typeof INVITE_KINDS)[number];

const InviteShape = {
  id: IdSchema,
  createdBy: IdSchema,
  createdAt: TimestampSchema,
  expiresAt: TimestampSchema,
  usedAt: TimestampSchema.nullable(),
};
/** A link for someone Tavi knows: it changes neither their name nor their role. */
const forKnownPerson = { ...InviteShape, principalId: IdSchema, name: z.null(), role: z.null() };

/** A single-use link, without its token: that is shown once, when the link is made. */
export const InviteSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    ...InviteShape,
    kind: z.literal("invite"),
    /** Someone Tavi already knows from a channel; `null` for someone new. */
    principalId: IdSchema.nullable(),
    name: PersonNameSchema,
    role: PersonRoleSchema,
  }),
  z.strictObject({ ...forKnownPerson, kind: z.literal("reset") }),
]);
export type Invite = z.infer<typeof InviteSchema>;
/** A link that makes an account. */
export type InviteForPerson = Extract<Invite, { readonly kind: "invite" }>;

/** The letters of a pairing's short code: consonants only, so no code spells a word. */
export const SIGN_IN_CODE_ALPHABET = "BCDFGHJKLMNPQRSTVWXZ";
export const SIGN_IN_CODE_LENGTH = 8;
export const SignInCodeSchema = z.string().regex(new RegExp(`^[${SIGN_IN_CODE_ALPHABET}]{${String(SIGN_IN_CODE_LENGTH)}}$`));

const PairingShape = { id: IdSchema, expiresAt: TimestampSchema };
/** The new device, once it claimed the pairing: what the person is asked to recognise. */
const PairedDeviceSchema = z.strictObject({ label: SignInLabelSchema, via: SignInViaSchema });

/**
 * "Sign in on another device", as the device that made the pairing follows it: `waiting` for the new device, `claimed`
 * by one the person has not answered for yet, `allowed` or `refused` by them, or `over` (its time passed, or too many
 * wrong codes).
 */
export const PairingSchema = z.discriminatedUnion("state", [
  z.strictObject({ ...PairingShape, state: z.literal("waiting"), device: z.null() }),
  z.strictObject({ ...PairingShape, state: z.literal("claimed"), device: PairedDeviceSchema }),
  z.strictObject({ ...PairingShape, state: z.literal("allowed"), device: PairedDeviceSchema }),
  z.strictObject({ ...PairingShape, state: z.literal("refused"), device: PairedDeviceSchema }),
  /** Its time may run out before a device claims it, or after. */
  z.strictObject({ ...PairingShape, state: z.literal("over"), device: PairedDeviceSchema.nullable() }),
]);
export type Pairing = z.infer<typeof PairingSchema>;
