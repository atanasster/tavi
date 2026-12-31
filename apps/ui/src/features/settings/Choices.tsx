import { Button } from "../../ui/Button.js";

export interface Choice {
  readonly label: string;
  /** What choosing it means, in a few words under it. */
  readonly detail?: string;
  readonly onChoose: () => void;
}

/** One question's answers, a line each: pressed, it is answered. */
export function Choices({ choices, disabled = false }: { readonly choices: readonly Choice[]; readonly disabled?: boolean }) {
  return (
    <ul className="choices">
      {choices.map(({ label, detail, onChoose }) => (
        <li key={label}>
          <Button disabled={disabled} onClick={onChoose}>
            <span>{label}</span>
            {detail === undefined ? null : <span className="muted">{detail}</span>}
          </Button>
        </li>
      ))}
    </ul>
  );
}
