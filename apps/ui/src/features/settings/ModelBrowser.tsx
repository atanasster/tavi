import { isOllamaBaseUrl, RHUMB_CREDENTIAL_REF, servedByOwnBindingOnly } from "@tavi/contracts";
import { useState } from "react";

import { hostOf } from "../../lib/format.js";
import { translateNow, useT } from "../../lib/i18n.js";
import type { UiKey } from "../../locales/en.js";
import { modelWrite } from "./model-setup.js";
import {
  describeTarget,
  loadModels,
  modelActions,
  roleRows,
  type ModelRole,
  type ModelsData,
  type TargetRef,
  rolesLifecycleNotices,
} from "./models-api.js";
import { loadVideoStatus, type VideoStatus } from "./video-api.js";
import { workspaceSettingsActions } from "./workspace-api.js";
import type { Outcome } from "../../lib/ipc.js";
import { Failure, LoadState, Notice, PageHead, PageNote } from "../../ui/Parts.js";
import { Confirm } from "../../ui/Confirm.js";
import { AddConnectionModal } from "./ConnectionSetup.js";
import { KeyRow } from "./KeyRow.js";
import { ProviderPage, providerModels } from "./ProviderPage.js";
import { CommandDetails } from "./CommandDetails.js";
import { SettingsLink, SettingsUp, type OpenSettings } from "./SettingsLink.js";
import { VideoAnalyzerStatus } from "./VideoModels.js";
import { credentialActions } from "./credentials-api.js";
import {
  modelRoleName,
  modelRoleWord,
  previewReplace,
  replaceModel,
  replacementChoices,
  replacementLines,
  RHUMB_SIGN_UP_URL,
  syncLifecycle,
  type ModelRef,
  type ModelReplacements,
} from "./lifecycle-api.js";
import { TargetName, TargetPicker } from "./TargetPicker.js";
import { useAction } from "../../hooks/use-action.js";
import { useLoaded } from "../../hooks/use-loaded.js";
import { useSetting } from "../../hooks/use-setting.js";
import { useSaveSetting, type HeldSettings } from "./use-workspace-settings.js";
import { EmptyState } from "../../ui/Empty.js";
import { Button } from "../../ui/Button.js";
import { SettingGroup } from "../../ui/SettingGroup.js";
import { ActionRow, SwitchRow, type RowDeed } from "../../ui/SettingRow.js";
import { withParts } from "../../ui/with-parts.js";
import { useWorkspace } from "../shell/Workspace.js";

/** What each role is for, in the words the table shows under its name. */
const ROLE_PURPOSE: Readonly<Record<ModelRole, UiKey>> = {
  main: "settings.modelsPage.purpose.main",
  extraction: "settings.modelsPage.purpose.extraction",
  compaction: "settings.modelsPage.purpose.compaction",
  fast: "settings.modelsPage.purpose.fast",
  embedding: "settings.modelsPage.purpose.embedding",
  vision: "settings.modelsPage.purpose.vision",
};

/** Which picker is open: the workspace default, or one role. */
type Picking = { readonly slot: "default"; readonly connectionId?: string } | { readonly slot: "role"; readonly role: ModelRole };

/**
 * The Models page, roles first: what the workspace default and each of the
 * five roles run, each changed through one searchable picker; then the
 * connections the models come from, each with a page of its own (`ProviderPage`).
 * Adding a connection is a dialog that ends by asking for a default model when
 * the workspace has none.
 */
