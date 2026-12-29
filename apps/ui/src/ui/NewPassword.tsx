import { useState, type Ref } from "react";

import { PASSWORD_MIN } from "@tavi/contracts";

import { useT } from "../lib/i18n.js";
import { Button } from "./Button.js";
import { FieldParts } from "./Field.js";

/** From here a password is long enough that its length alone holds; Tavi refuses the ones everybody tries. */
const LONG = 14;

/** A new password being chosen: shown on request, with how long it is. The owner has the last word on it. */
export function NewPassword({
  label,
  value,
  onChange,
  error,
  readOnly = false,
  inputRef,
}: {
  readonly label: string;
  readonly value: string;
  readonly onChange: (next: string) => void;
  readonly error?: string | undefined;
  readonly readOnly?: boolean;
  readonly inputRef?: Ref<HTMLInputElement>;
}) {
  const t = useT();
  const [shown, setShown] = useState(false);
  const count = [...value].length;
  const length = count < PASSWORD_MIN ? "short" : count < LONG ? "enough" : "long";
  return (
    <div className="new-password">
      <FieldParts
        label={label}
        error={error}
        hint={
          count === 0 ? (
            t("password.hint", { count: PASSWORD_MIN })
          ) : (
            <>
              <span className={`password-length ${length}`} aria-hidden="true" />
              {t(`password.${length}`, { count, min: PASSWORD_MIN })}
            </>
          )
        }
        hintClassName="hint"
      >
        {(control) => (
          <span className="new-password-row">
            <input
              {...control}
              ref={inputRef}
              name="new-password"
              type={shown ? "text" : "password"}
              autoComplete="new-password"
              autoCapitalize="none"
              spellCheck={false}
              value={value}
              readOnly={readOnly}
              onChange={(event) => onChange(event.target.value)}
            />
            <Button aria-pressed={shown} onClick={() => setShown(!shown)}>
              {t("password.show")}
            </Button>
          </span>
        )}
      </FieldParts>
    </div>
  );
}
