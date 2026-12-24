import { z } from "zod";

import { HUB_MODES, HubReachSchema, PasswordInputSchema } from "./hub-ipc.js";
import { IdSchema, TimestampSchema } from "./ids.js";
import { PersonNameSchema, type Person, type SignIn, SignInLabelSchema, SignInViaSchema } from "./people.js";

/**
 * The two commands of a household hub's accounts.
 *
 * `people` is the pages' own: a person's account and devices (`set-password`, for somebody else, is the terminal's alone). `sign-in` is the web bridge's alone: it turns a name and
 * a password into a sign-in, a cookie into the person it belongs to, and is told when a sign-in ends. A page may never
 * send it, and the owner takes it from no other connection.
 */

/** A sign-in's token, as its cookie holds it: 32 random bytes in base64url. */
export const SignInTokenSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/u);

export const PeoplePayloadSchema = z.discriminatedUnion("action", [
  /** The caller: who this page is signed in as. */
  z.strictObject({ action: z.literal("me") }),
  /** The caller's own devices. */
  z.strictObject({ action: z.literal("sign-ins") }),
  /** Sign one of the caller's own devices out. */
  z.strictObject({ action: z.literal("end-sign-in"), signInId: IdSchema }),
  /** The caller's password: the one it replaces is asked for, and every other device is signed out. */
  z.strictObject({ action: z.literal("password"), current: PasswordInputSchema, next: PasswordInputSchema }),
  /** Another person's password, from the host's terminal only: the way back in when it was forgotten. */
  z.strictObject({ action: z.literal("set-password"), name: PersonNameSchema, next: PasswordInputSchema }),
]);
export type PeoplePayload = z.infer<typeof PeoplePayloadSchema>;
export type PeopleAction = PeoplePayload["action"];

/** `people me`: the person, and which of their devices this is (absent on a page opened from a terminal link). */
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

/** A link's token, as its address holds it after the `#`: 32 random bytes in base64url. */
export const LinkTokenSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/u);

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
  /** What whoever holds an invite's link is told before they answer it. It does not use the link up. */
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
/** `sign-in look`: whom the invite is for, who made it (absent when they are no longer here), and until when it is good. */
export const LinkLookSchema = z.strictObject({
  name: PersonNameSchema,
  invitedBy: PersonNameSchema.optional(),
  expiresAt: TimestampSchema,
});
export type LinkLook = z.infer<typeof LinkLookSchema>;
/** `sign-in enter` and `join`: the token is said this once, for the cookie. */
export const SignInEnterResultSchema = z.strictObject({ token: SignInTokenSchema, signIn: ResolvedSignInSchema });
export type SignInEnterResult = z.infer<typeof SignInEnterResultSchema>;
