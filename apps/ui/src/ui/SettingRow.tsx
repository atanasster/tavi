import { useEffect, useId, useRef, useState, type CSSProperties, type ReactNode } from "react";

import type { Setting } from "../hooks/use-setting.js";
import { useResetOnChange } from "../hooks/use-reset-on-change.js";
import { useT } from "../lib/i18n.js";
import { Button } from "./Button.js";
import { Icon } from "./Icon.js";
import { Menu, type MenuItem } from "./Menu.js";
import { Select } from "./Select.js";
import { Switch } from "./Switch.js";

/**
 * A setting's row, one for each kind: its name, a line of help under it, and its control at the far end (under the
 * words on a phone). A switch, a choice and a slider save as they are changed and say so on the row (`useSetting`); text
 * shows Save once it is changed.
 */

interface Words {
  readonly label: string;
  /** One line about it. */
  readonly help?: ReactNode;
}

/** A picture of whose row it is, before the words: decoration, as the name says it. */
interface Pictured {
  readonly icon?: ReactNode;
}

/** A row that an address can name (`#<id>`), and whether it is the one named now. */
interface Marked {
  readonly mark?: { readonly id: string; readonly pointed: boolean };
}

/** The ids that a row's control is named and described by. */
interface RowIds {
  readonly label: string;
  /** For a field that the row's name is the label of (`field`). */
  readonly field: string;
  /** Of its help and of what went wrong, those there are. */
  readonly described: string | undefined;
}

/** The row itself: the words, how the last change went, and the control given `ids` to be named by. */
function Row({
  icon,
  label,
  help,
  saved = false,
  error,
  details,
  field = false,
  mark,
  children,
}: Words &
  Pictured &
  Marked & {
    /** Its control is a field to type in: a press on the name goes to it. */
    readonly field?: boolean;
    readonly saved?: boolean;
    readonly error?: string | undefined;
    /** Folded away under the words (`Details`). */
    readonly details?: ReactNode;
    readonly children: (ids: RowIds) => ReactNode;
  }) {
  const t = useT();
  const id = useId();
  const described = [...(help === undefined ? [] : [`${id}-help`]), ...(error === undefined ? [] : [`${id}-error`])].join(" ");
  return (
    <div
      id={mark?.id}
      className={mark?.pointed === true ? "setting-row setting-pointed" : "setting-row"}
      aria-current={mark?.pointed === true ? true : undefined}
    >
      {icon}
      <div className="setting-words">
        <span className="setting-name">
          {field ? <label htmlFor={`${id}-field`}>{label}</label> : <span id={`${id}-label`}>{label}</span>}
          {/* Always there, so that what appears in it is heard. */}
          <span role="status" className="setting-saved">
            {saved ? (
              <>
                <Icon name="check" /> {t("ui.setting.saved")}
              </>
            ) : null}
          </span>
        </span>
        {help === undefined ? null : (
          <span id={`${id}-help`} className="setting-help">
            {help}
          </span>
        )}
        {error === undefined ? null : (
          <span id={`${id}-error`} role="alert" className="setting-error">
            {error}
          </span>
        )}
        {details}
      </div>
      {children({ label: `${id}-label`, field: `${id}-field`, described: described === "" ? undefined : described })}
    </div>
  );
}

/** Something that is on or off. */
export function SwitchRow({
  name,
  setting,
  disabled = false,
  isOut = false,
  state,
  more = [],
  details,
  ...words
}: Words &
  Marked & {
    /** What its switch does, where the row's own words are only what it is about. */
    readonly name?: string;
    readonly setting: Setting<boolean>;
    readonly disabled?: boolean;
    /** It cannot be switched now, and what else there is to do about it can be done. */
    readonly isOut?: boolean;
    /** What else there is to know of how it is now, before its switch. */
    readonly state?: ReactNode;
    readonly more?: readonly MenuItem[];
    readonly details?: ReactNode;
  }) {
  const t = useT();
  return (
    <Row {...words} saved={setting.saved} error={setting.error} details={details}>
      {(ids) => (
        <span className="setting-control">
          {state === undefined ? null : <span className="setting-value">{state}</span>}
          <Switch
            on={setting.value}
            label={name ?? words.label}
            describedBy={ids.described}
            disabled={disabled || isOut}
            onToggle={() => setting.set(!setting.value)}
          />
          {more.length === 0 ? null : (
            <Menu label={t("ui.setting.moreFor", { name: words.label })} items={more} disabled={disabled}>
              <Icon name="ellipsis" />
            </Menu>
          )}
        </span>
      )}
    </Row>
  );
}

