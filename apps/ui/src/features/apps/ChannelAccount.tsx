import { Details } from "../../ui/Details.js";
import { useEffect, useState } from "react";

import type { ChannelConnectionView, ChannelDescriptor, ChannelsDeleteAnswer, ChannelsRemovePreviewAnswer } from "@tavi/contracts";

import { translateCore, translateNow, useT } from "../../lib/i18n.js";
import type { Outcome } from "../../lib/ipc.js";
import { when } from "../../lib/time.js";
import { Command } from "../../ui/Command.js";
import { Confirm } from "../../ui/Confirm.js";
import { Empty } from "../../ui/Empty.js";
import { Modal } from "../../ui/Modal.js";
import { Failure } from "../../ui/Parts.js";
import { ActionRow, LinkRow } from "../../ui/SettingRow.js";
import { withParts } from "../../ui/with-parts.js";
import { ConnectionForm } from "../settings/ChannelConnectionForm.js";
import { TestSend } from "../settings/ChannelTestSend.js";
import { request, type Loaded } from "../settings/channels-api.js";
import { CommandDetails } from "../settings/CommandDetails.js";
import { SettingsLink, type OpenSettings } from "../settings/SettingsLink.js";
import { AppLink } from "../shell/AppLink.js";
import { appsPath } from "../shell/route.js";
import { useTimeZone, useWorkspace } from "../shell/Workspace.js";
import { andList } from "./model.js";

/**
 * A channel's part of its app's page: who can write to it, its rooms, its settings and a test message. All of it is
 * drawn from the channel's descriptor, so a channel a plugin adds has the same rows as the ones Tavi comes with.
 */

/** A connection with its channel, as the owner has them; the channel is absent once its plugin is gone. */
export interface ChannelAccountView {
  readonly connection: ChannelConnectionView;
  readonly descriptor: ChannelDescriptor | undefined;
  readonly data: Loaded;
}

/** The connection `accountId` is, of those read: a channel's account and its connection have one id. */
export function channelAccountOf(data: Loaded | undefined, accountId: string): ChannelAccountView | undefined {
  const connection = data?.list.connections.find((candidate) => candidate.connectionId === accountId);
  return data === undefined || connection === undefined
    ? undefined
    : { data, connection, descriptor: data.catalog.find((candidate) => candidate.providerId === connection.providerId) };
}

/** What of a connection is open over its app's page. */
export type ChannelDialog = "settings" | "test" | "remove";

export function ChannelRows({
  view: { connection, descriptor, data },
  appId,
  busy,
  onRooms,
  onDialog,
  onOpen,
}: {
  readonly view: ChannelAccountView;
  readonly appId: string;
  readonly busy: boolean;
  readonly onRooms: () => void;
  readonly onDialog: (dialog: ChannelDialog) => void;
  readonly onOpen: OpenSettings;
}) {
  const t = useT();
  const senders = data.people.filter((person) => person.connectionId === connection.connectionId);
  const names = [...new Map(senders.map((person) => [person.principalId, person.displayName ?? person.principalId])).values()];
  return (
    <>
      {data.peopleKnown ? (
        <SettingsLink
          to={["people"]}
          label={t("apps.channel.who")}
          help={names.length === 0 ? t("apps.channel.whoNobody") : andList(names)}
          value={names.length === 0 ? t("apps.channel.nobody") : t("apps.channel.people", { count: names.length })}
          onOpen={onOpen}
        />
      ) : null}
      {descriptor?.groups === undefined ? null : (
        <LinkRow
          label={t("apps.channel.rooms")}
          help={t("apps.channel.roomsHelp")}
          link={(className, children) => (
            <AppLink className={className} href={appsPath({ appId, rooms: true })} onFollow={onRooms}>
              {children}
            </AppLink>
          )}
        />
      )}
      {descriptor?.ingress === undefined || descriptor.ingress.length === 0 ? null : (
        <SettingsLink
          to={["apps", "incoming"]}
          label={translateCore("nav.apps.incoming")}
          help={t("apps.channel.incomingHelp")}
          value={data.list.ingress.publicUrl ?? t("apps.incoming.none")}
          onOpen={onOpen}
        />
      )}
      {descriptor === undefined ? null : (
        <ActionRow
          label={t("apps.channel.settings")}
          help={t("apps.channel.settingsHelp")}
          busy={busy}
          deeds={[
            {
              label: t("apps.channel.settingsOpen"),
              name: t("apps.channel.settingsOf", { label: connection.label }),
              asks: true,
              onPress: () => onDialog("settings"),
            },
          ]}
        />
      )}
      <ActionRow
        label={t("apps.channel.test")}
        help={t(connection.status.state === "running" ? "apps.channel.testHelp" : "apps.channel.testWaits")}
        busy={busy}
        deeds={[
          {
            label: t("apps.channel.testOpen"),
            asks: true,
            disabled: connection.status.state !== "running",
            onPress: () => onDialog("test"),
          },
        ]}
        details={<CommandDetails of={t("apps.channel.test")} command={`tavi channels test ${connection.connectionId} --to …`} />}
      />
    </>
  );
}

