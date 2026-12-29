import { useCallback, useState } from "react";

import type { ChannelDescriptor, ChannelsCatalogAnswer, ChannelsListAnswer, ChannelsPeopleAnswer } from "@tavi/contracts";

import { translateNow, useT } from "../../lib/i18n.js";
import type { SettingsClient } from "../../lib/ipc.js";
import { Modal } from "../../ui/Modal.js";
import { Failure, Pending } from "../../ui/Parts.js";
import { Button } from "../../ui/Button.js";
import { ConnectionForm } from "../settings/ChannelConnectionForm.js";
import { type Added, ChannelForm, PairOperator, channels, simple, useLatest } from "../welcome/channel-setup.js";

/**
 * A channel set up with keys, added in one sheet: its setup
 * help and the pages it starts at, its keys typed and tested, then — for a
 * channel that pairs — the person pairs themself with a one-time code; for
 * one that does not, what its check said setting it up still asks. One that
 * asks for more than keys gets its whole form. Every
 * word about the channel comes from its descriptor and its check.
 */
export function ChannelSheet({
  client,
  workspaceId,
  providerId,
  name,
  onClose,
  onDone,
}: {
  readonly client: SettingsClient;
  readonly workspaceId: string;
  readonly providerId: string;
  /** The channel's name as the catalog lists it. */
  readonly name: string;
  readonly onClose: () => void;
  readonly onDone: (connectionId: string) => void;
}) {
  const read = useCallback(async () => {
    const [catalog, people, list] = await Promise.all([
      channels<ChannelsCatalogAnswer>(client, { action: "catalog", workspaceId }),
      channels<ChannelsPeopleAnswer>(client, { action: "people", workspaceId }),
      channels<ChannelsListAnswer>(client, { action: "list", workspaceId }),
    ]);
    if (!catalog.ok) return catalog;
    if (!people.ok) return people;
    if (!list.ok) return list;
    const descriptor = catalog.value.channels.find((candidate) => candidate.providerId === providerId);
    return descriptor === undefined
      ? { ok: false as const, message: translateNow("apps.channel.notInstalled", { channel: name }) }
      : { ok: true as const, value: { descriptor, me: people.value.me, encrypted: list.value.credentialsEncrypted } };
  }, [client, workspaceId, providerId, name]);
  const t = useT();
  const { value: loaded } = useLatest(read);
  const [added, setAdded] = useState<Added>();
  const [paired, setPaired] = useState(false);
  if (loaded?.ok === true && !simple(loaded.value.descriptor))
    return (
      <ConnectionForm
        descriptor={loaded.value.descriptor}
        connection={undefined}
        oauthClient={undefined}
        encrypted={loaded.value.encrypted}
        onOAuthClientChanged={() => undefined}
        onClose={onClose}
        onSaved={(_note, connectionId) => onDone(connectionId)}
      />
    );
  return (
    <Modal title={t("apps.channel.add", { channel: name })} wide onClose={added === undefined ? onClose : () => onDone(added.connectionId)}>
      {loaded === undefined ? (
        <Pending className="notice" status />
      ) : !loaded.ok ? (
        <Failure>{loaded.message}</Failure>
      ) : added === undefined ? (
        <ChannelForm client={client} workspaceId={workspaceId} descriptor={loaded.value.descriptor} onBack={onClose} onAdded={setAdded} />
      ) : (
        <AddedStep
          descriptor={loaded.value.descriptor}
          added={added}
          me={loaded.value.me}
          paired={paired}
          client={client}
          workspaceId={workspaceId}
          onPaired={() => setPaired(true)}
          onDone={() => onDone(added.connectionId)}
        />
      )}
    </Modal>
  );
}

function AddedStep(props: {
  readonly descriptor: ChannelDescriptor;
  readonly added: Added;
  readonly me: string | undefined;
  readonly paired: boolean;
  readonly client: SettingsClient;
  readonly workspaceId: string;
  readonly onPaired: () => void;
  readonly onDone: () => void;
}) {
  const t = useT();
  const { added } = props;
  // A channel that pairs: the person pairs themself here, unless a workspace has nobody of theirs to pair.
  if (props.descriptor.pairing !== undefined && props.me !== undefined && !props.paired)
    return (
      <PairOperator
        client={props.client}
        workspaceId={props.workspaceId}
        channel={added}
        principalId={props.me}
        onPaired={props.onPaired}
      />
    );
  return (
    <div className="apps-step stack">
      <p role="status">{t(props.paired ? "apps.channel.paired" : "apps.channel.added", { channel: added.label })}</p>
      {added.setup?.lines.map((line) => (
        <p key={line} className="settings-description">
          {line}
        </p>
      ))}
      {added.setup?.link === undefined ? null : (
        <p>
          <a href={added.setup.link.url} target="_blank" rel="noopener noreferrer">
            {added.setup.link.label}
          </a>
        </p>
      )}
      <div className="actions">
        <Button variant="primary" onClick={props.onDone}>
          {t("apps.channel.done")}
        </Button>
      </div>
    </div>
  );
}
