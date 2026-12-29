import { useEffect, useRef, useState } from "react";

import { useFormSubmit, type useAction } from "../../hooks/use-action.js";
import { useLoaded } from "../../hooks/use-loaded.js";
import { useSetting } from "../../hooks/use-setting.js";
import { hostOf } from "../../lib/format.js";
import { translateNow, useT } from "../../lib/i18n.js";
import type { Outcome } from "../../lib/ipc.js";
import { Confirm } from "../../ui/Confirm.js";
import { Details } from "../../ui/Details.js";
import { Field } from "../../ui/Field.js";
import { Modal } from "../../ui/Modal.js";
import { PageHead, PageNote } from "../../ui/Parts.js";
import { Select } from "../../ui/Select.js";
import { SettingGroup } from "../../ui/SettingGroup.js";
import { ActionRow, SwitchRow, TextRow, ValueRow } from "../../ui/SettingRow.js";
import { useWorkspace } from "../shell/Workspace.js";
import { andList } from "../apps/model.js";
import { SETTINGS_BOUNDS } from "./common.js";
import { credentialActions } from "./credentials-api.js";
import { FormActions, FormFailure } from "./FormParts.js";
import { isSignIn, keyNames } from "./key-words.js";
import { KeyDialog } from "./KeyRow.js";
import { modelWrite, parseFirstByteTimeout, rebindModel, updateFirstByteTimeout } from "./model-setup.js";
import { lifecycleNotice, modelActions, type BrowsedModel, type ConnectionSummary, type ModelsData } from "./models-api.js";
import { VideoModels, type VideoDisclosure } from "./VideoModels.js";

/** What a provider offers, in a few words, and what is wrong with it. */
export function providerModels(
  connection: ConnectionSummary,
  data: ModelsData,
): { readonly models: readonly BrowsedModel[]; readonly failure: string | undefined; readonly notes: readonly string[] } {
  const models = data.models.filter(({ connectionId }) => connectionId === connection.connectionId);
  const failure = data.failures.find(({ connectionId }) => connectionId === connection.connectionId)?.message;
  const warning = models.filter((model) => {
    const notice = lifecycleNotice(model);
    return notice !== undefined && notice.level !== "info";
  }).length;
  return {
    models,
    failure,
    notes: [
      ...(models.some(({ stale }) => stale) ? [translateNow("settings.modelsPage.stale")] : []),
      ...(warning > 0 ? [translateNow("settings.modelsPage.warningCount", { count: warning })] : []),
    ],
  };
}

/** What a row of a connection's page changes of it. */
type Changed = Partial<Pick<ConnectionSummary, "credentialRef" | "localOnly">> & {
  readonly streamFirstByteSeconds?: number | undefined;
};
type Write = (change: Changed, write: (now: ConnectionSummary) => Promise<Outcome<unknown>>) => Promise<Outcome<unknown>>;

/**
 * The changes of one connection, one after another. Saving its wait or whether it is local sends the whole connection,
 * so each is made of what the ones before it left, which the page may not have read again yet.
 */
function useConnectionWrites(connection: ConnectionSummary): Write {
  const read = useRef(connection);
  read.current = connection;
  const left = useRef<Changed>({});
  const last = useRef<Promise<unknown>>(Promise.resolve());
  useEffect(() => {
    // What has been read since is the owner's to say again.
    left.current = Object.fromEntries(
      Object.entries(left.current).filter(([field, value]) => connection[field as keyof Changed] !== value),
    );
  }, [connection]);
  return (change, write) => {
    const done = last.current.then(async () => {
      const outcome = await write({ ...read.current, ...left.current, ...change } as ConnectionSummary);
      if (outcome.ok) left.current = { ...left.current, ...change };
      return outcome;
    });
    last.current = done.catch(() => undefined);
    return done;
  };
}

