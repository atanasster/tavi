import { useState, type ReactNode } from "react";

import type { HardwareManifest, HardwareManifestReview } from "@tavi/contracts";

import { useT } from "../../lib/i18n.js";
import type { UiKey } from "../../locales/en.js";
import { Button } from "../../ui/Button.js";
import { Notice, Summary } from "../../ui/Parts.js";
import { SwitchField } from "../../ui/SwitchField.js";

type Declares = NonNullable<HardwareManifest["declares"]>;

const CAPABILITY_WORDS: Readonly<Record<string, UiKey | undefined>> = {
  hears: "settings.hardware.can.hears",
  speaks: "settings.hardware.can.speaks",
  shows: "settings.hardware.can.shows",
  sees: "settings.hardware.can.sees",
  moves: "settings.hardware.can.moves",
  inputs: "settings.hardware.can.inputs",
  lights: "settings.hardware.can.lights",
  power: "settings.hardware.can.power",
  reach: "settings.hardware.can.reach",
};

const madeAs = ({ title, model }: Declares["device"]): string => (title === undefined ? model : `${title} (${model})`);

/** What a device, a board of it or a unit says it is, in its maker's own words, with what a person can do about it (`children`) after. */
export function HardwareReview({
  review,
  nameOf,
  read,
  onRead,
  children,
}: {
  readonly review: HardwareManifestReview;
  readonly nameOf: (id: string) => string;
  /** The person says they read the texts that are marked. */
  readonly read: boolean;
  readonly onRead: (read: boolean) => void;
  readonly children?: ReactNode;
}) {
  const t = useT();
  const { board, state, declares, texts, changes, alsoOn } = review;
  const marked = texts.some((text) => text.marked);
  return (
    <section className="hardware-review" aria-label={t("settings.hardware.saysOf", { name: board ?? t("settings.hardware.itself") })}>
      {declares === undefined ? (
        <Notice>{t("settings.hardware.unreadable")}</Notice>
      ) : (
        <>
          <p>
            <strong>{board === null ? madeAs(declares.device) : `${board}: ${madeAs(declares.device)}`}</strong>{" "}
            <span className={`badge badge-${state === "approved" ? "ok" : "warning"}`}>{t(`settings.hardware.state.${state}`)}</span>
          </p>
          {/* What an approved one can do is among the device's properties. */}
          <Summary
            items={[
              state !== "approved" && declares.device.firmware !== undefined && [t("settings.hardware.firmware"), declares.device.firmware],
              state !== "approved" &&
                declares.capabilities.length > 0 && [
                  t("settings.hardware.canDo"),
                  declares.capabilities
                    .map((kind) => {
                      const words = CAPABILITY_WORDS[kind];
                      return words === undefined ? kind : t(words);
                    })
                    .join(", "),
                ],
              state !== "approved" && declares.readings.length > 0 && [t("settings.hardware.readings"), declares.readings.join(", ")],
              state !== "approved" && declares.events.length > 0 && [t("settings.hardware.events"), declares.events.join(", ")],
              state !== "approved" && declares.tools.length > 0 && [t("settings.hardware.tools"), declares.tools.join(", ")],
              declares.settings.length > 0 && [t("settings.hardware.settings"), declares.settings.join(", ")],
              declares.confirms.length > 0 && [
                t("settings.hardware.confirms"),
                t("settings.hardware.confirmsBy", { buttons: declares.confirms.join(", ") }),
              ],
              alsoOn.length > 0 && [t("settings.hardware.alsoOn"), alsoOn.map(nameOf).join(", ")],
            ]}
          />
          {texts.length === 0 ? null : (
            <>
              <p>{t("settings.hardware.wrote")}</p>
              <ul className="hardware-texts">
                {texts.map(({ at, text, marked: odd }) => (
                  <li key={at}>
                    <code>{at}</code>: {text}{" "}
                    {odd ? <span className="badge badge-warning">{t("settings.hardware.markedText")}</span> : null}
                  </li>
                ))}
              </ul>
            </>
          )}
        </>
      )}
      {changes === undefined ? null : (
        <>
          <p>{t("settings.hardware.changed")}</p>
          <ul className="hardware-changes">
            {changes.fields.map(({ field, before, after }) => (
              <li key={field}>
                <code>{field}</code>: {before ?? t("settings.hardware.nothing")} → {after ?? t("settings.hardware.nothing")}
              </li>
            ))}
            {changes.more === 0 ? null : <li>{t("settings.hardware.moreChanges", { count: changes.more })}</li>}
          </ul>
        </>
      )}
      {marked && state !== "approved" ? (
        <>
          <Notice>{t("settings.hardware.marked")}</Notice>
          <SwitchField label={t("settings.hardware.markedRead")} on={read} onToggle={() => onRead(!read)} />
        </>
      ) : null}
      {children}
    </section>
  );
}

/** Asks whether what a device that comes and goes measured last is kept for while it is away. */
export function KeepsField({ on, onChange }: { readonly on: boolean; readonly onChange: (on: boolean) => void }) {
  const t = useT();
  return <SwitchField label={t("settings.hardware.keeps")} hint={t("settings.hardware.keepsAsk")} on={on} onToggle={() => onChange(!on)} />;
}

/** What a person says with their approval. */
export interface Approving {
  /** They saw the texts that are marked. */
  readonly marked: boolean;
  /** Whether what it said last is kept, where they said so here; without it that stays as it is. */
  readonly keepsSaid?: boolean;
}

/** What a device or one board of it says it is, for a person to approve. */
export function ApproveReview({
  review,
  nameOf,
  keepsSaid,
  busy,
  onApprove,
}: {
  readonly review: HardwareManifestReview;
  readonly nameOf: (id: string) => string;
  /** What the device said last is kept now. */
  readonly keepsSaid: boolean;
  readonly busy: boolean;
  readonly onApprove: (how: Approving) => void;
}) {
  const t = useT();
  const [read, setRead] = useState(false);
  /** What the person said here of keeping. What was said of the device elsewhere since then is the later word. */
  const [chosen, setChosen] = useState<boolean>();
  const [keptBefore, setKeptBefore] = useState(keepsSaid);
  if (keptBefore !== keepsSaid) {
    setKeptBefore(keepsSaid);
    setChosen(undefined);
  }
  const { state, declares, texts } = review;
  const marked = texts.some((text) => text.marked);
  return (
    <HardwareReview review={review} nameOf={nameOf} read={read} onRead={setRead}>
      {state === "approved" || declares === undefined ? null : (
        <>
          {declares.comes === true ? <KeepsField on={chosen ?? keepsSaid} onChange={setChosen} /> : null}
          <div className="actions">
            <Button
              variant="primary"
              disabled={busy || (marked && !read)}
              onClick={() => onApprove({ marked, ...(declares.comes === true && chosen !== undefined ? { keepsSaid: chosen } : {}) })}
            >
              {t("settings.hardware.approve")}
            </Button>
            <span className="muted">
              {t(state === "changed" ? "settings.hardware.approveChanged" : "settings.hardware.approvePending")}
            </span>
          </div>
        </>
      )}
    </HardwareReview>
  );
}
