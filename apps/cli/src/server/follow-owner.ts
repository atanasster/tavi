import { serialLock } from "@tavi/node-kit";

/** What could not be done, or an owner that is not serving, is tried again this often. */
const RETRY_MS = 30_000;
/** An owner that went away is most often one that restarts: asked again this soon, then ever less often. */
const OWNER_RETRY_MS = 2_000;
/** How long what is open outlasts its owner. It can be turned off with none running, and nobody would say so here. */
const OWNER_AWAY_MS = 30_000;

export interface FollowOwnerOptions<State> {
  /** The state now; nothing when the owner cannot be asked. */
  readonly state: () => Promise<State | undefined>;
  /** Acts on it; false when some of it could not be done, to be tried again. */
  readonly act: (state: State) => Promise<boolean>;
  /** The owner has been away too long. */
  readonly away: () => Promise<void>;
  readonly retryMs?: number | undefined;
  readonly ownerAwayMs?: number | undefined;
}

export interface OwnerFollower {
  /** The owner said something changed, or was reached again. */
  readonly look: () => void;
  readonly close: () => void;
}

/** Keeps a process beside the owner as the owner's settings say it is to be, with nothing restarted. */
export function followOwner<State>({
  state,
  act,
  away,
  retryMs = RETRY_MS,
  ownerAwayMs = OWNER_AWAY_MS,
}: FollowOwnerOptions<State>): OwnerFollower {
  const alone = serialLock();
  let closed = false;
  let timer: NodeJS.Timeout | undefined;
  let queued = false;
  /** The looks no owner answered since one last did, and how long they waited between them. */
  let unanswered = 0;
  let awayMs = 0;

  const lookIn = (ms: number): void => {
    clearTimeout(timer);
    if (closed) return;
    timer = setTimeout(look, ms);
    timer.unref();
  };

  const follow = async (): Promise<void> => {
    queued = false;
    if (closed) return;
    const now = await state();
    if (now === undefined) {
      // What is open stays open while the owner restarts: whoever is on it is told so, and it comes back with the owner.
      if (awayMs >= ownerAwayMs) await away();
      const wait = Math.min(OWNER_RETRY_MS * 2 ** unanswered, retryMs);
      unanswered += 1;
      awayMs += wait;
      return lookIn(wait);
    }
    unanswered = 0;
    awayMs = 0;
    if (!(await act(now))) lookIn(retryMs);
  };

  /** Once more after the look under way, however often it is asked for. */
  function look(): void {
    if (queued || closed) return;
    queued = true;
    clearTimeout(timer);
    alone(follow).catch(() => lookIn(retryMs));
  }

  look();
  return {
    look,
    close: () => {
      closed = true;
      clearTimeout(timer);
    },
  };
}
