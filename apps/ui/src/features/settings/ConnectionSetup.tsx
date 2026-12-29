import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { MAX_STREAM_TIMEOUT_SECONDS, MODEL_PROVIDER_PRESETS, presetNote, type ModelProviderPreset } from "@tavi/contracts";

import { siteOf } from "../../lib/format.js";
import { translateCore, useT } from "../../lib/i18n.js";
import { withCodeSpans } from "../../ui/with-parts.js";
import { addModelConnection, connectionProblem, isKeyProblem } from "./model-setup.js";
import { SETTINGS_BOUNDS } from "./common.js";
import type { Outcome } from "../../lib/ipc.js";
import { Modal } from "../../ui/Modal.js";
import { FormActions, FormFailure } from "./FormParts.js";
import { SECRET_INPUT } from "./PasswordInput.js";
import { BusyFieldset, Failure } from "../../ui/Parts.js";
import { Button } from "../../ui/Button.js";
import { useWorkspace } from "../shell/Workspace.js";
import { SwitchField } from "../../ui/SwitchField.js";

/** The preset's own id, or the first `id-N` no connection has taken. */
function freeName(id: string, taken: readonly string[]): string {
  if (id === "" || !taken.includes(id)) return id;
  let suffix = 2;
  while (taken.includes(`${id}-${suffix}`)) suffix += 1;
  return `${id}-${suffix}`;
}

/**
 * Add a model connection in two steps: pick a provider, then paste its key.
 * The name, label and endpoint come from the preset and stay folded away
 * unless the provider is Custom. Saving stores the key, adds the connection
 * and discovers its models (`addModelConnection`), then hands the page the new
 * connection so it can ask for a default model.
 */
export function AddConnectionModal({
  taken,
  onAdded,
  onClose,
}: {
  /** Connection names already in use: a preset's name is suffixed past them. */
  readonly taken: readonly string[];
  readonly onAdded: (connectionId: string, message: string | undefined) => void;
  readonly onClose: () => void;
}) {
  const t = useT();
  const [preset, setPreset] = useState<ModelProviderPreset | undefined>();
  // The one gone back from, which has the focus again.
  const [left, setLeft] = useState<ModelProviderPreset | undefined>();
  return (
    <Modal
      title={preset === undefined ? t("settings.connection.addTitle") : t("settings.connection.connectTitle", { name: preset.name })}
      busy={false}
      onClose={onClose}
    >
      {preset === undefined ? (
        <ProviderChoice left={left} onChoose={setPreset} />
      ) : (
        <ConnectionDetails
          key={preset.id}
          preset={preset}
          taken={taken}
          onBack={() => {
            setLeft(preset);
            setPreset(undefined);
          }}
          onAdded={onAdded}
          onClose={onClose}
        />
      )}
    </Modal>
  );
}

function ProviderChoice({
  left,
  onChoose,
}: {
  readonly left: ModelProviderPreset | undefined;
  readonly onChoose: (preset: ModelProviderPreset) => void;
}) {
  const t = useT();
  const last = useRef<HTMLButtonElement>(null);
  useEffect(() => last.current?.focus(), []);
  return (
    <>
      <p className="picker-intro">{t("settings.connection.choose")}</p>
      <ul className="provider-grid list-reset">
        {MODEL_PROVIDER_PRESETS.map((preset) => (
          <li key={preset.id}>
            <Button ref={preset.id === left?.id ? last : undefined} className="provider-tile" onClick={() => onChoose(preset)}>
              <span className="provider-tile-name">{preset.name}</span>
              <span className="provider-tile-meta">
                {preset.baseUrl === "" ? t("settings.connection.yourEndpoint") : siteOf(preset.baseUrl)}
              </span>
              <span className="provider-tile-tags">
                {preset.localOnly ? <span className="badge">{t("settings.badge.local")}</span> : null}
                {preset.requiresKey ? (
                  <span className="badge">{t("settings.badge.apiKey")}</span>
                ) : (
                  <span className="badge">{t("settings.badge.noKey")}</span>
                )}
              </span>
            </Button>
          </li>
        ))}
      </ul>
    </>
  );
}