export function ModelBrowser({
  providerId,
  onOpen = () => undefined,
}: {
  /** The provider whose page this is; the list of them all when absent. */
  readonly providerId?: string | undefined;
  readonly onOpen?: OpenSettings;
}) {
  const t = useT();
  const { workspaceId } = useWorkspace();
  const { client } = useWorkspace();
  const { data, error, loading, reload } = useLoaded(() => loadModels(client, workspaceId, { replacements: true }));
  // With `tavi.video` off nothing reads a video: its switches and analysers are not shown.
  const settings = useLoaded(() => workspaceSettingsActions.load(client, workspaceId));
  const videoOff = settings.data?.disabledPlugins?.includes("tavi.video") === true;
  // Whether a Rhumb key is stored: the references only, never a value.
  const credentials = useLoaded(() => credentialActions.list(client));
  // An owner that answers no list (an older one) shows no card.
  const listed = credentials.data?.credentials;
  const rhumbStored = Array.isArray(listed) ? listed.includes(RHUMB_CREDENTIAL_REF) : undefined;
  const action = useAction(reload);
  const { busy, tone, clear } = action;
  /** The page a note is about: it is shown there only, also when its work ended after the reader went on. */
  const [saidOn, setSaidOn] = useState(providerId);
  const note = saidOn === providerId ? action.note : undefined;
  const run: typeof action.run = (...work) => {
    setSaidOn(providerId);
    return action.run(...work);
  };
  const say: typeof action.say = (words) => {
    setSaidOn(providerId);
    action.say(words);
  };
  const [adding, setAdding] = useState(false);
  const [picking, setPicking] = useState<Picking | undefined>();
  /** A replacement whose uses are listed, waiting on a yes. */
  const [replacing, setReplacing] = useState<
    { readonly from: ModelRef; readonly to: ModelRef; readonly uses: readonly string[]; readonly unread: readonly string[] } | undefined
  >();
  /** Lists what moving `from` to `to` changes, then asks; nothing moves before the yes, and a read reloads nothing. */
  const askReplace = (from: ModelRef, to: ModelRef): void =>
    void run(
      `replace:${from.connectionId}/${from.model}`,
      async () => {
        const preview = await previewReplace(client, from, to);
        if (!preview.ok) return preview;
        const { uses, unread } = preview.value;
        // Nothing to move: said on the page, with no dialog that could only cancel.
        if (uses.length === 0)
          return unread.length === 0
            ? { ok: true, value: translateNow("settings.modelsPage.notUsed", { model: `${from.connectionId}/${from.model}` }) }
            : {
                ok: false,
                message: translateNow("settings.modelsPage.usesUnread", {
                  model: `${from.connectionId}/${from.model}`,
                  sources: unread.join("; "),
                }),
              };
        setReplacing({ from, to, uses, unread });
        return { ok: true, value: undefined };
      },
      { reload: false },
    );
  const [video, setVideo] = useState<{ readonly status?: VideoStatus; readonly loading: boolean; readonly error?: string }>({
    loading: false,
  });
  const checkVideo = (): void => {
    setVideo((current) => ({ ...current, loading: true }));
    void loadVideoStatus(client).then((outcome) =>
      setVideo(outcome.ok ? { status: outcome.value, loading: false } : { loading: false, error: outcome.message }),
    );
  };
  const act = (key: string, work: () => Promise<Outcome<string | undefined>>): void => void run(key, work);
  /** A dialog's write went through: say so on the page and read the models again. */
  const settle = (message: string | undefined): void => {
    say(message ?? translateNow("settings.setup.saved"));
    reload();
  };
  const saveThen = async (work: Promise<Outcome<string | undefined>>): Promise<Outcome<string | undefined>> => {
    const outcome = await work;
    if (outcome.ok) settle(outcome.value);
    return outcome;
  };

  /** Another page of these: what was said on this one stays here. */
  const open: OpenSettings = (...to) => {
    clear();
    onOpen(...to);
  };
  if (providerId !== undefined) {
    const connection = data?.connections.find(({ connectionId }) => connectionId === providerId);
    return (
      <section className="settings settings-column">
        <SettingsUp to={["models"]} label={t("settings.modelsPage.title")} onOpen={open} />
        <LoadState error={error} reload={reload} loading={loading && data === undefined} />
        {data === undefined ? null : connection === undefined ? (
          <Notice>{t("settings.connection.gone")}</Notice>
        ) : (
          <ProviderPage
            key={providerId}
            connection={connection}
            data={data}
            keyStored={Array.isArray(listed) ? listed.includes(connection.credentialRef) : undefined}
            videoOff={videoOff}
            action={{ busy, note, tone, run }}
            onChanged={reload}
            onKeyChanged={credentials.reload}
            onGone={() => {
              // That it was removed is said on the list.
              setSaidOn(undefined);
              onOpen("models");
            }}
          />
        )}
      </section>
    );
  }

  const hasConnections = data !== undefined && data.connections.length > 0;
  return (
    <section className="settings settings-column">
      <PageHead className="settings-head" title={t("settings.modelsPage.title")} description={t("settings.modelsPage.description")}>
        {hasConnections ? (
          <Button variant="primary" disabled={busy !== undefined} onClick={() => setAdding(true)}>
            {t("settings.modelsPage.addConnection")}
          </Button>
        ) : null}
      </PageHead>
      <PageNote tone={tone} note={note} />
      <LoadState error={error} reload={reload} loading={loading && data === undefined}>
        {(data?.failures ?? []).map((failure) => (
          <Failure key={failure.connectionId} alert={false}>
            {t("settings.modelsPage.failure", { connection: failure.connectionId, message: failure.message })}
          </Failure>
        ))}
      </LoadState>

      {data !== undefined && !hasConnections ? (
        <EmptyState title={t("settings.modelsPage.emptyTitle")}>
          <p>{t("settings.modelsPage.emptyBody")}</p>
          <Button variant="primary" onClick={() => setAdding(true)}>
            {t("settings.modelsPage.addConnection")}
          </Button>
        </EmptyState>
      ) : null}

      {data !== undefined && hasConnections ? (
        <>
          <LifecycleBanner data={data} busy={busy !== undefined} onReplace={askReplace} />
          <Jobs data={data} busy={busy !== undefined} onPick={setPicking} />
          <SettingGroup title={t("settings.modelsPage.connections")} list>
            {data.connections.map((connection) => {
              const { models, failure, notes } = providerModels(connection, data);
              return (
                <SettingsLink
                  key={connection.connectionId}
                  to={["models", connection.connectionId]}
                  onOpen={open}
                  label={connection.label}
                  help={[
                    hostOf(connection.baseUrl),
                    ...(connection.localOnly ? [t("settings.badge.local")] : []),
                    ...(connection.providerBinding === undefined ? [] : [t("settings.badge.plugin")]),
                    ...notes,
                  ].join(" · ")}
                  value={
                    failure === undefined && models.length > 0 ? (
                      t("settings.modelsPage.modelCount", { count: models.length })
                    ) : (
                      <span className="badge badge-warning">
                        {t(failure === undefined ? "settings.modelsPage.noneDiscovered" : "settings.modelsPage.unreadable")}
                      </span>
                    )
                  }
                />
              );
            })}
          </SettingGroup>
          {settings.data?.effective.ollamaThinking === undefined ||
          !data.connections.some((connection) => isOllamaBaseUrl(connection.baseUrl)) ? null : (
            <OllamaThinking answer={settings.data} reload={settings.reload} replace={settings.replace} />
          )}
          {videoOff ? null : <VideoAnalyzerStatus status={video.status} loading={video.loading} error={video.error} onCheck={checkVideo} />}
          {/* Rhumb's catalog covers cloud models only: an all-local setup has nothing for it to check (SER8 UI-21). */}
          {rhumbStored === undefined || data.connections.every((connection) => connection.localOnly) ? null : (
            <SettingGroup title={t("settings.rhumb.title")} list>
              <KeyRow
                label={t("settings.rhumb.key")}
                help={
                  rhumbStored
                    ? t("settings.rhumb.stored")
                    : withParts(t("settings.rhumb.pitch"), {
                        rhumb: (
                          <a href={RHUMB_SIGN_UP_URL} target="_blank" rel="noreferrer">
                            Rhumb
                          </a>
                        ),
                      })
                }
                reference={RHUMB_CREDENTIAL_REF}
                stored={rhumbStored}
                onChanged={credentials.reload}
              />
              {rhumbStored ? (
                <ActionRow
                  label={t("settings.rhumb.inUse")}
                  busy={busy !== undefined}
                  deeds={[
                    {
                      label: t(busy === "lifecycle-sync" ? "settings.rhumb.checking" : "settings.rhumb.check"),
                      onPress: () => act("lifecycle-sync", () => syncLifecycle(client)),
                    },
                  ]}
                />
              ) : null}
            </SettingGroup>
          )}
        </>
      ) : null}

      {replacing !== undefined ? (
        <Confirm
          title={t("settings.modelsPage.replaceTitle", { from: replacing.from.model, to: replacing.to.model })}
          message={t("settings.modelsPage.replaceMessage", { to: `${replacing.to.connectionId}/${replacing.to.model}` })}
          action={t("settings.modelsPage.replaceAction")}
          onClose={() => setReplacing(undefined)}
          onConfirm={async () => {
            const { from, to } = replacing;
            await run(`replace:${from.connectionId}/${from.model}`, () => replaceModel(client, from, to));
          }}
        >
          <ul className="replace-uses">
            {replacing.uses.map((use) => (
              <li key={use}>{use}</li>
            ))}
          </ul>
          {replacing.unread.length === 0 ? null : (
            <Notice>{t("settings.modelsPage.notRead", { sources: replacing.unread.join("; ") })}</Notice>
          )}
        </Confirm>
      ) : null}

      {adding ? (
        <AddConnectionModal
          taken={(data?.connections ?? []).map((connection) => connection.connectionId)}
          onClose={() => setAdding(false)}
          onAdded={(connectionId, message) => {
            setAdding(false);
            settle(message);
            // A first connection leaves the workspace without a default: ask for one now.
            if (data?.roles.workspaceDefault == null) setPicking({ slot: "default", connectionId });
          }}
        />
      ) : null}
      {picking !== undefined && data !== undefined ? (
        <RolePicker
          picking={picking}
          data={data}
          // Until the reload brings the just-added connection, its models are still on their way.
          loading={
            loading ||
            (picking.slot === "default" &&
              picking.connectionId !== undefined &&
              !data.connections.some((connection) => connection.connectionId === picking.connectionId))
          }
          onTest={(target) => modelActions.test(client, target.connectionId, target.model ?? "")}
          onSave={(primary, fallback) =>
            saveThen(
              picking.slot === "default"
                ? modelActions.setDefault(client, workspaceId, primary.connectionId, primary.model ?? "")
                : modelWrite(client, {
                    action: "set-role",
                    workspaceId,
                    role: picking.role,
                    connectionId: primary.connectionId,
                    model: primary.model,
                    fallback: fallback.map((entry) => ({ connectionId: entry.connectionId, model: entry.model ?? "" })),
                  }),
            )
          }
          onNone={() =>
            saveThen(
              modelWrite(client, {
                workspaceId,
                ...(picking.slot === "default" ? { action: "clear-default" } : { action: "clear-role", role: picking.role }),
              }),
            )
          }
          onClose={() => setPicking(undefined)}
        />
      ) : null}
    </section>
  );
}

