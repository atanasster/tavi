import { z } from "zod";

import { HUB_MODES, HubReachSchema, PasswordInputSchema } from "./hub-ipc.js";
import { IdSchema, TimestampSchema } from "./ids.js";
import {
  type InviteForPerson,
  PersonNameSchema,
  PersonRoleSchema,
  type Person,
  type SignIn,
  SignInLabelSchema,
  SignInViaSchema,
} from "./people.js";
import { LocaleSchema, TimeZoneSchema } from "./workspace-settings.js";

/**
 * The two commands of a household hub's accounts.
 *
 * `people` is the pages' own: a person's account and devices, and for an admin everybody's (`set-password` is the
 * terminal's alone). `sign-in` is the web bridge's alone: it turns a name and a password into a sign-in, a cookie into
 * the person it belongs to, and is told when a sign-in ends. A page may never send it, and the owner takes it from no
 * other connection.
 */

/** A sign-in's token, as its cookie holds it: 32 random bytes in base64url. */
export const SignInTokenSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/u);

/** The admin's own password, asked for again (`IPC_PASSWORD_NEEDED`) when they signed in on this device a while ago. */
const again = { password: PasswordInputSchema.optional() };

export const PeoplePayloadSchema = z.discriminatedUnion("action", [
  /** The caller: who this page is signed in as. */
  z.strictObject({ action: z.literal("me") }),
  /** The caller's own devices. */
  z.strictObject({ action: z.literal("sign-ins") }),
  /** Sign one of the caller's own devices out; an admin, anybody's. */
  z.strictObject({ action: z.literal("end-sign-in"), signInId: IdSchema }),
  /** The caller's password: the one it replaces is asked for, and every other device is signed out. */
  z.strictObject({ action: z.literal("password"), current: PasswordInputSchema, next: PasswordInputSchema }),
  /** The caller's own name, language and time zone: only what is given changes, and `null` is the household's. */
  z.strictObject({
    action: z.literal("profile"),
    name: PersonNameSchema.optional(),
    language: LocaleSchema.nullable().optional(),
    timezone: TimeZoneSchema.nullable().optional(),
  }),
  /** Another person's password, from the host's terminal only: the way back in when it was forgotten. */
  z.strictObject({ action: z.literal("set-password"), name: PersonNameSchema, next: PasswordInputSchema }),
  /** Everyone, each one's devices, and the invites still good. */
  z.strictObject({ action: z.literal("list") }),
  /** A link that makes an account, once. */
  z.strictObject({ action: z.literal("invite"), name: PersonNameSchema, role: PersonRoleSchema, ...again }),
  z.strictObject({ action: z.literal("cancel-invite"), inviteId: IdSchema }),
  /** Another role: the person is signed out everywhere, and signs in to it. */
  z.strictObject({ action: z.literal("role"), personId: IdSchema, role: PersonRoleSchema, ...again }),
  /** A link its person chooses a new password with, once: nobody else learns it. */
  z.strictObject({ action: z.literal("reset-link"), personId: IdSchema, ...again }),
  /** Out of the home: no sign-in, no link and no channel of theirs works any more. */
  z.strictObject({ action: z.literal("remove"), personId: IdSchema, ...again }),
]);
export type PeoplePayload = z.infer<typeof PeoplePayloadSchema>;
export type PeopleAction = PeoplePayload["action"];

/** `people me` and `profile`: the person, and which of their devices this is (absent on a page opened from a terminal link). */
export interface PeopleMeResult {
  readonly person: Person;
  readonly signInId?: string;
}

/** `people sign-ins`: the devices signed in now, the newest used first. */
export interface PeopleSignInsResult {
  readonly signIns: readonly SignIn[];
  /** The device that asked, among them. */
  readonly current?: string;
}

/** `people list`. */
export interface PeopleListResult {
  /** The main admin first. */
  readonly people: readonly { readonly person: Person; readonly signIns: readonly SignIn[] }[];
  readonly invites: readonly InviteForPerson[];
  /** The device that asked, among those of `people`. */
  readonly current?: string;
}

/** `people invite` and `reset-link`: the token is said this once. */
export interface PeopleLinkResult {
  readonly id: string;
  readonly kind: LinkKind;
  readonly name: string;
  readonly expiresAt: string;
  readonly token: string;
  /** The web UI's addresses on the network, the ones that answer now first: the link is one of them and its `linkPath`. */
  readonly urls: readonly string[];
}

/** The links that are opened from an address: one makes an account, the other sets its person's new password. */
export const LINK_KINDS = ["invite", "reset"] as const;
export type LinkKind = (typeof LINK_KINDS)[number];
const LINK_FRAGMENT: Readonly<Record<LinkKind, string>> = { invite: "join", reset: "reset" };

/** What follows the web UI's address in a link. The token is after a `#`, which a browser sends to no server. */
export const linkPath = ({ kind, token }: Pick<PeopleLinkResult, "kind" | "token">): string => `/#${LINK_FRAGMENT[kind]}=${token}`;