/**
 * One provider's page: what it offers, which of its models are sent whole videos, and the connection itself. One that
 * a plugin manages is set up in Plugins.
 */
export function ProviderPage({
  connection,
  data,
  keyStored,
  videoOff,
  action: { busy, note, tone, run },
  onChanged,
  onKeyChanged,
  onGone,
}: {
  readonly connection: ConnectionSummary;
  readonly data: ModelsData;
  /** Whether its key is stored; `undefined` until the owner has said. */
  readonly keyStored: boolean | undefined;
  /** Nothing reads a video: its switches are not shown. */
  readonly videoOff: boolean;
  readonly action: Pick<ReturnType<typeof useAction>, "busy" | "note" | "tone" | "run">;
  readonly onChanged: () => void;
  /** A key was stored, or another one is used. */
  readonly onKeyChanged: () => void;
  /** It was removed. */
  readonly onGone: () => void;
}) {
  const t = useT();
  const { client } = useWorkspace();
  const { connectionId, label } = connection;
  const [disclosing, setDisclosing] = useState<VideoDisclosure>();
  const [removing, setRemoving] = useState(false);
  const { models, failure, notes } = providerModels(connection, data);
  const managed = connection.providerBinding;
  const write = useConnectionWrites(connection);
  return (
    <>
      <PageHead className="settings-head" title={label} description={hostOf(connection.baseUrl)} />
      <PageNote tone={tone} note={note} />
      <SettingGroup title={t("settings.modelsPage.title")}>
        <ActionRow
          label={
            models.length === 0 ? t("settings.modelsPage.noneDiscovered") : t("settings.modelsPage.modelCount", { count: models.length })
          }
          help={[...notes, t("settings.connection.offers")].join(" · ")}
          error={failure}
          busy={busy !== undefined}
          deeds={[
            {
              label: busy === `discover:${connectionId}` ? t("settings.modelsPage.discovering") : t("settings.modelsPage.rediscover"),
              name: t("settings.modelsPage.rediscoverLabel", { connection: label }),
              onPress: () => void run(`discover:${connectionId}`, () => modelActions.discover(client, connectionId)),
            },
          ]}
        />
      </SettingGroup>
      {videoOff ? null : (
        <VideoModels
          connection={connection}
          models={models}
          busy={busy}
          onAsk={setDisclosing}
          onChanged={onChanged}
          onProbe={(model) => void run(`probe-video:${connectionId}:${model}`, () => modelActions.probeVideo(client, connectionId, model))}
        />
      )}
      <SettingGroup title={t("settings.connection.details")}>
        <ValueRow label={t("settings.connection.endpoint")} value={<code>{connection.baseUrl}</code>} />
        {managed !== undefined ? (
          <ValueRow
            label={t("settings.connection.managedBy")}
            help={t("settings.connection.managed")}
            details={
              <Details of={t("settings.connection.managedBy")}>
                <p>
                  <code>{managed.instanceId}</code>
                </p>
              </Details>
            }
          />
        ) : (
          <>
            <ProviderKeyRow
              connection={connection}
              data={data}
              stored={keyStored}
              action={{ busy, run }}
              write={write}
              onChanged={onKeyChanged}
            />
            <LocalOnlyRow connection={connection} write={write} onChanged={onChanged} />
            <WaitRow connection={connection} write={write} onChanged={onChanged} />
            <ActionRow
              label={t("settings.connection.remove")}
              busy={busy !== undefined}
              deeds={[
                {
                  label: t("settings.connection.removeOpen"),
                  name: t("settings.connection.remove"),
                  asks: true,
                  danger: true,
                  onPress: () => setRemoving(true),
                },
              ]}
            />
          </>
        )}
      </SettingGroup>
      {disclosing === undefined ? null : (
        <Confirm
          title={t("settings.modelsPage.videoTitle", { model: disclosing.model })}
          message={disclosing.disclosure}
          action={t("settings.modelsPage.turnOn")}
          grave={false}
          onClose={() => setDisclosing(undefined)}
          onConfirm={() =>
            run(`video:${connectionId}:${disclosing.model}`, () =>
              modelActions.setVideo(client, connectionId, disclosing.model, true, true),
            )
          }
        />
      )}
      {removing ? (
        <Confirm
          title={t("settings.connection.removeTitle", { label })}
          message={t("settings.connection.removeQuestion")}
          action={t("settings.connection.remove")}
          onClose={() => setRemoving(false)}
          onConfirm={() =>
            run(`remove:${connectionId}`, async () => {
              const gone = await modelWrite(
                client,
                { action: "remove", connectionId },
                translateNow("settings.connection.removed", { label }),
              );
              if (gone.ok) onGone();
              return gone;
            })
          }
        />
      ) : null}
    </>
  );
}