/** One of several: `children` are its `<option>`s. */
export function ChoiceRow({
  setting,
  disabled = false,
  search,
  details,
  children,
  ...words
}: Words & {
  readonly setting: Setting<string>;
  readonly disabled?: boolean;
  readonly details?: ReactNode;
  /** A long list, found by typing: what its search field says. */
  readonly search?: string;
  readonly children: ReactNode;
}) {
  return (
    <Row {...words} saved={setting.saved} error={setting.error} details={details}>
      {(ids) => (
        <span className="setting-control">
          <Select
            aria-label={words.label}
            {...(ids.described === undefined ? {} : { "aria-describedby": ids.described })}
            {...(search === undefined ? {} : { searchable: true, focusSearch: true, searchPlaceholder: search })}
            value={setting.value}
            disabled={disabled}
            onChange={({ target }) => setting.set(target.value)}
          >
            {children}
          </Select>
        </span>
      )}
    </Row>
  );
}

/** One of a few that are told apart by their colour: each is pressed, and the one that is so now says it. */
export function SwatchRow({
  setting,
  swatches,
  disabled = false,
  ...words
}: Words & {
  readonly setting: Setting<string>;
  /** Each with what it is called, and the colour that it is drawn in. */
  readonly swatches: readonly { readonly id: string; readonly label: string; readonly colour: string }[];
  readonly disabled?: boolean;
}) {
  return (
    <Row {...words} saved={setting.saved} error={setting.error}>
      {(ids) => (
        <span className="setting-control setting-swatches" role="group" aria-labelledby={ids.label} aria-describedby={ids.described}>
          {swatches.map(({ id, label, colour }) => (
            <Button
              key={id}
              variant="bare"
              className="swatch"
              style={{ "--swatch": colour } as CSSProperties}
              aria-label={label}
              aria-pressed={setting.value === id}
              title={label}
              disabled={disabled}
              onClick={() => setting.set(id)}
            />
          ))}
        </span>
      )}
    </Row>
  );
}

/** An amount between two ends. It is saved where the slider is let go, not on the way there. */
export function SliderRow({
  setting,
  min,
  max,
  step = 1,
  say,
  disabled = false,
  ...words
}: Words & {
  readonly setting: Setting<number>;
  readonly min: number;
  readonly max: number;
  readonly step?: number;
  /** The amount in words, with its unit ("60%"). */
  readonly say: (value: number) => string;
  readonly disabled?: boolean;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [held, setHeld] = useState<number>();
  const latest = useRef(setting);
  latest.current = setting;
  const shown = held ?? setting.value;
  useEffect(() => {
    const element = input.current;
    if (element === null) return undefined;
    // React's onChange is the browser's `input`, each step of a drag; its own `change` comes once, as it is let go.
    const letGo = (): void => {
      setHeld(undefined);
      const next = Number(element.value);
      if (next !== latest.current.value) latest.current.set(next);
    };
    element.addEventListener("change", letGo);
    return () => element.removeEventListener("change", letGo);
  }, []);
  return (
    <Row {...words} saved={setting.saved} error={setting.error}>
      {(ids) => (
        <span className="setting-control setting-slider">
          <input
            ref={input}
            type="range"
            aria-labelledby={ids.label}
            aria-describedby={ids.described}
            aria-valuetext={say(shown)}
            min={min}
            max={max}
            step={step}
            value={shown}
            disabled={disabled}
            onChange={(event) => setHeld(Number(event.target.value))}
          />
          <span aria-hidden="true">{say(shown)}</span>
        </span>
      )}
    </Row>
  );
}

/** Words that are typed: Save and Cancel stand beside them once they are changed. What was refused stays as typed. */
export function TextRow({
  setting,
  name,
  autoComplete,
  maxLength,
  inputMode,
  disabled = false,
  valid = (value) => value !== "",
  long = false,
  details,
  ...words
}: Words & {
  readonly setting: Setting<string>;
  readonly name?: string;
  readonly autoComplete?: string;
  readonly maxLength?: number;
  /** The keyboard a phone shows for it. */
  readonly inputMode?: "numeric" | "decimal";
  readonly disabled?: boolean;
  /** Whether it may be saved, of what was typed without the spaces around it. */
  readonly valid?: (value: string) => boolean;
  /** A text too long for a field beside the words, such as a list: its field is under them, as wide as the row. */
  readonly long?: boolean;
  readonly details?: ReactNode;
}) {
  const t = useT();
  const input = useRef<HTMLInputElement>(null);
  const [typed, setTyped] = useState(setting.value);
  useResetOnChange([setting.value], () => {
    // Put back after a refusal, the value is the old one again: what was typed is still there to be put right.
    if (setting.error === undefined) setTyped(setting.value);
  });
  const next = typed.trim();
  const changed = next !== setting.value;
  // The button pressed is about to go: the keyboard goes on from the field.
  const toField = (): void => input.current?.focus();
  const cancel = (): void => {
    setTyped(setting.value);
    setting.leave();
    toField();
  };
  return (
    <Row {...words} field saved={setting.saved && !changed} error={setting.error} details={details}>
      {(ids) => (
        <form
          className={long ? "setting-control setting-text setting-long" : "setting-control setting-text"}
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            if (!changed || !valid(next) || setting.saving || disabled) return;
            setting.set(next);
            toField();
          }}
        >
          <input
            ref={input}
            id={ids.field}
            name={name}
            autoComplete={autoComplete}
            maxLength={maxLength}
            inputMode={inputMode}
            aria-describedby={ids.described}
            aria-invalid={setting.error === undefined ? undefined : true}
            value={typed}
            disabled={disabled}
            onChange={(event) => {
              setTyped(event.target.value);
              if (setting.error !== undefined) setting.leave();
            }}
          />
          {changed || setting.saving ? (
            <>
              <Button type="submit" size="sm" variant="primary" disabled={disabled || setting.saving || !valid(next)}>
                {setting.saving ? t("ui.parts.saving") : t("ui.setting.save")}
              </Button>
              <Button size="sm" variant="ghost" disabled={setting.saving} onClick={cancel}>
                {t("ui.confirm.cancel")}
              </Button>
            </>
          ) : null}
        </form>
      )}
    </Row>
  );
}

