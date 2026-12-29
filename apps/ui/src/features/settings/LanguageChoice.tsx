import { useEffect, useRef, useState } from "react";

import { DEFAULT_LOCALE, isLocale, LOCALE_NAMES, SUPPORTED_LOCALES, type Locale } from "@tavi/contracts/i18n";
import { WorkspaceSettingsAnswerSchema, type WorkspaceSettingsAnswer } from "@tavi/contracts";

import { useLoaded } from "../../hooks/use-loaded.js";
import { setLocale, useT } from "../../lib/i18n.js";
import { read, type SettingsClient } from "../../lib/ipc.js";
import { StatusNote } from "../../ui/Parts.js";
import { Select } from "../../ui/Select.js";
import { workspaceSettingsActions } from "./workspace-api.js";

/** The language a browser asks for, when it is one Tavi speaks: `bg-BG` → `bg`. */
export function browserLocale(languages: readonly string[]): Locale | undefined {
  for (const language of languages) {
    const base = language.toLowerCase().split("-")[0];
    if (isLocale(base)) return base;
  }
  return undefined;
}

/**
 * Welcome's language picker: every language pack, each named in its own language, saved to the workspace
 * (`workspace.locale`) the moment one is picked, and the page switched to it at once. A workspace with no language yet
 * is first set to the browser's: the first of its languages Tavi speaks, when that is not English. An owner from before
 * languages, which names none in effect, gets no picker. Settings → Account has a row of its own (`HomeDefaults`).
 */
export function LanguageChoice({ client, workspaceId }: { readonly client: SettingsClient; readonly workspaceId: string }) {
  const t = useT();
  // Read against the schema: an answer without the workspace's settings shows no picker rather than a guess.
  const load = () => read(client, "workspace-settings", { action: "get", workspaceId }, WorkspaceSettingsAnswerSchema);
  const { data, reload, replace } = useLoaded<WorkspaceSettingsAnswer>(load, [client, workspaceId]);
  const [saving, setSaving] = useState(false);
  const [note, setNote] = useState<string>();
  const suggested = useRef(false);
  const choose = async (next: Locale, answer: WorkspaceSettingsAnswer): Promise<void> => {
    setSaving(true);
    setNote(undefined);
    // The revision is read again first: another step on the page (Welcome's Tasks) may have saved since.
    const latest = await load();
    const revision = latest.ok ? latest.value.revision : answer.revision;
    const saved = await workspaceSettingsActions.setLanguage(client, workspaceId, next, revision);
    setSaving(false);
    // Read again either way: a refusal for a revision another save moved on is not the last word on the next pick.
    if (!saved.ok) {
      reload();
      return setNote(saved.message);
    }
    replace(saved.value);
    await setLocale(saved.value.effective.locale ?? next);
  };
  useEffect(() => {
    if (suggested.current || data?.effective.locale === undefined || data.settings.locale !== undefined) return;
    suggested.current = true;
    const wanted = browserLocale(typeof navigator === "undefined" ? [] : navigator.languages);
    if (wanted !== undefined && wanted !== DEFAULT_LOCALE) void choose(wanted, data);
  });
  if (data?.effective.locale === undefined) return null;
  const current = data.effective.locale;
  return (
    <div className="language-choice">
      <Select
        aria-label={t("settings.language.label")}
        value={current}
        disabled={saving}
        onChange={(event) => {
          if (isLocale(event.target.value) && event.target.value !== current) void choose(event.target.value, data);
        }}
      >
        {SUPPORTED_LOCALES.map((locale) => (
          <option key={locale} value={locale}>
            {LOCALE_NAMES[locale]}
          </option>
        ))}
      </Select>
      <StatusNote note={note} />
    </div>
  );
}
