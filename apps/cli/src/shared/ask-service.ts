import { TaviError } from "@tavi/contracts";
import type { z } from "zod";

import type { FetchLike } from "../features/mcp/client.js";

const TIMEOUT_MS = 10_000;
const MAX_BYTES = 1024 * 1024;

export interface Service {
  /** What a person knows it by: each refusal names it. */
  readonly name: string;
  readonly fetch: FetchLike;
  /** What it means by a refusal of its own, by the HTTP status. */
  readonly refusals?: Readonly<Record<number, string>>;
}

/** One question to a public service that answers in JSON: its answer, or an error that says in a few words why there is none. */
export async function askService<T>(
  { name, fetch, refusals = {} }: Service,
  url: string,
  schema: z.ZodType<T>,
  signal: AbortSignal,
  headers: Readonly<Record<string, string>> = {},
): Promise<T> {
  let response: Response;
  let raw: string;
  try {
    response = await fetch(url, {
      headers: { ...headers, accept: "application/json" },
      signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]),
    });
    raw = await response.text();
  } catch (error) {
    if (signal.aborted) throw error;
    throw new TaviError("UNAVAILABLE", `${name} could not be reached (${error instanceof Error ? error.name : "network error"})`);
  }
  const refused = refusals[response.status];
  if (refused !== undefined) throw new TaviError("UNAVAILABLE", refused);
  if (response.status === 429) throw new TaviError("UNAVAILABLE", `${name} has been asked too often`);
  if (!response.ok) throw new TaviError("UNAVAILABLE", `${name} answered HTTP ${String(response.status)}`);
  if (raw.length > MAX_BYTES) throw new TaviError("UNAVAILABLE", `${name}'s answer was too large`);
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    throw new TaviError("UNAVAILABLE", `${name} answered without JSON`);
  }
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw new TaviError("UNAVAILABLE", `${name}'s answer was not one Tavi reads`);
  return parsed.data;
}
