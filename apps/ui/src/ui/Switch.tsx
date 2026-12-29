import { useId } from "react";

import { Button } from "./Button.js";

/** An on/off switch: a button that says what pressing it does, and whether it is on. */
export function Switch({
  on,
  label,
  warning,
  hint,
  describedBy,
  disabled,
  onToggle,
}: {
  readonly on: boolean;
  readonly label: string;
  /** What is wrong while it is on: the switch is drawn in the warning colour, and says it. */
  readonly warning?: string | undefined;
  /** Why it cannot be pressed, said the same way without the warning colour. */
  readonly hint?: string | undefined;
  /** The id of what is written about it beside it. */
  readonly describedBy?: string | undefined;
  readonly disabled: boolean;
  readonly onToggle: () => void;
}) {
  const describedId = useId();
  const said = warning ?? hint;
  return (
    <>
      <Button
        variant="bare"
        role="switch"
        className={warning === undefined ? "switch" : "switch switch-warning"}
        aria-checked={on}
        aria-label={label}
        aria-describedby={said === undefined ? describedBy : [describedBy, describedId].filter(Boolean).join(" ")}
        title={said === undefined ? label : `${label}. ${said}`}
        disabled={disabled}
        onClick={onToggle}
      />
      {said === undefined ? null : (
        <span id={describedId} className="visually-hidden">
          {said}
        </span>
      )}
    </>
  );
}