/** A link's token, as its address holds it after the `#`: 32 random bytes in base64url. */
export const LinkTokenSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/u);

/**
 * The link an address's fragment (`#join=…`) is, read back from `linkPath`; nothing for any other. One that was cut
 * short on its way, or has something stuck to it, is still of its kind, with no token.
 */
export function linkIn(hash: string): { readonly kind: LinkKind; readonly token: string | undefined } | undefined {
  const kind = LINK_KINDS.find((one) => hash.startsWith(`#${LINK_FRAGMENT[one]}=`));
  if (kind === undefined) return undefined;
  const token = LinkTokenSchema.safeParse(hash.slice(LINK_FRAGMENT[kind].length + 2));
  return { kind, token: token.data };
}

/** The new device, as the bridge describes it to the owner. */
export const SignInDeviceSchema = z.strictObject({ label: SignInLabelSchema, via: SignInViaSchema });
export type SignInDevice = z.infer<typeof SignInDeviceSchema>;

export const SignInPayloadSchema = z.discriminatedUnion("action", [
  /** A subscription of `sign-in-ended` and `hub-changed` frames, until `unsubscribe` or the connection ends. */
  z.strictObject({ action: z.literal("watch") }),
  /** What a page with no sign-in may know: whether there is anything to sign in to. */
  z.strictObject({ action: z.literal("state") }),
  /** A name and a password for a sign-in. */
  z.strictObject({
    action: z.literal("enter"),
    name: PersonNameSchema,
    password: PasswordInputSchema,
    keep: z.boolean(),
    device: SignInDeviceSchema,
  }),
  /** What whoever holds a link is told before they answer it. It does not use the link up. */
  z.strictObject({ action: z.literal("look"), token: LinkTokenSchema }),
  /** An invite's link, a name and a new password for an account and its first sign-in. The link works once. */
  z.strictObject({
    action: z.literal("join"),
    token: LinkTokenSchema,
    name: PersonNameSchema,
    password: PasswordInputSchema,
    keep: z.boolean(),
    device: SignInDeviceSchema,
  }),
  /** A reset link and a new password: every device of its person is signed out, and this one signed in. */
  z.strictObject({
    action: z.literal("reset"),
    token: LinkTokenSchema,
    password: PasswordInputSchema,
    keep: z.boolean(),
    device: SignInDeviceSchema,
  }),
  /** The sign-in a cookie's token belongs to; it counts as a use of it. */
  z.strictObject({ action: z.literal("resolve"), token: SignInTokenSchema }),
  /** Sign out. */
  z.strictObject({ action: z.literal("end"), signInId: IdSchema }),
  /** Where the bridge answers on the network now, once it did what the state of this `revision` asked for. */
  z.strictObject({
    action: z.literal("serving"),
    revision: z.number().int().nonnegative(),
    origins: z.array(z.string().max(300)).max(64),
  }),
]);
export type SignInPayload = z.infer<typeof SignInPayloadSchema>;
export type SignInAction = SignInPayload["action"];

export const SignInWatchResultSchema = z.strictObject({ subscriptionId: IdSchema });
/** `reach`: where the web UI is to be served on the network, and `home`, what the household calls it, with the hub on. `revision` moves with every change. */
export const SignInStateResultSchema = z.strictObject({
  mode: z.enum(HUB_MODES),
  revision: z.number().int().nonnegative(),
  reach: HubReachSchema.optional(),
  home: PersonNameSchema.optional(),
});
export type SignInStateResult = z.infer<typeof SignInStateResultSchema>;

/** A sign-in as the bridge holds it: whose it is, and until when. */
export const ResolvedSignInSchema = z.strictObject({
  signInId: IdSchema,
  personId: IdSchema,
  name: PersonNameSchema,
  keep: z.boolean(),
  /** Milliseconds since the epoch; a cookie lives as long. */
  expiresAt: z.number().int().nonnegative(),
});
export type ResolvedSignIn = z.infer<typeof ResolvedSignInSchema>;

/** `sign-in resolve`: absent when the token is no live sign-in's, whatever the reason. */
export const SignInResolveResultSchema = z.strictObject({ signIn: ResolvedSignInSchema.optional() });
/** `sign-in look`: what the link does, for whom, who made it (absent when they are no longer here), and until when it is good. */
export const LinkLookSchema = z.strictObject({
  kind: z.enum(LINK_KINDS),
  name: PersonNameSchema,
  invitedBy: PersonNameSchema.optional(),
  expiresAt: TimestampSchema,
});
export type LinkLook = z.infer<typeof LinkLookSchema>;
/** `sign-in enter`, `join` and `reset`: the token is said this once, for the cookie. */
export const SignInEnterResultSchema = z.strictObject({ token: SignInTokenSchema, signIn: ResolvedSignInSchema });
export type SignInEnterResult = z.infer<typeof SignInEnterResultSchema>;
