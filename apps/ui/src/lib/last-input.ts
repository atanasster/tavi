/**
 * Whether the page was last touched by a finger, rather than reached by a mouse, a pen or the keyboard.
 *
 * Asked of each input and not of the device: a laptop may have both. A tap is followed by mouse events the browser makes
 * up, and by focus moving, neither of which says a finger was behind it.
 */
let finger = false;

if (typeof document !== "undefined") {
  const pointer = (event: PointerEvent): void => {
    finger = event.pointerType === "touch";
  };
  // Captured, so a control that keeps its press to itself is still heard. Over: a mouse moved again after a tap.
  document.addEventListener("pointerover", pointer, { capture: true, passive: true });
  document.addEventListener("pointerdown", pointer, { capture: true, passive: true });
  document.addEventListener("keydown", () => (finger = false), { capture: true, passive: true });
}

export const lastInputWasTouch = (): boolean => finger;