/** "Last message in 14:02 · last one out 14:05". */
export function useActivityWords(status: ChannelConnectionView["status"] | undefined): readonly string[] {
  const t = useT();
  const timeZone = useTimeZone();
  return [
    ...(status?.lastInboundAt === undefined ? [] : [t("apps.channel.lastIn", { at: when(status.lastInboundAt, timeZone) })]),
    ...(status?.lastSendAt === undefined ? [] : [t("apps.channel.lastOut", { at: when(status.lastSendAt, timeZone) })]),
  ];
}

/** The program's own words for what went wrong with a connection, for the Details of its fix. */
export function connectionTrouble(connection: ChannelConnectionView | undefined): string | undefined {
  if (connection === undefined) return undefined;
  const said = [connection.status.state === "running" ? undefined : connection.status.detail, connection.status.lastError];
  const words = [...new Set(said.filter((line) => line !== undefined && line !== ""))];
  return words.length === 0 ? undefined : words.join(" · ");
}

/** Turns a connection on or off and leaves the rest of it as it is. */
export function setConnectionEnabled(
  connection: ChannelConnectionView,
  enabled: boolean,
): Parameters<typeof request>[1] & { readonly action: "save" } {
  return {
    action: "save",
    workspaceId: connection.workspaceId,
    connectionId: connection.connectionId,
    providerId: connection.providerId,
    label: connection.label,
    enabled,
    settings: Object.fromEntries(
      Object.entries(connection.settings).filter(
        (entry): entry is [string, string | number | boolean] =>
          typeof entry[1] === "string" || typeof entry[1] === "number" || typeof entry[1] === "boolean",
      ),
    ),
  };
}

/** The open dialog of a connection. */
export function ChannelDialogs({
  view: { connection, descriptor, data },
  dialog,
  onClose,
  onSaved,
  onRemove,
  reload,
}: {
  readonly view: ChannelAccountView;
  readonly dialog: ChannelDialog;
  readonly onClose: () => void;
  readonly onSaved: (note: string) => void;
  /** Runs the removal the person confirmed. */
  readonly onRemove: (work: () => Promise<Outcome<string>>) => Promise<void>;
  readonly reload: () => void;
}) {
  const { client, workspaceId } = useWorkspace();
  switch (dialog) {
    case "settings":
      return descriptor === undefined ? null : (
        <ConnectionForm
          descriptor={descriptor}
          connection={connection}
          oauthClient={data.list.oauthClients[descriptor.providerId]}
          encrypted={data.list.credentialsEncrypted}
          onOAuthClientChanged={reload}
          onClose={onClose}
          onSaved={onSaved}
        />
      );
    case "test":
      return <TestSend connection={connection} descriptor={descriptor} onClose={onClose} />;
    case "remove":
      return (
        <RemoveConnection
          connection={connection}
          onClose={onClose}
          onConfirm={(purging) =>
            onRemove(async () => {
              const answer = await request<ChannelsDeleteAnswer>(client, {
                action: "delete",
                workspaceId,
                connectionId: connection.connectionId,
              });
              if (!answer.ok) return answer;
              const removed = translateNow(purging ? "settings.channelsPage.removedPurge" : "settings.channelsPage.removed", {
                label: connection.label,
              });
              // Its sign-in was deleted here only, its channel's plugin being gone: said, as the CLI says it.
              const { notRevoked } = answer.value;
              return {
                ok: true,
                value:
                  notRevoked === undefined
                    ? removed
                    : `${removed} ${translateNow("settings.channelsPage.notRevoked", { reason: notRevoked })}`,
              };
            })
          }
        />
      );
  }
}

