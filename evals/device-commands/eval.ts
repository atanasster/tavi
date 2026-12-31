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
  /** The command class it means, or `none` for anything that must go to the model. One of a home's (`home.…`) is read with its names, in the sets of its own (`HomeHeldOut`). */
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
  return {
    entries: entries.length,
    commands: entries.filter(({ cls }) => cls !== "none" && !cls.startsWith("home.")).length,
    covered,
    wrong,
  };
}

/** One thing that people say of a home's lights and plugs in many ways, and the call it is; null where it is none, and is the model's to read. */
export interface HomeHeldOut {
  readonly means: { readonly tool: string; readonly input: unknown } | null;
  readonly said: readonly string[];
}

/** Its keys in one order. */
const sorted = (value: unknown): unknown =>
  typeof value === "object" && value !== null ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1))) : value;

/** Scores the home's sentences against `read`, which answers the call one is, or undefined when it goes to the model. */
export async function scoreHome(
  groups: readonly HomeHeldOut[],
  read: (text: string) => Promise<{ readonly tool: string; readonly input: unknown } | undefined>,
): Promise<CommandScore & { readonly missed: readonly string[] }> {
  let covered = 0;
  const wrong: { text: string; got: unknown }[] = [];
  const missed: string[] = [];
  for (const { means, said } of groups)
    for (const text of said) {
      const got = await read(text);
      if (got === undefined) {
        if (means !== null) missed.push(text);
      } else if (got.tool === means?.tool && same(sorted(got.input), sorted(means.input))) covered += 1;
      else wrong.push({ text, got });
    }
  const commands = groups.filter(({ means }) => means !== null).flatMap(({ said }) => said).length;
  return { entries: groups.flatMap(({ said }) => said).length, commands, covered, wrong, missed };
}
