import { join } from "node:path";
import {
  PROVIDER_CHAIN_MAX,
  ProviderSelectionSchema,
  TaviError,
  WebProviderConfigurationSchema,
  type ProviderSelection,
  type SearchOrder,
  type WebProviderConfiguration,
} from "@tavi/contracts";
import { definedOnly } from "@tavi/contracts/util";
import { NoFollowReadError, readNoFollowSync, writeFileAtomic } from "@tavi/node-kit";

/** The most `web-providers.json` may hold. */
const MAX_BYTES = 65_536;

/** Local operator configuration, as the file has it now. */
export function readWebProviderConfiguration(directory: string): WebProviderConfiguration {
  let bytes: Buffer | undefined;
  try {
    bytes = readNoFollowSync(join(directory, "web-providers.json"), { maxBytes: MAX_BYTES });
  } catch (error) {
    if (error instanceof NoFollowReadError)
      throw new TaviError("INVALID_INPUT", "web-providers.json must be a regular file of at most 64 KiB", { cause: error });
    throw error;
  }
  if (bytes === undefined) return { schemaVersion: 1, workspaces: {} };
  // One line naming the file and its first problem, never the validator's whole report.
  const path = join(directory, "web-providers.json");
  const remedy = "fix it or remove it (it holds only the search provider choices)";
  let parsed: unknown;
  try {
    parsed = JSON.parse(bytes.toString("utf8"));
  } catch {
    throw new TaviError("INVALID_INPUT", `${path} is not valid JSON; ${remedy}`);
  }
  const checked = WebProviderConfigurationSchema.safeParse(parsed);
  if (checked.success) return checked.data;
  const issue = checked.error.issues[0];
  const where = issue === undefined || issue.path.length === 0 ? "" : ` at ${issue.path.join(".")}`;
  throw new TaviError("INVALID_INPUT", `${path} is not a valid search provider file${where}: ${issue?.message ?? "invalid"}; ${remedy}`);
}

/**
 * Which providers each workspace asks. The file is read once, so that what somebody edits in it by hand holds from the
 * next start; what is saved through here is written to it, beside whatever else it holds by then, and holds from the
 * next search.
 */
export interface WebProviderChoices {
  /** Throws for a file that cannot be used, so that nothing else is written before that is known. */
  readonly check: () => void;
  readonly workspaces: () => readonly string[];
  readonly search: (workspaceId: string) => ProviderSelection | undefined;
  readonly fetch: (workspaceId: string) => ProviderSelection | undefined;
  /** Saves the search providers `workspaceId` asks, the first first; undefined to forget what was chosen. */
  readonly order: (workspaceId: string, providers: readonly string[] | undefined) => void;
  /** A provider that was just added or turned on is asked last, where an order is saved. */
  readonly offered: (providerId: string) => void;
  /**
   * One that is gone or turned off is left out of each saved order. An order of it alone stays: with none left, a search
   * is refused, and not sent to a provider that nobody put in it.
   */
  readonly withdrawn: (providerId: string) => void;
}

export function webProviderChoices(directory: string): WebProviderChoices {
  // Read when it is first asked for: a damaged file stops a search and an owner's start, not what needs neither.
  let read: { readonly file: WebProviderConfiguration; readonly search: Map<string, ProviderSelection> } | undefined;
  const choices = () => {
    if (read === undefined) {
      const file = readWebProviderConfiguration(directory);
      const chosen = Object.entries(file.workspaces).flatMap(([id, { search }]) => (search === undefined ? [] : [[id, search] as const]));
      read = { file, search: new Map(chosen) };
    }
    return read;
  };
  const save = (workspaceId: string, providers: readonly string[] | undefined): void => {
    const { search } = choices();
    // As the file is by now: what else somebody wrote in it stays.
    const { workspaces, ...rest } = readWebProviderConfiguration(directory);
    const { search: before, ...others } = workspaces[workspaceId] ?? {};
    const chosen = providers === undefined ? undefined : ProviderSelectionSchema.parse({ ...before, providers });
    const next: WebProviderConfiguration = {
      ...rest,
      workspaces: { ...workspaces, [workspaceId]: { ...others, ...definedOnly({ search: chosen }) } },
    };
    writeFileAtomic(join(directory, "web-providers.json"), `${JSON.stringify(next, null, 2)}\n`);
    if (chosen === undefined) search.delete(workspaceId);
    else search.set(workspaceId, chosen);
  };
  return {
    check: () => void readWebProviderConfiguration(directory),
    workspaces: () => Object.keys(choices().file.workspaces),
    search: (workspaceId) => choices().search.get(workspaceId),
    fetch: (workspaceId) => choices().file.workspaces[workspaceId]?.fetch,
    order: save,
    offered: (providerId) => {
      for (const [workspaceId, { providers }] of [...choices().search])
        if (!providers.includes(providerId) && providers.length < PROVIDER_CHAIN_MAX) save(workspaceId, [...providers, providerId]);
    },
    withdrawn: (providerId) => {
      for (const [workspaceId, { providers }] of [...choices().search]) {
        const left = providers.filter((id) => id !== providerId);
        if (left.length > 0 && left.length < providers.length) save(workspaceId, left);
      }
    },
  };
}

/** Which providers a search in `workspaceId` asks, of those `enabled`: the chosen ones, or the only one there is. */
export function searchOrder(choices: WebProviderChoices, workspaceId: string, enabled: readonly string[]): SearchOrder {
  const chosen = choices.search(workspaceId)?.providers;
  if (chosen === undefined) return { asked: enabled.length === 1 ? enabled : [], chosen: false };
  const missing = chosen.filter((id) => !enabled.includes(id));
  return { asked: chosen.filter((id) => enabled.includes(id)), chosen: true, ...(missing.length === 0 ? {} : { missing }) };
}

/** Saves an order that names only providers which are `enabled`: a search stops at one that is not. */
export function saveSearchOrder(
  choices: WebProviderChoices,
  workspaceId: string,
  providers: readonly string[] | undefined,
  enabled: readonly string[],
): SearchOrder {
  const unknown = providers?.find((id) => !enabled.includes(id));
  if (unknown !== undefined)
    throw new TaviError("INVALID_INPUT", `${JSON.stringify(unknown)} is no search provider that is turned on (\`tavi search list\`)`);
  choices.order(workspaceId, providers);
  return searchOrder(choices, workspaceId, enabled);
}