/** Whether a chat's model on Ollama thinks before it answers (`models.ollamaThinking`): shown where a connection is one. */
function OllamaThinking(held: HeldSettings) {
  const t = useT();
  const save = useSaveSetting(held);
  const thinks = useSetting(held.answer.effective.ollamaThinking === true, (on) => save("ollamaThinking", on ? "on" : undefined));
  const label = t("settings.modelsPage.ollamaThinking");
  return (
    <SettingGroup title="Ollama">
      <SwitchRow
        label={label}
        help={t(thinks.value ? "settings.modelsPage.ollamaThinkingOn" : "settings.modelsPage.ollamaThinkingOff")}
        setting={thinks}
        details={<CommandDetails of={label} command="tavi config set models.ollamaThinking on" />}
      />
    </SettingGroup>
  );
}

/** The picker, titled and seeded for the slot it changes. */
function RolePicker({
  picking,
  data,
  loading,
  onTest,
  onSave,
  onNone,
  onClose,
}: {
  readonly picking: Picking;
  readonly data: ModelsData;
  readonly loading: boolean;
  readonly onTest: (target: TargetRef) => Promise<Outcome<string | undefined>>;
  readonly onSave: (primary: TargetRef, fallback: readonly TargetRef[]) => Promise<Outcome<string | undefined>>;
  /** Takes the slot's own model away. */
  readonly onNone: () => Promise<Outcome<string | undefined>>;
  readonly onClose: () => void;
}) {
  const t = useT();
  if (picking.slot === "default") {
    return (
      <TargetPicker
        title={t("settings.modelsPage.defaultTitle")}
        intro={t("settings.modelsPage.defaultIntro")}
        data={data}
        loading={loading}
        initial={{ primary: data.roles.workspaceDefault?.target, fallback: [] }}
        {...(picking.connectionId === undefined ? {} : { initialConnection: picking.connectionId })}
        allowFallbacks={false}
        // With no default yet there is nothing to take away: the dialog is there to choose one.
        {...(data.roles.workspaceDefault === null ? {} : { none: { label: t("settings.picker.noModel"), onChoose: onNone } })}
        onTest={onTest}
        onSave={onSave}
        onClose={onClose}
      />
    );
  }
  const binding = data.roles.roles?.find((row) => row.role === picking.role);
  return (
    <TargetPicker
      title={t("settings.modelsPage.roleTitle", { role: modelRoleWord(picking.role) })}
      intro={t("settings.modelsPage.roleIntro", { purpose: t(ROLE_PURPOSE[picking.role]) })}
      data={data}
      loading={loading}
      initial={{ primary: binding?.target, fallback: binding?.fallback ?? [] }}
      // Embedding and vision never fall back to the default: without a model of their own they have none.
      none={{
        label: t(servedByOwnBindingOnly(picking.role) ? "settings.picker.noModel" : "settings.picker.useDefault"),
        onChoose: onNone,
      }}
      // Embeddings are never failed over: vectors from two models cannot be compared.
      allowFallbacks={picking.role !== "embedding"}
      // The vision role describes pictures for a chat that cannot see them: only a model that reads images serves it.
      purpose={picking.role === "embedding" ? "embedding" : picking.role === "vision" ? "vision" : "chat"}
      onTest={onTest}
      onSave={onSave}
      onClose={onClose}
    />
  );
}

