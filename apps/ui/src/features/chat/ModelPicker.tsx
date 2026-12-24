import { useEffect, useId, useRef, useState } from "react";

import { IMAGE_CATALOG_CAPABILITY, isEmbeddingModel, isLocalEndpoint, modelReadsImages } from "@tavi/contracts";

import { Icon } from "../../ui/Icon.js";
import { StatusNote } from "../../ui/Parts.js";
import { Popover } from "../../ui/Popover.js";
import { Select } from "../../ui/Select.js";
import { Tooltip } from "../../ui/Tooltip.js";
import { lifecycleNotice, loadModels, type BrowsedModel } from "../settings/models-api.js";
import type { Outcome } from "../../lib/ipc.js";
import { useLoaded } from "../../hooks/use-loaded.js";
import { translateNow, useT } from "../../lib/i18n.js";
import type { UiKey } from "../../locales/en.js";
import { MODEL_PICKER_EDGE_PX } from "../../lib/layout.js";
import { Button } from "../../ui/Button.js";
import { useAdmin, useWorkspace } from "../shell/Workspace.js";
import { reduceModelName } from "../../lib/model-name.js";

/** A model's state as a badge's tone: a usable one plain, a capable one primary, one gone the destructive tone. */
const STATE_BADGES: Readonly<Record<BrowsedModel["state"], string>> = {
  available: "",
  capable: "badge-capable",
  unavailable: "badge-bad",
};

function formatOptionLabel(model: BrowsedModel, models: readonly BrowsedModel[]): string {
  const reduced = reduceModelName(model.displayName ?? model.modelId);
  const duplicates = models.filter((m) => reduceModelName(m.displayName ?? m.modelId) === reduced);
  if (duplicates.length > 1) {
    return `${reduced} (${model.connectionLabel})`;
  }
  return reduced;
}

/** A model's state, as its badge says it. */
const STATE_KEYS: Readonly<Record<string, UiKey>> = {
  available: "chat.model.state.available",
  capable: "chat.model.state.capable",
  unavailable: "chat.model.state.unavailable",
};

/** ` · Retiring` after a model whose lifecycle warns (not a mere notice); nothing otherwise. */
function lifecycleSuffix(model: BrowsedModel): string {
  const notice = lifecycleNotice(model);
  return notice === undefined || notice.level === "info" ? "" : ` · ${notice.label}`;
}

/**
 * The composer's model picker: the models every connection has discovered
 * (`models discover`, the catalog the Models view browses). What a pick does
 * is the caller's (`onPick`): the chat's own model, and the default for new
 * chats — its note shows beside the picker. A member sees which model it is, and picks none.
 */
