import { useEffect, useRef, type RefObject } from "react";

import { TOUCH_SLOP_PX } from "../lib/layout.js";

/** Where on the page a menu was asked for. */
export interface MenuPoint {
  readonly x: number;
  readonly y: number;
}

/** How long a finger rests on something before its menu opens. */
export const MENU_HOLD_MS = 500;

/**
 * Asking for the menu of `area` where one points: a right click, the keyboard's
 * menu key, or a finger held still. Lifting that finger does not follow the
 * link it was held on. `ask` undefined: the browser's own menu, as ever.
 */
export function useMenuRequest(area: RefObject<HTMLElement | null> | undefined, ask: ((at: MenuPoint) => void) | undefined): void {
  const latest = useRef(ask);
  latest.current = ask;
  const on = area !== undefined && ask !== undefined;
  useEffect(() => {
    const element = area?.current;
    if (!on || element === null || element === undefined) return undefined;
    let waiting: ReturnType<typeof setTimeout> | undefined;
    let from: MenuPoint | undefined;
    let isHeld = false;
    const stop = (): void => clearTimeout(waiting);
    const asked = (event: MouseEvent): void => {
      event.preventDefault();
      stop();
      latest.current?.({ x: event.clientX, y: event.clientY });
    };
    const down = (event: PointerEvent): void => {
      stop();
      isHeld = false;
      if (event.pointerType !== "touch") return;
      const at = { x: event.clientX, y: event.clientY };
      from = at;
      waiting = setTimeout(() => {
        isHeld = true;
        latest.current?.(at);
      }, MENU_HOLD_MS);
    };
    const move = (event: PointerEvent): void => {
      if (from !== undefined && Math.hypot(event.clientX - from.x, event.clientY - from.y) > TOUCH_SLOP_PX) stop();
    };
    const lifted = (event: MouseEvent): void => {
      if (!isHeld) return;
      isHeld = false;
      event.preventDefault();
      event.stopPropagation();
    };
    element.addEventListener("contextmenu", asked);
    element.addEventListener("pointerdown", down);
    element.addEventListener("pointermove", move);
    element.addEventListener("pointerup", stop);
    element.addEventListener("pointercancel", stop);
    element.addEventListener("click", lifted, true);
    return () => {
      stop();
      element.removeEventListener("contextmenu", asked);
      element.removeEventListener("pointerdown", down);
      element.removeEventListener("pointermove", move);
      element.removeEventListener("pointerup", stop);
      element.removeEventListener("pointercancel", stop);
      element.removeEventListener("click", lifted, true);
    };
  }, [area, on]);
}
