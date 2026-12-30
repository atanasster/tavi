import { useEffect, useRef, type RefObject } from "react";

/** How far above the foot of a list its next page is read, so that it is there when the reader is. */
const AHEAD = "600px";

/**
 * Reads the next page of a list as its foot comes near: again after each page (`held` rows), while the foot is still near.
 * The button that stands there does the same by hand, where there is no `IntersectionObserver` or a page was refused.
 */
export function useLoadAtFoot(load: (() => void) | undefined, held: number | undefined): RefObject<HTMLDivElement | null> {
  const foot = useRef<HTMLDivElement>(null);
  const latest = useRef(load);
  latest.current = load;
  const canLoad = load !== undefined;
  useEffect(() => {
    if (!canLoad || foot.current === null || typeof IntersectionObserver === "undefined") return undefined;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) latest.current?.();
      },
      { root: foot.current.closest(".chats-page"), rootMargin: `0px 0px ${AHEAD}` },
    );
    observer.observe(foot.current);
    return () => observer.disconnect();
  }, [canLoad, held]);
  return foot;
}
