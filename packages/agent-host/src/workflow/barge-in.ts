import { isBargeIn } from "@tavi/contracts";

/**
 * A signal a barge-in does not abort, for what must run on through one: the
 * turn's graph, so a side-effecting tool's result is checkpointed, and that
 * tool's own call, so it finishes. Any other stop aborts it, and so does the
 * barge-in's hard stop (a later `abort`, Stop or shutdown). A signal already
 * aborted is answered as it is: a call not started yet sees the turn stopped.
 * `release` removes its listeners once the work it was given to is done.
 */
export function throughBargeIn(signal: AbortSignal | undefined): {
  readonly signal: AbortSignal | undefined;
  readonly release: () => void;
} {
  if (signal === undefined || signal.aborted) return { signal, release: () => {} };
  const through = new AbortController();
  let hard: AbortSignal | undefined;
  const onHard = (): void => through.abort(hard?.reason);
  const onAbort = (): void => {
    if (!isBargeIn(signal.reason)) {
      through.abort(signal.reason);
      return;
    }
    hard = signal.reason.hardStop;
    if (hard.aborted) through.abort(hard.reason);
    else hard.addEventListener("abort", onHard, { once: true });
  };
  signal.addEventListener("abort", onAbort, { once: true });
  return {
    signal: through.signal,
    release: () => {
      signal.removeEventListener("abort", onAbort);
      hard?.removeEventListener("abort", onHard);
    },
  };
}