/** A model with where it runs: a fallback may be on another connection than the model it stands in for. */
const withConnection = ({ name, connection }: ReturnType<typeof describeTarget>): string => `${name} (${connection})`;

/** The default, then every role: what it runs, where that comes from, and a way to change it. */
function Jobs({ data, busy, onPick }: { readonly data: ModelsData; readonly busy: boolean; readonly onPick: (picking: Picking) => void }) {
  const t = useT();
  const set = data.roles.workspaceDefault?.target;
  const change = (what: string, picking: Picking): RowDeed => ({
    label: t("settings.device.change"),
    name: t("settings.device.changeWhat", { what }),
    asks: true,
    onPress: () => onPick(picking),
  });
  const notSet = <span className="badge badge-warning">{t("settings.modelsPage.notSet")}</span>;
  return (
    <SettingGroup title={t("settings.modelsPage.roles")}>
      <ActionRow
        label={t("settings.modelsPage.default")}
        help={t("settings.modelsPage.defaultPurpose")}
        state={set === undefined ? notSet : <TargetName target={set} data={data} />}
        busy={busy}
        deeds={[change(t("settings.modelsPage.defaultTitle"), { slot: "default" })]}
      />
      {roleRows(data.roles).map(({ role, source, target, fallback, problem }) => {
        // An unbound embedding or vision role is a choice, not a gap: its line says what happens without one.
        const own = servedByOwnBindingOnly(role);
        const more =
          source === "unset" && own
            ? t(role === "embedding" ? "settings.modelsPage.embeddingUnset" : "settings.modelsPage.visionUnset")
            : fallback.length > 0
              ? t("settings.modelsPage.ifItFails", {
                  names: fallback.map((entry) => withConnection(describeTarget(entry, data))).join(", "),
                })
              : undefined;
        return (
          <ActionRow
            key={role}
            label={modelRoleName(role)}
            help={[t(ROLE_PURPOSE[role]), more].filter(Boolean).join(" · ")}
            state={
              target === undefined ? (
                own ? (
                  t("settings.modelsPage.notSet")
                ) : (
                  notSet
                )
              ) : source === "default" ? (
                t("settings.modelsPage.usesDefault", { name: describeTarget(target, data).name })
              ) : (
                <TargetName target={target} data={data} />
              )
            }
            error={source === "unset" ? undefined : problem}
            busy={busy}
            deeds={[change(t("settings.modelsPage.roleTitle", { role: modelRoleWord(role) }), { slot: "role", role })]}
          />
        );
      })}
    </SettingGroup>
  );
}

