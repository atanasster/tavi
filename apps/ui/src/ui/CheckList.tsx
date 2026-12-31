import { useState } from "react";

import { SearchField } from "./Parts.js";

/** One of a list, with its tick and what is said under its name. */
export function CheckItem({
  label,
  help,
  on,
  disabled = false,
  onChange,
}: {
  readonly label: string;
  readonly help?: string | undefined;
  readonly on: boolean;
  readonly disabled?: boolean;
  readonly onChange: () => void;
}) {
  return (
    <label>
      <input type="checkbox" checked={on} disabled={disabled} onChange={onChange} />
      <span>
        {label}
        {help === undefined ? null : <span className="setting-help">{help}</span>}
      </span>
    </label>
  );
}

/** Several of a list, each with a tick; a long one is found by typing. */
export function CheckList({
  label,
  options,
  chosen,
  most,
  search,
  onChange,
}: {
  readonly label: string;
  readonly options: readonly { readonly value: string; readonly label: string; readonly help?: string | undefined }[];
  readonly chosen: readonly string[];
  /** So many at most: once they are ticked, the others wait for one to be let go. */
  readonly most?: number;
  /** What the search field over a long list says. */
  readonly search?: string;
  readonly onChange: (chosen: readonly string[]) => void;
}) {
  const [typed, setTyped] = useState("");
  const wanted = typed.trim().toLowerCase();
  const full = most !== undefined && chosen.length >= most;
  return (
    <>
      {search === undefined ? null : <SearchField value={typed} placeholder={search} label={search} onChange={setTyped} />}
      <fieldset className="check-list">
        <legend className="visually-hidden">{label}</legend>
        {options
          .filter((option) => option.label.toLowerCase().includes(wanted))
          .map((option) => {
            const on = chosen.includes(option.value);
            return (
              <CheckItem
                key={option.value}
                label={option.label}
                help={option.help}
                on={on}
                disabled={full && !on}
                onChange={() => onChange(on ? chosen.filter((one) => one !== option.value) : [...chosen, option.value])}
              />
            );
          })}
      </fieldset>
    </>
  );
}
