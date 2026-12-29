import { z } from "zod";

import { PasswordInputSchema } from "./password-input.js";
import { PersonNameSchema } from "./people.js";

/**
 * How Tavi is reached: by one person on this computer, or by the household over the network.
 *
 * The `hub` command turns the second on and off, from the host's terminal or a page opened with its link. An admin signed
 * in on a page may see it, turn it off, and turn Tailscale on or off. Where that comes to (the addresses this computer
 * has now) is the owner's to work out and the web bridge's to open: `HubReach` is what one tells the other.
 */

/** Where the owner's database (`tavi_meta`) keeps whether Tavi is one person's or the household's. */
export const HUB_MODE_KEY = "hub.mode";

/** Whether accounts and network addresses are on (`hub`), or Tavi is one person's on this computer (`solo`). */
export const HUB_MODES = ["solo", "hub"] as const;
export type HubMode = (typeof HUB_MODES)[number];

/** The fewest characters a new password has. */
export const PASSWORD_MIN = 8;

/** The port the web UI is served at on the network, unless another is chosen. */
export const DEFAULT_HUB_PORT = 8790;

export const IpAddressSchema = z.union([z.ipv4(), z.ipv6()]);
/** The most addresses a person names. */
const LISTEN_MAX = 16;
export const HubPortSchema = z.number().int().min(1).max(65_535);
/** `auto`: every address this computer has on a home network, whatever they are from day to day. */
export const HubListenSchema = z.union([z.literal("auto"), z.array(IpAddressSchema).min(1).max(LISTEN_MAX).readonly()]);
export type HubListen = z.infer<typeof HubListenSchema>;

/** An https origin, as a browser says it: no path, and no port where it is 443. */
export const HttpsOriginSchema = z
  .string()
  .max(262)
  .regex(/^https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)*(?::(?!443$)[1-9]\d{0,4})?$/u);

/** Addresses and ranges of what may stand in front of the web UI; the owner checks each. */
const ProxyEntrySchema = z.string().regex(/^[0-9A-Fa-f:.]{2,45}(?:\/\d{1,3})?$/u);
/** The most proxies a person names. */
const PROXIES_MAX = 64;
export const HubProxiesSchema = z.array(ProxyEntrySchema).max(PROXIES_MAX).readonly();

/** The admin's own password, for one who signed in on their device a while ago. */
export const AskedAgainSchema = PasswordInputSchema.optional();

export const HubPayloadSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("status") }),
  /** Accounts and network addresses on. The main admin needs a password: theirs, or the one given here. */
  z.strictObject({
    action: z.literal("on"),
    /** The main admin's name, as they sign in with it. */
    name: PersonNameSchema.optional(),
    password: PasswordInputSchema.optional(),
    /** What the household calls its home, as the sign-in page says it. */
    home: PersonNameSchema.optional(),
    listen: HubListenSchema.optional(),
    port: HubPortSchema.optional(),
    /** The https address of a reverse proxy of the household's own in front of the web UI; empty for none. */
    publicUrl: z.union([HttpsOriginSchema, z.literal("")]).optional(),
    /** Where that proxy is: with none named, on this computer. */
    trustedProxies: HubProxiesSchema.optional(),
  }),
  /** `tailscale serve` in front of the web UI, on this computer's tailnet; `on: false` takes it down. */
  z.strictObject({ action: z.literal("tailscale"), on: z.boolean(), password: AskedAgainSchema }),
  /** Every network address closed and everybody signed out; the accounts stay. Never on, it says that one person uses Tavi. */
  z.strictObject({ action: z.literal("off"), password: AskedAgainSchema }),
]);
export type HubPayload = z.infer<typeof HubPayloadSchema>;

/** Where the web UI is to be served on the network. */
export const HubReachSchema = z.strictObject({
  port: HubPortSchema,
  /** Addresses of this computer. */
  addresses: z.array(IpAddressSchema),
  /** Names it is reached by at that port. */
  names: z.array(z.string().max(253)),
  /** The https origins something in front of it answers on, and passes on to that port. */
  urls: z.array(HttpsOriginSchema).optional(),
  /** Where that is: addresses and ranges, whose word is taken for who asks. */
  proxies: z
    .array(ProxyEntrySchema)
    // Those named, and this computer's two loopback addresses, where Tailscale is.
    .max(PROXIES_MAX + 2)
    .readonly()
    .optional(),
});
export type HubReach = z.infer<typeof HubReachSchema>;

/** What every `hub` action answers. */
export const HubStatusSchema = z.strictObject({
  mode: z.enum(HUB_MODES),
  /** Somebody said which: setup asks until then. */
  chosen: z.boolean(),
  port: HubPortSchema,
  listen: HubListenSchema,
  /** The pages' addresses on the network, any over https first and then the ones by number; none while the hub is off. */
  urls: z.array(z.string()).readonly(),
  /** Those of them a running `tavi ui` answers at now. */
  open: z.array(z.string()).readonly(),
  /** A `tavi ui` that opens them is running: with none open it could not. */
  followed: z.boolean(),
  /** The one of them that Tailscale serves, once that is on. */
  tailscale: HttpsOriginSchema.optional(),
  /** The one of them that a proxy of the household's own answers at, and the proxies named. */
  publicUrl: HttpsOriginSchema.optional(),
  trustedProxies: HubProxiesSchema.optional(),
  /** What the home is called, once it was named. */
  home: PersonNameSchema.optional(),
  admin: z.strictObject({ name: PersonNameSchema, hasPassword: z.boolean() }).readonly(),
  /**
   * While the hub is off, what each device answers as once it is on: a person by name, or everybody at home without one. With no
   * `name` of its own it is the speaker of the computer that Tavi runs on. An owner that runs says of that one; a command with none running does not know of it.
   */
  devices: z
    .array(z.strictObject({ name: z.string().optional(), of: z.string().optional() }))
    .readonly()
    .optional(),
});
export type HubStatus = Readonly<z.infer<typeof HubStatusSchema>>;
