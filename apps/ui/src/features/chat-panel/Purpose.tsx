import { CHAT_INSTRUCTIONS_MAX } from "@tavi/contracts";

import { formatCount } from "../../lib/format.js";
import { useT } from "../../lib/i18n.js";
import type { UiKey } from "../../locales/en.js";
import { Button } from "../../ui/Button.js";
import { FieldParts } from "../../ui/Field.js";

/** Purposes to begin from while there is none: each its name, and the text it puts in the field. */
export type PurposeExampleKeys = readonly (readonly [UiKey, UiKey])[];

/** Those of a chat. */
export const PURPOSE_EXAMPLES: PurposeExampleKeys = [
  ["chatPanel.instructions.example.trip.name", "chatPanel.instructions.example.trip.text"],
  ["chatPanel.instructions.example.study.name", "chatPanel.instructions.example.study.text"],
  ["chatPanel.instructions.example.cooking.name", "chatPanel.instructions.example.cooking.text"],
];

/** The examples, under an empty purpose. */
export function PurposeExamples({ examples, onUse }: { readonly examples: PurposeExampleKeys; readonly onUse: (text: string) => void }) {
  const t = useT();
  return (
    <div className="purpose-examples" role="group" aria-label={t("chatPanel.instructions.examples")}>
      <span className="meta-sm">{t("chatPanel.instructions.examples")}</span>
      {examples.map(([name, text]) => (
        <Button key={name} variant="ghost" size="sm" onClick={() => onUse(t(text))}>
          {t(name)}
        </Button>
      ))}
    </div>
  );
}

/** How long a purpose is, against how long it may be. */
export function PurposeCount({ text }: { readonly text: string }) {
  const over = text.length > CHAT_INSTRUCTIONS_MAX;
  return (
    <span className={over ? "chat-panel-count-text over" : "chat-panel-count-text"}>
      {formatCount(text.length)} / {formatCount(CHAT_INSTRUCTIONS_MAX)}
    </span>
  );
}

/** The purpose of a chat not started yet: its first message carries it. */
export function PurposeField({ text, onText }: { readonly text: string; readonly onText: (text: string) => void }) {
  const t = useT();
  return (
    <>
      <FieldParts
        label={t("chatPanel.instructions.heading")}
        labelClassName="purpose-label"
        hint={
          <>
            {t("chatPanel.instructions.draftNote")} <PurposeCount text={text} />
          </>
        }
        hintClassName="chat-panel-note meta-sm"
      >
        <textarea
          rows={6}
          value={text}
          aria-invalid={text.length > CHAT_INSTRUCTIONS_MAX}
          placeholder={t("chatPanel.instructions.placeholder")}
          onChange={(event) => onText(event.target.value)}
        />
      </FieldParts>
      {text === "" ? <PurposeExamples examples={PURPOSE_EXAMPLES} onUse={onText} /> : null}
    </>
  );
}
