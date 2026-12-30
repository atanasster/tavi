import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { ToastWait } from "../ui/ToastBody.js";

/** How long a toast stays before it goes by itself. */
export const TOAST_MS = 10_000;
/** The longest it stands still in all, however long the person stays on it. */
const TOAST_PAUSE_MAX_MS = 30_000;

export interface Shown<T> {
  readonly key: number;
  readonly what: T;
}

/** One thing said at the foot of the page for a while, the newest in the place of the one before it. */
export function useToast<T>(): {
  readonly shown: Shown<T> | undefined;
  readonly say: (what: T) => void;
  readonly close: () => void;
  readonly wait: ToastWait;
} {
  const [shown, setShown] = useState<Shown<T>>();
  const [paused, setPaused] = useState(false);
  const count = useRef(0);
  /** Whose time it is, what is left of it, and of the time it may stand still. */
  const left = useRef({ key: 0, shown: 0, paused: 0 });
  const close = useCallback((): void => {
    setShown(undefined);
    setPaused(false);
  }, []);
  const say = useCallback((what: T): void => {
    count.current += 1;
    left.current = { key: count.current, shown: TOAST_MS, paused: TOAST_PAUSE_MAX_MS };
    setPaused(false);
    setShown({ key: count.current, what });
  }, []);
  useEffect(() => {
    if (shown === undefined) return undefined;
    const { key } = shown;
    const since = Date.now();
    const runs = paused ? ("paused" as const) : ("shown" as const);
    const timer = setTimeout(paused ? () => setPaused(false) : close, left.current[runs]);
    return () => {
      clearTimeout(timer);
      // The next one's time is its own.
      if (left.current.key !== key) return;
      left.current = { ...left.current, [runs]: Math.max(left.current[runs] - (Date.now() - since), 0) };
    };
  }, [shown, paused, close]);
  const pause = useCallback((): void => setPaused(left.current.paused > 0), []);
  // The same one all along: the toast calls it as it goes, not each time it stands still.
  const resume = useCallback((): void => setPaused(false), []);
  const wait = useMemo((): ToastWait => ({ paused, pause, resume }), [paused, pause, resume]);
  return { shown, say, close, wait };
}