export function ModelPicker({
  target,
  chat,
  onPick,
  onManage,
  onLocal,
  onPhotoUnseen,
}: {
  /** The chat's model as the strip names it: `connection/model`. */
  readonly target: string | undefined;
  /** Which chat the picker is under (its session's key, or what a chat not started yet is): a pick's note stays with it. */
  readonly chat?: string | undefined;
  /** A model was picked: its note, or why it was not saved. */
  readonly onPick: (connectionId: string, model: string) => Promise<Outcome<string | undefined>>;
  readonly onManage: () => void;
  /** Whether the chat's model is on a local connection, as the catalog says: photos are sized for it. */
  readonly onLocal?: (local: boolean) => void;
  /**
   * Whether a photo would go unseen: the chat's local model reads no images (by its name, or as its catalog says)
   * and no model is bound to the Vision role to describe one. A cloud model's catalog may not say, so it is never judged.
   */
  readonly onPhotoUnseen?: (unseen: boolean) => void;
}) {
  const t = useT();
  const { client, workspaceId } = useWorkspace();
  const admin = useAdmin();
  const { data, error, reload } = useLoaded(() => loadModels(client, workspaceId));
  // A pick's note, with the chat it was made in, the model the chat had and the one picked: shown while that chat is
  // open and holds either (a refused pick leaves the old one), never under another chat or a new one (SER8 RT-UI-6).
  const [picked, setPicked] = useState<{
    readonly chat: string | undefined;
    readonly from: string | undefined;
    readonly to: string;
    readonly note: string | undefined;
  }>();
  const note = picked !== undefined && picked.chat === chat && (picked.from === target || picked.to === target) ? picked.note : undefined;
  const [saving, setSaving] = useState(false);
  const [infoOpen, setInfoOpen] = useState(false);
  const infoButtonRef = useRef<HTMLButtonElement>(null);

  // An embedding model answers no chat: picking one would break every turn.
  const models = (data?.models ?? []).filter((model) => !isEmbeddingModel(model.modelId));
  // Models from more than one place say where each is from: a local server's beside a gateway's hundreds.
  const connections = new Set(models.map((model) => model.connectionId));
  const known = models.some((model) => `${model.connectionId}/${model.modelId}` === target);
  // The chat's own model, when it warns: said under the picker until a pick's own note replaces it.
  const chosen = models.find((model) => `${model.connectionId}/${model.modelId}` === target);
  const chosenNotice = chosen === undefined ? undefined : lifecycleNotice(chosen);
  const chosenLifecycle =
    chosenNotice === undefined || chosenNotice.level === "info" ? undefined : t("chat.model.lifecycle", { what: chosenNotice.text });
  const selectedModel =
    models.find((entry) => `${entry.connectionId}/${entry.modelId}` === target) ??
    (target !== undefined ? models.find((entry) => entry.modelId === target) : undefined);
  // Whether the chat's model is on a local server, as the owner judges it: the composer sizes photos for it.
  const selectedConnection = data?.connections.find((connection) => connection.connectionId === selectedModel?.connectionId);
  // An older owner's list may name no base URL: such a connection is judged by its mark alone.
  const local =
    selectedConnection !== undefined &&
    (selectedConnection.localOnly === true || isLocalEndpoint((selectedConnection.baseUrl as string | undefined) ?? ""));
  useEffect(() => {
    onLocal?.(local);
  }, [local, onLocal]);
  const visionBound = (data?.roles.roles ?? []).some((binding) => binding.role === "vision");
  const photoUnseen =
    local &&
    selectedModel !== undefined &&
    // As the owner judges it (`readsImagesOf`): by the model's name, or by what its endpoint said.
    !modelReadsImages(selectedModel.modelId) &&
    !selectedModel.capabilities.includes(IMAGE_CATALOG_CAPABILITY) &&
    !visionBound;
  useEffect(() => {
    onPhotoUnseen?.(photoUnseen);
  }, [photoUnseen, onPhotoUnseen]);

  const pick = async (value: string): Promise<void> => {
    const model = models.find((entry) => `${entry.connectionId}/${entry.modelId}` === value);
    if (model === undefined || saving) return;
    setSaving(true);
    const written = await onPick(model.connectionId, model.modelId);
    setSaving(false);
    // A pick of a model that warns says so with the pick's own note, announced together.
    const notice = written.ok ? lifecycleNotice(model) : undefined;
    const warns = notice !== undefined && notice.level !== "info" ? translateNow("chat.model.lifecycle", { what: notice.text }) : undefined;
    const said = written.ok ? written.value : written.message;
    setPicked({ chat, from: target, to: value, note: said === undefined ? warns : warns === undefined ? said : `${said} ${warns}` });
    reload();
  };

  const popoverId = useId();

  const infoButton = (
    <Button
      ref={infoButtonRef}
      variant="ghost"
      size={["icon", "sm"]}
      className={infoOpen ? "active" : undefined}
      aria-label={t("chat.model.specs")}
      aria-expanded={infoOpen}
      aria-haspopup="dialog"
      aria-controls={infoOpen ? popoverId : undefined}
      onClick={() => setInfoOpen((open) => !open)}
    >
      <Icon name="info" size="sm" />
    </Button>
  );

  return (
    <div className="model-picker">
      <div className="model-picker-controls">
        {!admin ? (
          <span className="model-selector truncate" title={target}>
            <span className="visually-hidden">{t("chat.model.label")}: </span>
            {target !== undefined
              ? reduceModelName(target)
              : error !== undefined
                ? t("chat.model.unreadable")
                : data === undefined
                  ? t("chat.model.reading")
                  : t("chat.model.none")}
          </span>
        ) : models.length === 0 ? (
          <Button variant="ghost" size="sm" className="model-selector truncate" title={target} onClick={onManage}>
            {/* The model's own name ("gemini-3.8-flash"); the whole `connection/model` is the title. */}
            {error !== undefined
              ? t("chat.model.unreadable")
              : data === undefined
                ? t("chat.model.reading")
                : target === undefined
                  ? t("chat.composer.model.configure")
                  : reduceModelName(target)}
            <Icon name="chevron-down" size="sm" />
          </Button>
        ) : (
          <Select
            aria-label={t("chat.model.label")}
            className="model-select"
            contentClassName="compact"
            side="top"
            value={known ? (target ?? "") : ""}
            disabled={saving}
            onChange={(event) => void pick(event.target.value)}
            searchPlaceholder={t("chat.model.search")}
          >
            {known ? null : <option value="">{target ?? t("chat.model.choose")}</option>}
            {models.map((model) => (
              <option
                key={`${model.connectionId}/${model.modelId}`}
                value={`${model.connectionId}/${model.modelId}`}
                disabled={model.state === "unavailable"}
                {...(connections.size > 1 && !formatOptionLabel(model, models).endsWith(`(${model.connectionLabel})`)
                  ? { "data-detail": model.connectionLabel }
                  : {})}
              >
                {formatOptionLabel(model, models)}
                {/* A model that retires, is retired or redirected says so where it is picked. */}
                {lifecycleSuffix(model)}
              </option>
            ))}
          </Select>
        )}
        <Tooltip text={t("chat.model.specs")} suppressed={infoOpen}>
          {infoButton}
        </Tooltip>
      </div>
      <StatusNote note={note} className="composer-hint model-note" />
      {/* The chat's model's lifecycle, when no pick's note already says it: a standing line, not an announcement. */}
      <StatusNote note={note === undefined ? chosenLifecycle : undefined} className="composer-hint model-note" announce={false} />
      {infoOpen ? (
        <Popover
          id={popoverId}
          className="model-info-popover surface-popover"
          label={t("chat.model.specs")}
          anchor={infoButtonRef}
          anchoring={{ align: "end", edge: MODEL_PICKER_EDGE_PX }}
          deps={[target, selectedModel]}
          // Opened, and placed: focus goes into it, so its button (its heading, where it has none) is the next stop rather than the page's last.
          initialFocus={admin ? "button" : ".model-info-header"}
          onClose={(by) => {
            setInfoOpen(false);
            if (by === "escape") infoButtonRef.current?.focus();
          }}
        >
          <div className="model-info-header" tabIndex={-1}>
            <div className="model-info-title-row">
              <span className="model-info-title truncate">
                {selectedModel?.displayName ??
                  selectedModel?.modelId ??
                  (target !== undefined ? reduceModelName(target) : t("chat.model.none"))}
              </span>
              {selectedModel !== undefined ? (
                <span className={`badge ${STATE_BADGES[selectedModel.state]}`}>
                  {STATE_KEYS[selectedModel.state] === undefined ? selectedModel.state : t(STATE_KEYS[selectedModel.state] as UiKey)}
                </span>
              ) : null}
            </div>
            {selectedModel?.displayName !== undefined && selectedModel.displayName !== selectedModel.modelId ? (
              <span className="model-info-id truncate">{selectedModel.modelId}</span>
            ) : null}
          </div>

          <dl className="model-info-specs">
            <div className="model-info-row">
              <dt>{t("chat.model.connection")}</dt>
              <dd className="truncate">{selectedModel?.connectionLabel ?? (target !== undefined ? target.split("/")[0] : "—")}</dd>
            </div>
            <div className="model-info-row">
              <dt>{t("chat.model.context")}</dt>
              <dd className="truncate">
                {selectedModel?.contextWindow !== undefined
                  ? t("chat.model.tokens", { count: selectedModel.contextWindow })
                  : t("chat.model.undisclosed")}
              </dd>
            </div>
            <div className="model-info-row">
              <dt>{t("chat.model.maxOutput")}</dt>
              <dd className="truncate">
                {selectedModel?.maxTokens !== undefined
                  ? t("chat.model.tokens", { count: selectedModel.maxTokens })
                  : t("chat.model.undisclosed")}
              </dd>
            </div>
            {selectedModel?.capabilities !== undefined && selectedModel.capabilities.length > 0 ? (
              <div className="model-info-row">
                <dt>{t("chat.model.capabilities")}</dt>
                <dd className="truncate">
                  <div className="model-info-chips">
                    {selectedModel.capabilities.map((cap) => (
                      <span key={cap} className="badge">
                        {cap}
                      </span>
                    ))}
                  </div>
                </dd>
              </div>
            ) : null}
          </dl>

          {admin ? (
            <div className="model-info-footer">
              <Button
                variant="secondary"
                size="sm"
                className="model-info-manage-button"
                onClick={() => {
                  setInfoOpen(false);
                  onManage();
                }}
              >
                <Icon name="sliders" size="sm" />
                <span>{t("chat.model.settings")}</span>
              </Button>
            </div>
          ) : null}
        </Popover>
      ) : null}
    </div>
  );
}
