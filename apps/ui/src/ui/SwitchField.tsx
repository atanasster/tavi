import { useId, type ReactNode } from "react";

import { Switch } from "./Switch.js";

/** A form's yes or no: its name and a line about it, and a switch at the far end. It is sent with the form. */
export function SwitchField({
  label,
  hint,
  on,
  disabled = false,
  onToggle,
}: {
  readonly label: string;
  readonly hint?: ReactNode;
  readonly on: boolean;
  readonly disabled?: boolean;
  readonly onToggle: () => void;
}) {
  const id = useId();
  return (
    <div className="switch-field">
      <span>
        {label}
        {hint === undefined ? null : (
          <span id={id} className="field-hint">
            {hint}
          </span>
        )}
      </span>
      <Switch on={on} label={label} describedBy={hint === undefined ? undefined : id} disabled={disabled} onToggle={onToggle} />
    </div>
  );
}
