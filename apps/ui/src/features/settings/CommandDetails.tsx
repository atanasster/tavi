import type { ReactNode } from "react";

import { useT } from "../../lib/i18n.js";
import { Command } from "../../ui/Command.js";
import { Details } from "../../ui/Details.js";
import { withParts } from "../../ui/with-parts.js";

/** Folded away under a row: what else there is to know (`children`), and the command that does the same as the row. */
export function CommandDetails({
  of,
  command,
  children,
}: {
  /** The row's name. */
  readonly of: string;
  readonly command: string;
  readonly children?: ReactNode;
}) {
  const t = useT();
  return (
    <Details of={of}>
      {children === undefined ? null : <p>{children}</p>}
      {withParts(t("settings.action.command"), { command: <Command>{command}</Command> })}
    </Details>
  );
}
