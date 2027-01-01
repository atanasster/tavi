import { useEffect, useRef, useState, type RefObject } from "react";

/**
 * Whether an element is on screen now, in a tab that is shown: what follows the home live goes by this, and asks
 * nothing while it is scrolled away or its tab is hidden. Where there is no `IntersectionObserver` it is in view for as
 * long as its tab is shown.
 */
export function useInView<T extends Element>(): readonly [boolean, RefObject<T | null>] {
  const [onScreen, setOnScreen] = useState(typeof IntersectionObserver === "undefined");
  const [tabShown, setTabShown] = useState(() => document.visibilityState !== "hidden");
  const frame = useRef<T>(null);
  useEffect(() => {
    const said = (): void => setTabShown(document.visibilityState !== "hidden");
    // It may have been hidden between the first drawing and now.
    said();
    document.addEventListener("visibilitychange", said);
    return () => document.removeEventListener("visibilitychange", said);
  }, []);
  useEffect(() => {
    if (typeof IntersectionObserver === "undefined" || frame.current === null) return undefined;
    // The newest of what it says stands: several may come at once after a fast scroll.
    const observer = new IntersectionObserver((entries) => setOnScreen(entries.at(-1)?.isIntersecting === true));
    observer.observe(frame.current);
    return () => observer.disconnect();
  }, []);
  return [onScreen && tabShown, frame];
}
