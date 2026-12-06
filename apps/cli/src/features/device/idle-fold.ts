import { errorMessage } from "@tavi/contracts/util";
import { type DeviceTime, REAL_DEVICE_TIME } from "./device-time.js";

/**
 * A spoken device's Home, folded in the background once it has been idle `voice.sessionIdleMs`
 * (`prepareIdleFold`): the next thing said starts on a short context, and never waits for the fold.
 * It is prepared once for each quiet stretch, and only while no turn runs; a turn that starts while it is
 * prepared cancels it in the workflow, and keeps the history as it was.
 */
export interface HomeIdleFoldDependencies {
  /** The clock and timers (`DeviceTime`); the real ones unless a test passes its own. */
  readonly time?: DeviceTime;
  /** The idle time in force, in milliseconds; 0 is off. */
  readonly idleMs: () => Promise<number>;
  /** Home's task and thread, or undefined while the person has none. */
  readonly home: () => Promise<{ readonly taskId: string; readonly threadId: string } | undefined>;
  /** Whether Home has a turn running now. */
  readonly busy: (taskId: string) => boolean;
  /** When Home's thread was last written (its newest checkpoint): its last activity. */
  readonly lastWriteAt: (threadId: string) => Promise<string | undefined>;
  readonly prepare: (input: { readonly threadId: string; readonly signal: AbortSignal }) => Promise<boolean>;
  readonly now: () => number;
  readonly onDiagnostic?: (message: string, fields?: Record<string, unknown>) => void;
}

/** How often Home's idleness is looked at. */
const HOME_IDLE_CHECK_MS = 30_000;

/** One look at Home: prepares its fold when it has been idle long enough, once for each quiet stretch. */
export function homeIdleFold(deps: HomeIdleFoldDependencies, signal: AbortSignal): () => Promise<void> {
  /** The last write of the quiet stretch a fold was prepared for: the next is only after Home is written again. */
  let preparedFor: string | undefined;
  let running = false;
  return async () => {
    if (running || signal.aborted) return;
    running = true;
    try {
      const idleMs = await deps.idleMs();
      if (idleMs <= 0) return;
      const home = await deps.home();
      if (home === undefined || deps.busy(home.taskId)) return;
      const lastWrite = await deps.lastWriteAt(home.threadId);
      if (lastWrite === undefined || lastWrite === preparedFor) return;
      const at = Date.parse(lastWrite);
      if (Number.isNaN(at) || deps.now() - at < idleMs) return;
      preparedFor = lastWrite;
      await deps.prepare({ threadId: home.threadId, signal });
    } catch (error) {
      deps.onDiagnostic?.("Home's idle fold could not be prepared", { error: errorMessage(error) });
    } finally {
      running = false;
    }
  };
}

/** Looks at Home every `HOME_IDLE_CHECK_MS` until `signal` ends; the timer never keeps the process up. */
export function startHomeIdleFold(deps: HomeIdleFoldDependencies, signal: AbortSignal): void {
  const time = deps.time ?? REAL_DEVICE_TIME;
  const look = homeIdleFold(deps, signal);
  const timer = time.setInterval(() => void look(), HOME_IDLE_CHECK_MS);
  timer.unref?.();
  signal.addEventListener("abort", () => time.clearInterval(timer), { once: true });
}
