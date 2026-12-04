/**
 * The device command eval: utterances held out from the command model's training templates
 * (`scripts/device-commands/`), each with the class it means (or `none`) and, for a command, the command itself.
 * Each is put through what the owner does with an utterance: a fast intent first, then the command model. The gate
 * is no wrong command on the test half (the odd entries; the even ones chose the abstain threshold): an utterance
 * read as a command it does not mean, or with the wrong slots. Coverage, the commands read right, is reported.
 *
 * Erasable TypeScript only; `tests/device-commands-eval.test.ts` runs it against the owner's own matchers.
 */

export interface HeldOutEntry {
  readonly text: string;
  /** The command class it means, or `none` for anything that must go to the model. */
  readonly cls: string;
  /** The command it means, when its slots read cleanly; absent: abstaining is the only right answer for it. */
  readonly expect?: unknown;
}

export interface CommandScore {
  readonly entries: number;
  readonly commands: number;
  readonly covered: number;
  readonly wrong: readonly { readonly text: string; readonly got: unknown }[];
}

/** The test half: the entries the threshold was not chosen on. */
export const testHalf = <Entry>(entries: readonly Entry[]): Entry[] => entries.filter((_, index) => index % 2 === 1);

const same = (left: unknown, right: unknown): boolean => JSON.stringify(left) === JSON.stringify(right);

/** Scores `entries` against `read`, which answers the command an utterance is, or undefined when it goes to the model. */
export async function scoreCommands(entries: readonly HeldOutEntry[], read: (text: string) => Promise<unknown>): Promise<CommandScore> {
  let covered = 0;
  const wrong: { text: string; got: unknown }[] = [];
  for (const entry of entries) {
    const got = await read(entry.text);
    if (got === undefined) continue;
    if (entry.expect !== undefined && same(got, entry.expect)) covered += 1;
    else wrong.push({ text: entry.text, got });
  }
  return { entries: entries.length, commands: entries.filter((entry) => entry.cls !== "none").length, covered, wrong };
}
