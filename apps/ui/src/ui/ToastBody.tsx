import { useLayoutEffect, useRef, type ReactNode } from "react";

/** How long a toast stays, which stands still while the person is on it. */
export interface ToastWait {
  readonly paused: boolean;
  readonly pause: () => void;
  readonly resume: () => void;
}

/**
 * The toast itself: it holds the wait while the person gives it focus or the pointer (not the focus it was given as
 * it opened), and records, as it closes, whether it had focus.
 */
export function ToastBody({
  wait,
  hadFocus,
  given,
  children,
}: {
  readonly wait: ToastWait;
  readonly hadFocus: { current: boolean };
  /** Set while the toast moves focus to Undo itself. */
  readonly given: { readonly current: boolean };
  readonly children: ReactNode;
}) {
  const body = useRef<HTMLDivElement>(null);
  const focused = useRef(false);
  const hovered = useRef(false);
  // Runs before the toast leaves the page, while focus is still in it; a wait it held goes on.
  useLayoutEffect(
    () => () => {
      hadFocus.current = body.current?.contains(document.activeElement) === true;
      wait.resume();
    },
    [hadFocus, wait.resume],
  );
  return (
    <div
      ref={body}
      className={wait.paused ? "undo-toast undo-toast-paused" : "undo-toast"}
      onFocus={(event) => {
        if (given.current || event.currentTarget.contains(event.relatedTarget)) return;
        focused.current = true;
        wait.pause();
      }}
      onBlur={(event) => {
        if (event.currentTarget.contains(event.relatedTarget) || !focused.current) return;
        focused.current = false;
        if (!hovered.current) wait.resume();
      }}
      onPointerEnter={() => {
        hovered.current = true;
        wait.pause();
      }}
      onPointerLeave={() => {
        hovered.current = false;
        if (!focused.current) wait.resume();
      }}
    >
      {children}
    </div>
  );
}