/** Something to read, not to set: how a thing is now, beside its name or, when it takes a sentence, as its help. */
export function ValueRow({
  value,
  details,
  ...words
}: Words & Pictured & Marked & { readonly value?: ReactNode; readonly details?: ReactNode }) {
  return (
    <Row {...words} details={details}>
      {() => (value === undefined ? null : <span className="setting-value">{value}</span>)}
    </Row>
  );
}

/** What a row's button does. */
export interface RowDeed {
  readonly label: string;
  /** Said with whose it is, when the label alone does not ("Sign out Alex's phone"): it holds the words shown. */
  readonly name?: string;
  readonly onPress: () => void;
  readonly disabled?: boolean;
  /** It opens a dialog. */
  readonly asks?: boolean;
  /** It cannot be undone. Only in a page's last group: elsewhere such a thing stands in `more`, or asks first. */
  readonly danger?: boolean;
}

/** Something to do: at most two buttons, and the rest behind More. */
export function ActionRow({
  state,
  deeds,
  more = [],
  busy = false,
  error,
  details,
  ...words
}: Words &
  Pictured &
  Marked & {
    /** How it is now, before its buttons. */
    readonly state?: ReactNode;
    readonly deeds: readonly [] | readonly [RowDeed] | readonly [RowDeed, RowDeed];
    readonly more?: readonly MenuItem[];
    readonly busy?: boolean;
    readonly error?: string | undefined;
    readonly details?: ReactNode;
  }) {
  const t = useT();
  return (
    <Row {...words} error={error} details={details}>
      {(ids) => (
        <span className="setting-control">
          {state === undefined ? null : <span className="setting-value">{state}</span>}
          {deeds.map((deed) => (
            <Button
              key={deed.name ?? deed.label}
              size="sm"
              variant={deed.danger === true ? "danger" : "secondary"}
              aria-label={deed.name}
              aria-haspopup={deed.asks === true ? "dialog" : undefined}
              aria-describedby={ids.described}
              busy={busy}
              disabled={deed.disabled}
              onClick={deed.onPress}
            >
              {deed.label}
            </Button>
          ))}
          {more.length === 0 ? null : (
            <Menu label={t("ui.setting.moreFor", { name: words.label })} items={more} disabled={busy}>
              <Icon name="ellipsis" />
            </Menu>
          )}
        </span>
      )}
    </Row>
  );
}

/** A page under this one: the whole row opens it. `link` draws the anchor, as the app's own links are followed in place. */
export function LinkRow({
  icon,
  label,
  help,
  value,
  link,
}: Words &
  Pictured & {
    /** How it is now, in a few words. */
    readonly value?: ReactNode;
    readonly link: (className: string, children: ReactNode) => ReactNode;
  }) {
  return link(
    "setting-row setting-link",
    <>
      {icon}
      <span className="setting-words">
        <span className="setting-name">{label}</span>
        {help === undefined ? null : <span className="setting-help">{help}</span>}
      </span>
      {value === undefined ? null : <span className="setting-value">{value}</span>}
      <Icon name="chevron-down" />
    </>,
  );
}