/**
 * The models in use (the default, the running target, the roles and their
 * fallbacks) that are retired, redirected or retiring soon, from the last
 * lifecycle sync: said above the roles, since Tavi never changes a model for
 * you. Nothing shows when none is.
 */
function LifecycleBanner({
  data,
  busy,
  onReplace,
}: {
  readonly data: ModelsData;
  readonly busy: boolean;
  readonly onReplace: (from: ModelRef, to: ModelRef) => void;
}) {
  const t = useT();
  const notices = rolesLifecycleNotices(data);
  if (notices.length === 0) return null;
  const retired = notices.some(({ notice }) => notice.level === "error");
  const Line = retired ? Failure : Notice;
  // A named section, not a live region: it is there when the page opens, and says nothing new while it stays.
  return (
    <section className="lifecycle-banner" aria-labelledby="lifecycle-banner-title">
      <h2 id="lifecycle-banner-title" className="visually-hidden">
        {t("settings.modelsPage.bannerTitle")}
      </h2>
      <Line {...(retired ? { alert: false } : {})}>
        {retired ? t("settings.modelsPage.bannerRetired") : t("settings.modelsPage.bannerRetiring")}
      </Line>
      <ul className="list-reset">
        {notices.map(({ target, notice, replacements }) => {
          const lines = replacementLines(replacements);
          return (
            <li key={target}>
              <strong>{target}</strong> {notice.text}
              {lines.length === 0 ? null : (
                <ul className="lifecycle-replacements">
                  {lines.map((line) => (
                    <li key={line}>{line}</li>
                  ))}
                </ul>
              )}
              <ReplaceButtons target={target} replacements={replacements} busy={busy} onReplace={onReplace} />
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** One button per model that may take over, on the same connection, each saying what it was suggested for. */
function ReplaceButtons({
  target,
  replacements,
  busy,
  onReplace,
}: {
  readonly target: string;
  readonly replacements: ModelReplacements | undefined;
  readonly busy: boolean;
  readonly onReplace: (from: ModelRef, to: ModelRef) => void;
}) {
  const t = useT();
  const slash = target.indexOf("/");
  const from = { connectionId: target.slice(0, slash), model: target.slice(slash + 1) };
  const choices = replacementChoices(replacements, from.model);
  if (choices.length === 0) return null;
  return (
    <div className="lifecycle-replace-actions">
      {choices.map(({ model, why }) => (
        <Button
          key={model}
          variant="ghost"
          size="sm"
          disabled={busy}
          // The visible words first, then which model it replaces: a voice command matches what is shown.
          aria-label={t("settings.modelsPage.replaceWithLabel", { model, why, target })}
          onClick={() => onReplace(from, { connectionId: from.connectionId, model })}
        >
          {t("settings.modelsPage.replaceWith", { model, why })}
        </Button>
      ))}
    </div>
  );
}
