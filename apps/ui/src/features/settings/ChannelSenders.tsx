import { useState, type ReactNode } from "react";

import { actorWords } from "@tavi/contracts";

import type { useAction } from "../../hooks/use-action.js";
import { translateNow, useT } from "../../lib/i18n.js";
import { mapOutcome } from "../../lib/ipc.js";
import { Confirm } from "../../ui/Confirm.js";
import { Details } from "../../ui/Details.js";
import { ActionRow } from "../../ui/SettingRow.js";
import { useWorkspace } from "../shell/Workspace.js";
import { connectionName, PairDialog, type KnownPerson } from "./ChannelPeople.js";
import { request, type Loaded } from "./channels-api.js";
import { SettingsLink, type OpenSettings } from "./SettingsLink.js";

type Sender = Loaded["people"][number];

/**
 * Those who may write to Tavi on a channel, a row each: named by the channel on a person's own page (`by: "channel"`),
 * and by the person where all of them are listed.
 */
export function ChannelSenders({
  data,
  senders,
  by,
  icon,
  busy,
  run,
}: {
  readonly data: Loaded;
  readonly senders: readonly Sender[];
  readonly by: "channel" | "person";
  readonly icon?: (sender: Sender) => ReactNode;
  readonly busy: boolean;
  readonly run: ReturnType<typeof useAction>["run"];
}) {
  const t = useT();
  const { client, workspaceId } = useWorkspace();
  const [ending, setEnding] = useState<Sender>();
  const nameOf = (sender: Sender): string => sender.displayName ?? sender.principalId;
  return (
    <>
      {senders.map((sender) => {
        const channel = connectionName(data, sender.connectionId);
        const label = by === "channel" ? channel : nameOf(sender);
        const trust = sender.trustUnverified;
        const about = [
          ...(by === "person" ? [sender.principalId === data.me ? t("settings.people.youOn", { channel }) : channel] : []),
          ...(trust === undefined ? [] : [t("settings.people.trusts", { setBy: actorWords(trust.setBy) })]),
        ].join(". ");
        return (
          <ActionRow
            key={`${sender.connectionId}:${sender.externalSenderId}`}
            {...(icon === undefined ? {} : { icon: icon(sender) })}
            label={label}
            {...(about === "" ? {} : { help: about })}
            busy={busy}
            deeds={[
              {
                label: t("settings.people.unlink"),
                name: `${t("settings.people.unlink")}: ${nameOf(sender)}, ${channel}`,
                asks: true,
                onPress: () => setEnding(sender),
              },
            ]}
            more={
              trust === undefined
                ? []
                : [
                    {
                      label: t("settings.people.stopTrusting"),
                      onSelect: () =>
                        void run("untrust", async () =>
                          mapOutcome(
                            await request(client, {
                              action: "allow",
                              workspaceId,
                              connectionId: sender.connectionId,
                              sender: sender.externalSenderId,
                              principalId: sender.principalId,
                              trustUnverified: false,
                            }),
                            () => translateNow("settings.people.untrusted"),
                          ),
                        ),
                    },
                  ]
            }
            details={
              <Details of={label}>
                <p>{t("settings.people.knownAs", { channel, sender: sender.externalSenderId, id: sender.principalId })}</p>
              </Details>
            }
          />
        );
      })}
      {ending === undefined ? null : (
        <Confirm
          title={t("settings.people.unlinkTitle", { name: nameOf(ending), channel: connectionName(data, ending.connectionId) })}
          message={t("settings.people.unlinkAbout", { name: nameOf(ending) })}
          action={t("settings.people.unlink")}
          onClose={() => setEnding(undefined)}
          onConfirm={() =>
            run("unlink", async () =>
              mapOutcome(
                await request(client, {
                  action: "revoke",
                  workspaceId,
                  connectionId: ending.connectionId,
                  sender: ending.externalSenderId,
                }),
                () => translateNow("settings.people.unlinked", { name: nameOf(ending) }),
              ),
            )
          }
        />
      )}
    </>
  );
}

/** Lets somebody write to Tavi on a channel, by a code they send there; without a channel, where one is connected. */
export function PairRow({
  data,
  who,
  label,
  help,
  onAllowed,
  onOpen,
}: {
  readonly data: Loaded;
  /** Whose channel it is; absent, that is asked. */
  readonly who?: KnownPerson;
  readonly label: string;
  readonly help: string;
  readonly onAllowed: (note: string) => void;
  readonly onOpen: OpenSettings;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  if (data.list.connections.length === 0)
    return <SettingsLink to={["apps", "discover"]} label={label} help={t("settings.people.noChannel")} onOpen={onOpen} />;
  return (
    <>
      <ActionRow
        label={label}
        help={help}
        deeds={[
          {
            label: t("settings.people.pairWithCode"),
            name: `${t("settings.people.pairWithCode")}: ${label}`,
            asks: true,
            onPress: () => setOpen(true),
          },
        ]}
      />
      {open ? (
        <PairDialog
          data={data}
          who={who}
          onClose={() => setOpen(false)}
          onAllowed={(note) => {
            setOpen(false);
            onAllowed(note);
          }}
        />
      ) : null}
    </>
  );
}
