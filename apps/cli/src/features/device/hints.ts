import {
  type MemoryServicePort,
  RECOGNITION_HINT_KEY_PREFIX,
  RECOGNITION_HINTS_MAX,
  RECOGNITION_HINTS_MAX_BYTES,
  type RecognitionHint,
  RecognitionHintSchema,
  type RecognitionHints,
  StoredRecognitionHintSchema,
  type ResolvedPreference,
  utf8Bytes,
} from "@tavi/contracts";

/**
 * A spoken device's recognition hints (`RecognitionHints`): the person's own (`voice.hints`) first, then those
 * approved preference memories hold under `voice.hint.*`, newest first. Only the phrase, how it is misheard and its
 * language leave the owner; a pending, rejected, expired, forgotten or sensitive memory gives none, since
 * `resolvePreferences` resolves only approved records in force and leaves sensitive ones out. What does not fit the
 * bounds is cut, and counted.
 */

/** The hints compiled, how many were left out for the bounds, and how many were refused as not names. */
export interface CompiledHints {
  readonly phrases: readonly RecognitionHint[];
  readonly cut: number;
  readonly refused: number;
}

/**
 * A memory's hint: its value as a hint, or a plain string as its phrase; `refused` for a hint that reads as an
 * instruction, and undefined for anything else.
 */
function hintOf(preference: ResolvedPreference): RecognitionHint | "refused" | undefined {
  const value = typeof preference.value === "string" ? { phrase: preference.value } : preference.value;
  const parsed = RecognitionHintSchema.safeParse(value);
  if (parsed.success) return parsed.data;
  return StoredRecognitionHintSchema.safeParse(value).success ? "refused" : undefined;
}

/** The hints of `own` and of the `voice.hint.*` preferences in `resolved`, each phrase once, cut to the bounds. */
export function compileHints(own: readonly RecognitionHint[], resolved: readonly ResolvedPreference[]): CompiledHints {
  let refused = 0;
  const remembered = resolved
    .filter((preference) => preference.key.startsWith(RECOGNITION_HINT_KEY_PREFIX))
    .sort((left, right) => right.winner.recordedAt.localeCompare(left.winner.recordedAt))
    .flatMap((preference) => {
      const hint = hintOf(preference);
      if (hint === "refused") refused += 1;
      return hint === undefined || hint === "refused" ? [] : [hint];
    });
  const seen = new Set<string>();
  const phrases: RecognitionHint[] = [];
  let cut = 0;
  // The revision is a number of up to 16 digits: room is kept for it.
  let bytes = utf8Bytes(JSON.stringify({ revision: Number.MAX_SAFE_INTEGER, phrases: [] }));
  // The person's own are screened here too: a value stored before the screen existed is never sent.
  const screened = own.filter((hint) => RecognitionHintSchema.safeParse(hint).success);
  refused += own.length - screened.length;
  // A hint that lists another's phrase as a mishearing would rewrite that phrase wherever it is heard: a sidecar drops
  // it, so it is not sent.
  const candidates = [...screened, ...remembered];
  const allPhrases = new Set(candidates.map((hint) => hint.phrase.toLowerCase()));
  const kept = candidates.filter((hint) => !(hint.soundsLike ?? []).some((heard) => allPhrases.has(heard.toLowerCase())));
  refused += candidates.length - kept.length;
  for (const hint of kept) {
    const key = hint.phrase.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const size = utf8Bytes(JSON.stringify(hint)) + 1;
    if (phrases.length >= RECOGNITION_HINTS_MAX || bytes + size > RECOGNITION_HINTS_MAX_BYTES) {
      cut += 1;
      continue;
    }
    phrases.push(hint);
    bytes += size;
  }
  return { phrases, cut, refused };
}

/** Where the hints are read from: the workspace's own, its memories' preferences, and the clock a revision is taken from. */
export interface DeviceHintSources {
  readonly own: () => Promise<readonly RecognitionHint[]>;
  readonly memory: Pick<MemoryServicePort, "resolvePreferences">;
  readonly actor: () => Parameters<MemoryServicePort["resolvePreferences"]>[0]["actor"] | undefined;
  readonly nowMs: () => number;
}

/** The device's hints as last compiled, and a way to compile them again: `changed` when the list moved. */
export interface DeviceHints {
  readonly current: () => Promise<RecognitionHints & { readonly cut: number; readonly refused: number }>;
  readonly refresh: () => Promise<boolean>;
}

/**
 * The hints, compiled again on each ask. A change takes a revision of the clock's milliseconds (at least one more
 * than the last), so a list after a restart still outranks one a sidecar kept from before.
 */
export function createDeviceHints(sources: DeviceHintSources): DeviceHints {
  let last: { readonly key: string; readonly hints: RecognitionHints; readonly cut: number; readonly refused: number } | undefined;
  const compile = async (): Promise<boolean> => {
    const actor = sources.actor();
    const resolved = actor === undefined ? [] : (await sources.memory.resolvePreferences({ actor })).preferences;
    const own = await sources.own();
    // The device speaks for somebody else since this was read: theirs are read instead.
    if (sources.actor()?.principalId !== actor?.principalId) return await compile();
    const { phrases, cut, refused } = compileHints(own, resolved);
    const key = JSON.stringify(phrases);
    if (last !== undefined && last.key === key) {
      if (last.cut !== cut || last.refused !== refused) last = { ...last, cut, refused };
      return false;
    }
    const revision = Math.max((last?.hints.revision ?? 0) + 1, Math.floor(sources.nowMs()));
    last = { key, hints: { revision, phrases: [...phrases] }, cut, refused };
    return true;
  };
  return {
    current: async () => {
      await compile();
      const known = last as NonNullable<typeof last>;
      return { ...known.hints, cut: known.cut, refused: known.refused };
    },
    refresh: compile,
  };
}