/** Its key: replaced in a dialog, or another stored one used in its place. */
function ProviderKeyRow({
  connection,
  data,
  stored,
  action: { busy, run },
  write,
  onChanged,
}: {
  readonly connection: ConnectionSummary;
  readonly data: ModelsData;
  readonly stored: boolean | undefined;
  readonly action: Pick<ReturnType<typeof useAction>, "busy" | "run">;
  readonly write: Write;
  readonly onChanged: () => void;
}) {
  const t = useT();
  const { client } = useWorkspace();
  const [open, setOpen] = useState<"key" | "other">();
  const close = (): void => setOpen(undefined);
  const { connectionId, credentialRef, label, localOnly } = connection;
  const sharing = data.connections.filter((other) => other.connectionId !== connectionId && other.credentialRef === credentialRef);
  /** Binds it, and says on the page how that went; the dialog says a refusal itself. */
  const bind = async (reference: string, key: string): Promise<Outcome<unknown>> => {
    const bound = await write({ credentialRef: reference }, () => rebindModel(client, connectionId, reference, key));
    // Stored, it is there even where the connection would not take it.
    onChanged();
    if (bound.ok) await run(`key:${connectionId}`, () => Promise.resolve({ ok: true, value: translateNow("settings.setup.saved") }));
    return bound;
  };
  // A server at home that takes no key has a stand-in stored for it: that is no key to speak of.
  const known = stored === true && !localOnly;
  return (
    <>
      <ActionRow
        label={t("settings.connection.apiKey")}
        help={localOnly ? t("settings.connection.localKeyHint") : t("settings.connection.keyHelp", { label })}
        state={known ? t("settings.key.stored") : undefined}
        busy={busy !== undefined}
        deeds={[{ label: t(known ? "settings.key.replace" : "settings.key.add"), asks: true, onPress: () => setOpen("key") }]}
        more={[{ label: t("settings.connection.otherKey"), onSelect: () => setOpen("other") }]}
        details={
          <Details of={t("settings.connection.apiKey")}>
            <p>
              {t("settings.connection.storedAs")} <code>{credentialRef}</code>
            </p>
          </Details>
        }
      />
      {open === "key" ? (
        <KeyDialog
          label={t("settings.connection.newKeyLabel", { label })}
          about={
            sharing.length === 0
              ? undefined
              : t("settings.connection.keyShared", { count: sharing.length, names: andList(sharing.map((other) => other.label)) })
          }
          reference={credentialRef}
          store={(key) => bind(credentialRef, key)}
          onClose={close}
          onStored={() => undefined}
        />
      ) : null}
      {open === "other" ? <OtherKeyDialog connection={connection} onBind={(reference) => bind(reference, "")} onClose={close} /> : null}
    </>
  );
}

