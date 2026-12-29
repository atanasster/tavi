import type { ReactNode } from "react";

import { useT } from "../lib/i18n.js";

/**
 * What most people never need, folded away: the command that does the same, an id, a program's own words for what went
 * wrong. `of` names whose details they are, for somebody who hears the summary by itself.
 */
export function Details({ of, children }: { readonly of: string; readonly children: ReactNode }) {
  const t = useT();
  return (
    <details className="setting-details">
      <summary aria-label={t("ui.details.of", { what: of })}>{t("ui.details.title")}</summary>
      <div>{children}</div>
    </details>
  );
}
