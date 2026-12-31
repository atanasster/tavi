/** What became of the things when a home was given up, each by what it calls itself. */
export interface MatterLeft {
  readonly left: readonly string[];
  /** These go on believing that they are this home's, until somebody resets each. */
  readonly notReached: readonly string[];
  /** The server could not be asked, so nobody knows which there were. */
  readonly why?: string;
}

/** What a reset says of it. */
export function matterLeftLines({ left, notReached, why }: MatterLeft): string {
  if (why !== undefined)
    return `the home's lights and plugs could not be told that they are nobody's now (${why}): reset each of them before another home can have it\n`;
  return [
    ...(left.length === 0 ? [] : [`lights and plugs let go of: ${left.join(", ")}\n`]),
    ...(notReached.length === 0
      ? []
      : [
          `these did not answer, and still believe that they are yours: ${notReached.join(", ")}. Reset each before another home can have it\n`,
        ]),
  ].join("");
}
