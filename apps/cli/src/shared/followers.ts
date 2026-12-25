/** How long a change waits for those that follow it to have acted on it. */
const SETTLE_MS = 3_000;

/** A process that opens addresses as the owner says (`tavi ui`, `tavi door serve`): what it last said of them. */
export interface Follower {
  /** It acted on the state of `revision`, and listens at `open` now. */
  readonly served: (revision: number, open: readonly string[]) => void;
  readonly gone: () => void;
}

export interface Followers {
  readonly revision: () => number;
  /** One that is told of changes from now on, until it is `gone`. */
  readonly attach: (onChanged: () => void) => Follower;
  /** The state is another: everyone is told. */
  readonly changed: () => void;
  /** Resolves once everyone who ever said what it opened has acted on the last change, or has had a while to. */
  readonly settled: () => Promise<void>;
  /** Everywhere one of them listens now. */
  readonly open: () => ReadonlySet<string>;
  /** Whether one of them has said where it listens. */
  readonly any: () => boolean;
  readonly close: () => void;
}

interface One {
  readonly onChanged: () => void;
  /** The revision of the state it last acted on, once it has. */
  revision: number | undefined;
  open: readonly string[];
}

/** The owner's side of telling processes beside it where to listen: it decides, they open and answer. */
export function createFollowers(): Followers {
  const all = new Set<One>();
  const settling = new Set<() => void>();
  let revision = 0;
  const look = (): void => {
    for (const waiting of [...settling]) waiting();
  };
  return {
    revision: () => revision,
    attach: (onChanged) => {
      const one: One = { onChanged, revision: undefined, open: [] };
      all.add(one);
      return {
        served: (at, open) => {
          one.revision = at;
          one.open = open;
          look();
        },
        gone: () => {
          all.delete(one);
          look();
        },
      };
    },
    changed: () => {
      revision += 1;
      for (const one of [...all]) one.onChanged();
    },
    settled: async () => {
      // One that never said where it listens opens nothing here (`tavi device ui`, or a page of another computer's).
      const waits = (): boolean => [...all].some((one) => one.revision !== undefined && one.revision !== revision);
      if (!waits()) return;
      await new Promise<void>((resolve) => {
        const done = (): void => {
          clearTimeout(timer);
          settling.delete(waiting);
          resolve();
        };
        const waiting = (): void => {
          if (!waits()) done();
        };
        const timer = setTimeout(done, SETTLE_MS);
        settling.add(waiting);
      });
    },
    open: () => new Set([...all].flatMap((one) => one.open)),
    any: () => [...all].some((one) => one.revision !== undefined),
    close: () => all.clear(),
  };
}
