import type { ToolCard, TranscriptEntry } from "@tavi/client/browser";

/** A call as the record and the stream both name it. */
export const stepIdentity = (card: Pick<ToolCard, "attemptId" | "callId">): string => JSON.stringify([card.attemptId, card.callId]);

/** A shown call joined with its recorded one, kept per shown card so a repaint hands the step block the same object. */
const joined = new WeakMap<ToolCard, { readonly from: ToolCard; readonly card: ToolCard }>();

/**
 * A turn's shown entries with what the record kept of each call (what it was
 * given, what it answered, the model that asked): a turn read back shows its
 * calls' lines only, and the record holds the rest. A later snapshot can
 * finish a call whose stream ended mid-dispatch; otherwise what is shown wins.
 * The same array comes back when the record adds nothing.
 */
export function withRecorded(
  entries: readonly TranscriptEntry[],
  steps: ReadonlyMap<string, ToolCard> | undefined,
): readonly TranscriptEntry[] {
  if (steps === undefined) return entries;
  let changed = false;
  const next = entries.map((entry) => {
    if (entry.kind !== "tool") return entry;
    const recorded = steps.get(stepIdentity(entry));
    if (recorded === undefined) return entry;
    const kept = joined.get(entry);
    if (kept !== undefined && kept.from === recorded) {
      changed = true;
      return kept.card;
    }
    const finished = recorded.status === "completed" || recorded.status === "failed";
    const pending = entry.status === "running" || entry.status === "interrupted";
    const card: ToolCard = { ...recorded, ...(finished && pending ? {} : entry), key: entry.key };
    joined.set(entry, { from: recorded, card });
    changed = true;
    return card;
  });
  return changed ? next : entries;
}

/** What a session's turns need from its record: the calls by identity, and for each turn the calls it alone can show. */
export interface SessionSteps {
  /** Every recorded call of the session's turns, by identity; nothing when no turn carries a record. */
  readonly steps: ReadonlyMap<string, ToolCard> | undefined;
  /** By turn id: the record's calls no turn on the page shows, under the turn whose record holds them. */
  readonly unshown: ReadonlyMap<string, readonly ToolCard[]>;
  /** The records read, by reference: the same records give the same `steps`. */
  readonly records: readonly (readonly ToolCard[])[];
}

/** A turn as its steps are read: its id, what it shows, and the record it carries. */
interface StepTurn {
  readonly id: string;
  readonly run: { readonly transcript: readonly TranscriptEntry[] };
  readonly recordedHistory?: { readonly tools?: readonly ToolCard[] | undefined } | undefined;
}

/**
 * A session's recorded calls set against everything its turns show. A record
 * is the whole task's, carried by one turn, while the page may hold several
 * turns of that task: a call an earlier turn shows is joined there
 * (`withRecorded`), and only a call no turn shows is left for the turn that
 * carries the record, in a block of its own. Given what it answered `before`,
 * the same records and the same unshown calls come back as the same objects,
 * so a streamed token redraws no step block.
 */
export function sessionSteps(turns: readonly StepTurn[], before?: SessionSteps): SessionSteps {
  const records = turns.flatMap((turn) => (turn.recordedHistory?.tools?.length ? [turn.recordedHistory.tools] : []));
  if (records.length === 0) return before !== undefined && before.records.length === 0 ? before : NO_STEPS;
  const sameRecords =
    before !== undefined && before.records.length === records.length && records.every((record, index) => record === before.records[index]);
  const steps =
    sameRecords && before.steps !== undefined ? before.steps : new Map(records.flat().map((card) => [stepIdentity(card), card]));
  const shown = new Set<string>();
  for (const turn of turns) for (const entry of turn.run.transcript) if (entry.kind === "tool") shown.add(stepIdentity(entry));
  // A call two turns' records hold is left to the later one, once.
  const holder = new Map<string, string>();
  for (const turn of turns) for (const card of turn.recordedHistory?.tools ?? []) holder.set(stepIdentity(card), turn.id);
  const unshown = new Map<string, readonly ToolCard[]>();
  for (const turn of turns) {
    const seen = new Set<string>();
    const rest = (turn.recordedHistory?.tools ?? []).filter((card) => {
      const id = stepIdentity(card);
      if (shown.has(id) || holder.get(id) !== turn.id || seen.has(id)) return false;
      seen.add(id);
      return true;
    });
    if (rest.length === 0) continue;
    const kept = before?.unshown.get(turn.id);
    unshown.set(
      turn.id,
      kept !== undefined && kept.length === rest.length && rest.every((card, index) => card === kept[index]) ? kept : rest,
    );
  }
  return { steps, unshown, records };
}

const NO_STEPS: SessionSteps = { steps: undefined, unshown: new Map(), records: [] };
