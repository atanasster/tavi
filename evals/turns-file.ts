/**
 * A recorded-turns file (`turns.json`) as the offline evals read it: version 1 and its turns, each checked by the
 * eval that reads them. Shared by `evals/motion/eval.ts` and `evals/display/eval.ts`.
 *
 * Erasable TypeScript only, so `node` runs it with no build.
 */

export interface TurnsFileOf<Turn> {
  readonly version: 1;
  readonly turns: readonly Turn[];
}

/** `value` as a turns file, or an error naming the first turn `needs` says lacks something (what it needs). */
export function parseTurns<Turn extends { readonly id: string }>(
  value: unknown,
  needs: (turn: Turn) => string | undefined,
): TurnsFileOf<Turn> {
  const file = value as TurnsFileOf<Turn>;
  if (file?.version !== 1 || !Array.isArray(file.turns)) throw new Error("turns.json: expected { version: 1, turns: [...] }");
  for (const turn of file.turns) {
    const missing = needs(turn);
    if (missing !== undefined) throw new Error(`turns.json: turn ${JSON.stringify(turn.id)} needs ${missing}`);
  }
  return file;
}