/** Asks which stored key a connection is to use: one of those there are, by name, or any by its reference. */
function OtherKeyDialog({
  connection: { credentialRef, label },
  onBind,
  onClose,
}: {
  readonly connection: ConnectionSummary;
  readonly onBind: (reference: string) => Promise<Outcome<unknown>>;
  readonly onClose: () => void;
}) {
  const t = useT();
  const { client } = useWorkspace();
  const keys = useLoaded(() => credentialActions.list(client, { uses: true })).data;
  // Its own is not another one, and a sign-in is no key to hand to a server.
  const stored = [...keyNames(t, keys?.credentials ?? [], (reference) => keys?.uses?.[reference] ?? [])]
    .filter(([reference]) => reference !== credentialRef && !isSignIn(reference, keys?.uses?.[reference] ?? []))
    .sort(([, a], [, b]) => a.localeCompare(b));
  const [picked, setPicked] = useState("");
  const [typed, setTyped] = useState("");
  const reference = typed.trim() === "" ? picked : typed.trim();
  const changed = reference !== "" && reference !== credentialRef;
  const { saving, failure, submit } = useFormSubmit(
    changed,
    async () => {
      const bound = await onBind(reference);
      return bound.ok ? undefined : bound.message;
    },
    onClose,
  );
  return (
    <Modal title={t("settings.connection.otherKeyTitle", { label })} busy={saving} onClose={onClose}>
      <form
        className="form"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <Field label={t("settings.connection.storedKey")} hint={t("settings.connection.rebindHint")}>
          {(control) => (
            <Select
              {...control}
              aria-label={t("settings.connection.storedKey")}
              value={typed.trim() === "" ? picked : ""}
              onChange={(event) => {
                setPicked(event.target.value);
                setTyped("");
              }}
            >
              <option value="">{t("settings.connection.chooseKey")}</option>
              {stored.map(([one, name]) => (
                <option key={one} value={one}>
                  {name}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Details of={t("settings.connection.storedKey")}>
          <Field label={t("settings.connection.credentialLabel", { label })}>
            <input
              value={typed}
              maxLength={SETTINGS_BOUNDS.reference}
              autoComplete="off"
              onChange={(event) => setTyped(event.target.value)}
            />
          </Field>
        </Details>
        <FormFailure message={failure} />
        <FormActions
          saving={saving}
          disabled={saving || !changed}
          cancelDisabled={saving}
          label={t("settings.action.save")}
          onCancel={onClose}
        />
      </form>
    </Modal>
  );
}

const waitOf = ({ streamFirstByteSeconds: seconds }: ConnectionSummary): string => (seconds === undefined ? "" : String(seconds));

interface ConnectionRow {
  readonly connection: ConnectionSummary;
  readonly write: Write;
  readonly onChanged: () => void;
}

/** Whether chats on it stay on this network, as `tavi models add --local-only` sets it. */
function LocalOnlyRow({ connection, write, onChanged }: ConnectionRow) {
  const t = useT();
  const { client } = useWorkspace();
  const setting = useSetting(connection.localOnly, async (next) => {
    const saved = await write({ localOnly: next }, (now) => updateFirstByteTimeout(client, now, waitOf(now)));
    if (saved.ok) onChanged();
    return saved;
  });
  return <SwitchRow label={t("settings.connection.localOnlyName")} help={t("settings.connection.localOnlyHelp")} setting={setting} />;
}

function WaitRow({ connection, write, onChanged }: ConnectionRow) {
  const t = useT();
  const { client } = useWorkspace();
  const setting = useSetting(waitOf(connection), async (next) => {
    const parsed = parseFirstByteTimeout(next);
    const saved = await write({ streamFirstByteSeconds: parsed.ok ? parsed.value : undefined }, (now) =>
      updateFirstByteTimeout(client, now, next),
    );
    if (saved.ok) onChanged();
    return saved;
  });
  return (
    <TextRow
      label={t("settings.connection.firstByteTimeout")}
      help={t("settings.connection.firstByteTimeoutPlaceholder")}
      setting={setting}
      inputMode="numeric"
      valid={(typed) => parseFirstByteTimeout(typed).ok}
    />
  );
}