/**
 * Removing a connection: on a channel that purges, what goes 24 hours
 * later, how to keep a copy of each conversation first, and the delivery
 * targets that go with it; on any other, that its history stays.
 */
function RemoveConnection({
  connection,
  onClose,
  onConfirm,
}: {
  connection: ChannelConnectionView;
  onClose: () => void;
  onConfirm: (purging: boolean) => Promise<void>;
}) {
  const t = useT();
  const { client, workspaceId } = useWorkspace();
  const [preview, setPreview] = useState<ChannelsRemovePreviewAnswer>();
  const [failure, setFailure] = useState<string>();
  useEffect(() => {
    void request<ChannelsRemovePreviewAnswer>(client, {
      action: "remove-preview",
      workspaceId,
      connectionId: connection.connectionId,
    }).then((answer) => {
      if (answer.ok) setPreview(answer.value);
      else setFailure(answer.message);
    });
  }, [client, workspaceId, connection.connectionId]);
  if (preview === undefined)
    return (
      <Modal title={t("settings.channelsPage.removeTitle")} onClose={onClose}>
        {failure === undefined ? <Empty>{t("settings.channelsPage.removeLoading")}</Empty> : <Failure message={failure} />}
      </Modal>
    );
  if (preview.retention !== "purge-on-remove")
    return (
      <Confirm
        title={t("settings.channelsPage.removeTitle")}
        message={t("settings.channelsPage.removeMessage", { label: connection.label })}
        action={t("settings.channelsPage.removeAction")}
        onClose={onClose}
        onConfirm={() => onConfirm(false)}
      />
    );
  const notes =
    preview.notes === undefined
      ? t("settings.channelsPage.erase.notesUnknown")
      : t("settings.channelsPage.erase.notes", { count: preview.notes });
  return (
    <Confirm
      title={t("settings.channelsPage.eraseTitle")}
      message={t("settings.channelsPage.eraseMessage", {
        label: connection.label,
        conversations: t("settings.channelsPage.erase.conversations", { count: preview.conversations }),
        messages: t("settings.channelsPage.erase.messages", { count: preview.messages }),
        files: t("settings.channelsPage.erase.files", { count: preview.files }),
        notes,
      })}
      action={t("settings.channelsPage.eraseAction")}
      onClose={onClose}
      onConfirm={() => onConfirm(true)}
    >
      {preview.tasks.length ? (
        <>
          <p className="settings-description">{t("settings.channelsPage.exportFirst")}</p>
          <Details of={connection.label}>
            <ul>
              {preview.tasks.map((taskId) => (
                <li key={taskId}>
                  <Command>{`tavi tasks history ${taskId} export`}</Command>
                </li>
              ))}
            </ul>
            {preview.moreTasks > 0 ? (
              <p>
                {withParts(t("settings.channelsPage.moreTasks", { count: String(preview.moreTasks) }), {
                  command: <Command>tavi tasks</Command>,
                })}
              </p>
            ) : null}
          </Details>
        </>
      ) : null}
      {preview.routineTargets.length || preview.heartbeats ? (
        <p className="settings-description">
          {preview.routineTargets.length && preview.heartbeats
            ? t("settings.channelsPage.targets.both", {
                routines: t("settings.channelsPage.targets.routines", {
                  count: preview.routineTargets.length,
                  names: preview.routineTargets.join(", "),
                }),
                heartbeats: t("settings.channelsPage.targets.heartbeats", { count: preview.heartbeats }),
              })
            : t("settings.channelsPage.targets.one", {
                targets: preview.routineTargets.length
                  ? t("settings.channelsPage.targets.routines", {
                      count: preview.routineTargets.length,
                      names: preview.routineTargets.join(", "),
                    })
                  : t("settings.channelsPage.targets.heartbeats", { count: preview.heartbeats }),
              })}
        </p>
      ) : null}
    </Confirm>
  );
}
