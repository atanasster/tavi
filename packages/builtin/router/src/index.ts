import { RouterProviderError, type ModelUsage, type RouterProvider, type RouterProviderRequest } from "@tavi/contracts";
import { JEV_PRICING, JevRouterSettingsSchema, maxCostUsd, type JevRouterSettings } from "./manifest.js";
import { DecisionFailure, decisionBody, parseDecision, parseUsage, readBoundedResponse } from "./typesafe.js";

export interface JevProviderOptions {
  readonly readSecret: (reference: string) => Promise<string | null>;
  readonly fetch?: typeof globalThis.fetch;
}

/** The settings a call runs with: parsed here at each use, so no endpoint but Jev's is ever called. */
function jevSettings(settings: Readonly<Record<string, unknown>>): JevRouterSettings {
  const parsed = JevRouterSettingsSchema.safeParse(settings);
  if (!parsed.success) throw new RouterProviderError("invalid");
  return parsed.data;
}

/** The TypeSafe wire body: one feature's task text, or the batched features' texts as a JSON object. */
function body(request: Omit<RouterProviderRequest, "signal" | "checkpoint">): string {
  const feature = request.features[0];
  if (feature === undefined) throw new RouterProviderError("invalid");
  const task = request.features.length === 1 ? (request.prompts[feature] ?? "") : JSON.stringify(request.prompts);
  return decisionBody(
    jevSettings(request.settings).model,
    feature,
    task,
    request.candidates.map(({ feature: _feature, ...candidate }) => candidate),
  );
}

/**
 * The Jev (TypeSafe direct) routing provider. It only speaks the wire protocol:
 * the host guard owns modes, disclosure consent, budgets, deadlines and receipts.
 */
export function createJevProvider(options: JevProviderOptions): RouterProvider {
  const fetch = options.fetch ?? globalThis.fetch;
  return {
    pricing: JEV_PRICING,
    supportsBatch: true,
    maxCostUsd,
    measure: (request) => Buffer.byteLength(body(request)),
    unavailable: (settings) => (typeof settings["credentialRef"] === "string" ? undefined : "credentials"),
    async classify(request) {
      const settings = jevSettings(request.settings);
      const payload = body(request);
      const credentialRef = settings.credentialRef;
      if (credentialRef === undefined) throw new RouterProviderError("credentials");
      const credential = await options.readSecret(credentialRef).catch(() => {
        throw new RouterProviderError("credentials");
      });
      if (credential === null || credential.length === 0) throw new RouterProviderError("credentials");
      await request.checkpoint();
      const response = await fetch(settings.endpoint, {
        method: "POST",
        redirect: "error",
        headers: { Authorization: `Bearer ${credential}`, "Content-Type": "application/json" },
        body: payload,
        signal: request.signal,
      }).catch(() => {
        throw new RouterProviderError("transport");
      });
      const raw = await readBoundedResponse(response, request.limits.maxResponseBytes, request.signal).catch((error: unknown) => {
        if (error instanceof DecisionFailure) throw error;
        throw new RouterProviderError(error instanceof SyntaxError ? "invalid" : "transport");
      });
      request.signal.throwIfAborted();
      let usage: ModelUsage = {};
      try {
        usage = parseUsage(raw);
        // Threshold 0: the host applies thresholds; the chosen option is reported, not filtered.
        const feature = request.features[0] ?? "tools";
        const answer = parseDecision(raw, feature, request.candidates, 0);
        return {
          probabilities: answer.probabilities,
          ...(feature === "model" && answer.selectedIds[0] !== undefined ? { choice: answer.selectedIds[0] } : {}),
          ...(answer.confidence === undefined ? {} : { confidence: answer.confidence }),
          usage,
        };
      } catch (error) {
        if (error instanceof DecisionFailure)
          throw new RouterProviderError(error.reason === "no-candidates" ? "invalid" : error.reason, usage);
        throw error;
      }
    },
  };
}
