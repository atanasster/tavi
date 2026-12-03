import {
  JEV_PROVIDER_ID,
  SECRET_KEY_REF_PATTERN,
  type BuiltinRouterProvider,
  type ModelPriceSheet,
  type RouterProviderLimits,
  type RouterReadinessDependencies,
} from "@tavi/contracts";
import { z } from "zod";

export const JEV_MODEL = "jev-1.13.0";
/** The price sheet identity Jev is charged under. */
export const JEV_PRICING = { connectionId: "jev", model: JEV_MODEL } as const;

/** Jev's settings, kept under `providerSettings["tavi.router"]`: its one endpoint and model, and the credential's reference. */
export const JevRouterSettingsSchema = z.strictObject({
  endpoint: z.literal("https://api.typesafe.ai/v1/systemone").default("https://api.typesafe.ai/v1/systemone"),
  model: z.literal(JEV_MODEL).default(JEV_MODEL),
  credentialRef: z.string().max(128).regex(SECRET_KEY_REF_PATTERN).optional(),
});
export type JevRouterSettings = z.infer<typeof JevRouterSettingsSchema>;

/** Whether a sheet can price Jev: its conservative reservation needs free output. */
export function jevPriceUsable(price: ModelPriceSheet): boolean {
  return price.output === 0 && (price.reasoning === undefined || price.reasoning === 0);
}

/** The protocol reserves conservatively only when output is free: unknown or priced output abstains. */
export function maxCostUsd(price: ModelPriceSheet, limits: Pick<RouterProviderLimits, "requestTokenCap">): number | undefined {
  return !jevPriceUsable(price)
    ? undefined
    : (limits.requestTokenCap * Math.max(price.input, price.cacheRead, price.cacheWrite)) / 1_000_000;
}

/**
 * The Jev provider's readiness for `tavi router status`, offline or in an
 * owner. It makes no provider request: `present` means the credential
 * resolved locally, and its live validity stays untested.
 */
export async function jevReadiness(
  settings: Readonly<Record<string, unknown>>,
  deps: RouterReadinessDependencies,
): Promise<{ readonly credentialPresence: string; readonly liveCredentialValidity: "not-tested"; readonly priceReady: boolean }> {
  const jev = JevRouterSettingsSchema.parse(settings);
  let credentialPresence = "not-configured";
  if (jev.credentialRef !== undefined) {
    try {
      credentialPresence = (await deps.readSecret(jev.credentialRef)) === null ? "missing" : "present";
    } catch {
      credentialPresence = "unavailable";
    }
  }
  const price = await deps.price(JEV_PRICING.connectionId, JEV_PRICING.model, deps.now);
  return {
    credentialPresence,
    liveCredentialValidity: "not-tested",
    priceReady: price !== undefined && price.revision === deps.priceRevision && maxCostUsd(price, deps) !== undefined,
  };
}

/** What the owner knows of Jev without running it: `tavi router` and `doctor` read it offline as in an owner. */
export const JEV_ROUTER: BuiltinRouterProvider = {
  id: JEV_PROVIDER_ID,
  settings: JevRouterSettingsSchema,
  pricing: JEV_PRICING,
  priceUsable: jevPriceUsable,
  readiness: jevReadiness,
};