function ConnectionDetails({
  preset,
  taken,
  onBack,
  onAdded,
  onClose,
}: {
  readonly preset: ModelProviderPreset;
  readonly taken: readonly string[];
  readonly onBack: () => void;
  readonly onAdded: (connectionId: string, message: string | undefined) => void;
  readonly onClose: () => void;
}) {
  const t = useT();
  const { client } = useWorkspace();
  const custom = preset.baseUrl === "";
  const [connectionId, setId] = useState(freeName(custom ? "" : preset.id, taken));
  const [label, setLabel] = useState(custom ? "" : preset.name);
  const [baseUrl, setUrl] = useState(preset.baseUrl);
  const [localOnly, setLocal] = useState(preset.localOnly);
  const [requiresKey, setRequiresKey] = useState(preset.requiresKey);
  const [streamFirstByteSeconds, setFirstByteTimeout] = useState("");
  const [key, setKey] = useState("");
  const [touched, setTouched] = useState(false);
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<string | undefined>();
  const keyId = useId();
  // The provider pressed is gone, and the focus with it.
  const keyField = useRef<HTMLInputElement>(null);
  useEffect(() => keyField.current?.focus(), []);
  const form = { connectionId, label, baseUrl, localOnly, key, requiresKey, streamFirstByteSeconds };
  const problem = connectionProblem(form);
  // A problem in a folded field opens the fold, so the message points at something visible.
  const detailsProblem = problem !== undefined && !isKeyProblem(problem);

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    setTouched(true);
    if (problem !== undefined || saving) return;
    setSaving(true);
    setFailure(undefined);
    void addModelConnection(client, form).then((outcome: Outcome<string | undefined>) => {
      setSaving(false);
      if (outcome.ok) onAdded(connectionId, outcome.value);
      else setFailure(outcome.message);
    });
  };

  return (
    // The dialog's own messages say what is missing; the browser's bubbles would not name the fold they hide in.
    <form noValidate onSubmit={submit}>
      <BusyFieldset busy={saving} label={t("settings.connection.connecting")} className="settings-fields connection-form">
        <p className="connection-form-lead">
          <Button variant="ghost" size="sm" onClick={onBack}>
            {t("settings.connection.allProviders")}
          </Button>
          {preset.note === undefined ? null : <span>{withCodeSpans(presetNote(preset, translateCore) ?? "")}</span>}{" "}
          <a href={preset.docsUrl} target="_blank" rel="noreferrer">
            {t("settings.connection.docs", { name: preset.name })}
          </a>
          {preset.keysUrl === undefined ? null : (
            <>
              <span aria-hidden="true"> · </span>
              <a href={preset.keysUrl} target="_blank" rel="noreferrer">
                {t("settings.connection.createKey", { name: preset.name })}
              </a>
            </>
          )}
        </p>
        <label htmlFor={keyId} className="connection-key">
          {requiresKey ? t("settings.connection.apiKey") : t("settings.connection.apiKeyOptional")}
          <input
            ref={keyField}
            id={keyId}
            aria-label={t("settings.connection.apiKeyLabel")}
            {...SECRET_INPUT}
            required={requiresKey}
            maxLength={SETTINGS_BOUNDS.value}
            value={key}
            placeholder={requiresKey ? t("settings.connection.pasteKey", { name: preset.name }) : t("settings.connection.keyless")}
            aria-invalid={touched && isKeyProblem(problem)}
            onChange={(event) => setKey(event.target.value)}
          />
        </label>
        <details className="connection-advanced" open={custom || (touched && detailsProblem)}>
          <summary className="disclosure">{t("settings.connection.details")}</summary>
          <div className="settings-fields">
            <label>
              {t("settings.connection.endpoint")}
              <input
                aria-label={t("settings.connection.endpointLabel")}
                required
                type="url"
                maxLength={SETTINGS_BOUNDS.baseUrl}
                value={baseUrl}
                placeholder="https://host/v1"
                onChange={(event) => setUrl(event.target.value)}
              />
            </label>
            <label>
              {t("settings.connection.label")}
              <input
                aria-label={t("settings.connection.labelLabel")}
                required
                maxLength={120}
                value={label}
                onChange={(event) => setLabel(event.target.value)}
              />
            </label>
            <label>
              {t("settings.connection.name")}
              <input
                aria-label={t("settings.connection.name")}
                required
                maxLength={64}
                value={connectionId}
                autoComplete="off"
                onChange={(event) => setId(event.target.value)}
              />
            </label>
            <label>
              {t("settings.connection.firstByteTimeout")}
              <input
                aria-label={t("settings.connection.firstByteTimeout")}
                type="number"
                min={1}
                max={MAX_STREAM_TIMEOUT_SECONDS}
                step={1}
                value={streamFirstByteSeconds}
                placeholder={t("settings.connection.firstByteTimeoutPlaceholder")}
                onChange={(event) => setFirstByteTimeout(event.target.value)}
              />
            </label>
            <div className="connection-flags">
              <SwitchField label={t("settings.connection.requiresKey")} on={requiresKey} onToggle={() => setRequiresKey(!requiresKey)} />
              <SwitchField label={t("settings.connection.localOnly")} on={localOnly} onToggle={() => setLocal(!localOnly)} />
            </div>
          </div>
        </details>
        {touched && problem !== undefined ? <Failure alert={false}>{problem}</Failure> : null}
        <FormFailure message={failure} />
        <FormActions
          saving={saving}
          label={t("settings.connection.submit")}
          busyLabel={t("settings.connection.connecting")}
          onCancel={onClose}
        />
      </BusyFieldset>
    </form>
  );
}
