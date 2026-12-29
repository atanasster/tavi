import type { ReactNode } from "react";

import { isPlainClick } from "./route.js";

/**
 * A link to a page of this app: a real address, followed in place by
 * `onFollow`. A modified click, or a page with nowhere to go (no `onFollow`),
 * opens the address as the browser would.
 */
export function AppLink({
  href,
  onFollow,
  className,
  current = false,
  children,
}: {
  readonly href: string;
  readonly onFollow: (() => void) | undefined;
  readonly className?: string | undefined;
  /** It is the page on screen, of a list of pages. */
  readonly current?: boolean;
  readonly children: ReactNode;
}) {
  return (
    <a
      className={className}
      href={href}
      aria-current={current ? "page" : undefined}
      onClick={(event) => {
        if (onFollow === undefined || !isPlainClick(event)) return;
        event.preventDefault();
        onFollow();
      }}
    >
      {children}
    </a>
  );
}
