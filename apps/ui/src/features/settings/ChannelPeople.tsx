import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";

import {
  MESSAGING_DISPLAY_NAME_MAX,
  type ChannelConnectionView,
  type ChannelDescriptor,
  type ChannelsPairAnswer,
  type ChannelsPairingAnswer,
  type ChannelsPeopleAnswer,
} from "@tavi/contracts";

import { usePoll } from "../../hooks/use-poll.js";
import { translateNow, useT } from "../../lib/i18n.js";
import { when } from "../../lib/time.js";
import { Button } from "../../ui/Button.js";
import { Details } from "../../ui/Details.js";
import { Field } from "../../ui/Field.js";
import { Modal } from "../../ui/Modal.js";
import { Failure } from "../../ui/Parts.js";
import { claimedSenderLabel, PairingLinkBox, shownPairingCode } from "../../ui/QrCode.js";
import { Select } from "../../ui/Select.js";
import { SwitchField } from "../../ui/SwitchField.js";
import { withParts } from "../../ui/with-parts.js";
import { useWorkspace } from "../shell/Workspace.js";
import { ChannelNotRunning, notRunningChannel } from "./ChannelNotRunning.js";
import { labelOf, request, type Loaded } from "./channels-api.js";
import { useProven } from "./household-api.js";

/** How long the pairing panel waits between asking whether the code has been sent. */
const PAIRING_POLL_MS = 2000;
/**
 * A pairing in progress: the code to send, then who sent
 * it, to allow as the person — or not.
 */
function PairingPanel({
  pairing,
  channel,
  linked,
  onDone,
  onRetry,
}: {
  pairing: ChannelsPairAnswer & { readonly principalId: string; readonly name?: string; readonly me: boolean };
  channel: string;
  /** Someone is already allowed on this connection: their own messages are never read as a code. */
  linked: boolean;
  onDone: (note: string | undefined) => void;
  onRetry: () => void;
}) {
  const t = useT();
  const { client, workspaceId } = useWorkspace();
  const [status, setStatus] = useState<ChannelsPairingAnswer>({ state: "waiting" });
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string>();
  const [checkedAt, setCheckedAt] = useState<string>();
  const generation = useRef(0);
  const question = useRef<HTMLParagraphElement>(null);
  const who = pairing.name ?? pairing.principalId;
  const check = useCallback(async (): Promise<void> => {
    generation.current += 1;
    const mine = generation.current;
    const answer = await request<ChannelsPairingAnswer>(client, { action: "pairing", workspaceId, pairingId: pairing.pairingId });
    if (mine !== generation.current) return;
    if (!answer.ok) {
      setFailure(answer.message);
      return;
    }
    setFailure(undefined);
    // On the 24-hour clock the code's expiry is shown on, with seconds as the check runs every two.
    setCheckedAt(new Date().toLocaleTimeString("en-GB", { hourCycle: "h23" }));
    setStatus(answer.value);
  }, [client, workspaceId, pairing.pairingId]);
  useEffect(
    () => () => {
      generation.current += 1;
    },
    [],
  );
  useEffect(() => {
    if (status.state === "claimed") question.current?.focus();
  }, [status.state]);
  usePoll(
    (alive) => {
      if (alive()) void check();
    },
    PAIRING_POLL_MS,
    { enabled: status.state === "waiting" },
    [check],
  );
  const finish = async (action: "confirm-pair" | "cancel-pair"): Promise<void> => {
    if (busy) return;
    setBusy(true);
    const answer = await request(client, { action, workspaceId, pairingId: pairing.pairingId });
    setBusy(false);
    if (!answer.ok) {
      setFailure(answer.message);
      return;
    }
    const allowed = pairing.me ? translateNow("settings.people.pairedMe") : translateNow("settings.people.paired", { who });
    onDone(action === "confirm-pair" ? allowed : undefined);
  };
  const code = shownPairingCode(pairing.code);
  let body: ReactNode;
  if (status.state === "claimed") {
    const sender = claimedSenderLabel(status);
    body = (
      <>
        <p ref={question} tabIndex={-1}>
          {withParts(t(pairing.me ? "settings.people.claimedMe" : "settings.people.claimed", { channel, who }), {
            sender: <strong>{sender}</strong>,
          })}
        </p>
        {/* Pairing yourself is asked as Welcome asks it (QA 1832). */}
        <div className="actions">
          <Button variant="ghost" disabled={busy} onClick={() => void finish("cancel-pair")}>
            {pairing.me ? t("settings.people.notMe") : t("settings.people.notThem")}
          </Button>
          <Button variant="primary" disabled={busy} onClick={() => void finish("confirm-pair")}>
            {pairing.me ? t("settings.people.yesMe") : t("settings.people.allowThem")}
          </Button>
        </div>
      </>
    );
  } else if (status.state === "waiting") {
    body = (
      <>
        <p>
          {withParts(
            t(pairing.me ? "settings.people.sendCodeMe" : "settings.people.sendCode", {
              who,
              channel,
              until: when(pairing.expiresAt, undefined),
            }),
            { code: <code data-pairing-code="">{code}</code> },
          )}
        </p>
        <PairingLinkBox pairing={pairing} channelLabel={channel} />
        {/* Only what changes is announced: the check's time is shown beside it, outside the live region. */}
        <p className="settings-description" role="status">
          {checkedAt === undefined ? t("settings.people.checking") : t("settings.people.noCodeYet")}
        </p>
        <p className="settings-description">
          {checkedAt === undefined ? null : t("settings.people.lastChecked", { at: checkedAt })}
          {linked ? ` ${t("settings.people.linked", { channel })}` : null}
        </p>
        <div className="actions">
          <Button variant="ghost" disabled={busy} onClick={() => void finish("cancel-pair")}>
            {t("ui.confirm.cancel")}
          </Button>
          <Button variant="ghost" disabled={busy} onClick={() => void check()}>
            {t("settings.people.checkNow")}
          </Button>
        </div>
      </>
    );
  } else {
    body = (
      <>
        <p>{status.state === "expired" ? t("settings.people.codeExpired") : t("settings.people.codeGone")}</p>
        <div className="actions">
          <Button variant="ghost" disabled={busy} onClick={() => void finish("cancel-pair")}>
            {t("settings.action.close")}
          </Button>
          <Button variant="primary" disabled={busy} onClick={onRetry}>
            {t("settings.people.newCode")}
          </Button>
        </div>
      </>
    );
  }
  return (
    <section className="form" aria-label={t("settings.people.pairing")}>
      {body}
      <Failure message={failure} />
    </section>
  );
}
type Household = ChannelsPeopleAnswer["household"];

/** What allowing a person asks besides their sender. */
interface PersonInput {
  readonly principal: string;
  /** Chosen among those Tavi knows here, rather than new: they have a name already. */
  readonly chosen?: boolean;
  readonly name: string;
  /** The id was typed: it no longer follows the name. */
  readonly ownId?: boolean;
  readonly trustUnverified: boolean;
  readonly me?: boolean;
}
export const NO_PERSON: PersonInput = { principal: "", name: "", trustUnverified: false };

/** A person's part of an `allow` or a `pair`: trust in unverified messages only where the channel checks them one by one. */
export function personPayload(
  person: PersonInput,
  descriptor: ChannelDescriptor | undefined,
): { principalId: string; name?: string; trustUnverified?: true } {
  const perMessage = descriptor?.sender.authentication === "per-message";
  return {
    principalId: person.principal.trim(),
    ...(person.name.trim() === "" ? {} : { name: person.name.trim() }),
    ...(perMessage && person.trustUnverified ? { trustUnverified: true } : {}),
  };
}

/** What a person about to be allowed is called: by the name given, else as Tavi knows them, else by their id. */
export function personNamed(person: PersonInput, household: Household): string {
  const principalId = person.principal.trim();
  return person.name.trim() || (household.find((known) => known.principalId === principalId)?.name ?? principalId);
}

/** An id for somebody new, from their name, that nobody here has: two people of one id would share one memory. */
export function newPersonId(name: string, household: Household): string {
  const taken = new Set(household.map((known) => known.principalId));
  const plain = name
    .trim()
    .toLocaleLowerCase()
    .replaceAll(/[^\p{L}\p{N}]+/gu, "-")
    .replaceAll(/^-+|-+$/gu, "")
    .slice(0, 60);
  if (plain === "") return "";
  let id = plain;
  for (let next = 2; taken.has(id); next += 1) id = `${plain}-${String(next)}`;
  return id;
}

/** The choices of whom a sender is: the reader, somebody new, or one of those Tavi knows. */
const ME = "\u0000me";
const NEW = "";

/** Whom a sender is to be, asked when one is paired and when a test's target is allowed from the Test dialog. */
export function PersonFields({
  descriptor,
  value,
  onChange,
  me: self,
  household,
}: {
  descriptor: ChannelDescriptor | undefined;
  value: PersonInput;
  onChange: (value: PersonInput) => void;
  /** The reader's own principal. */
  me?: string | undefined;
  household: Household;
}) {
  const t = useT();
  // Your own sender is you, under your own principal: its chats are yours in Tavi and its approvals are decided where it asks.
  const me = self !== undefined && value.me === true;
  const others = household.filter((person) => person.principalId !== self);
  const chosen = value.chosen === true;
  const choose = (next: string): void => {
    const { trustUnverified } = value;
    if (next === ME && self !== undefined) onChange({ principal: self, name: "", me: true, trustUnverified });
    else onChange({ principal: next, name: "", chosen: next !== NEW, trustUnverified });
  };
  return (
    <>
      {self === undefined && others.length === 0 ? null : (
        <Field
          label={t("settings.people.who")}
          hint={t(me ? "settings.people.meHelp" : chosen ? "settings.people.knownHelp" : "settings.people.newHelp")}
        >
          {(control) => (
            <Select {...control} value={me ? ME : chosen ? value.principal : NEW} onChange={(event) => choose(event.target.value)}>
              {self === undefined ? null : <option value={ME}>{t("settings.people.me")}</option>}
              {others.map((person) => (
                <option key={person.principalId} value={person.principalId}>
                  {person.name}
                </option>
              ))}
              <option value={NEW}>{t("settings.people.someoneNew")}</option>
            </Select>
          )}
        </Field>
      )}
      {me || chosen ? null : (
        <>
          <Field label={t("settings.household.theirName")}>
            <input
              required
              autoComplete="off"
              maxLength={MESSAGING_DISPLAY_NAME_MAX}
              value={value.name}
              onChange={({ target }) =>
                onChange({
                  ...value,
                  name: target.value,
                  ...(value.ownId === true ? {} : { principal: newPersonId(target.value, household) }),
                })
              }
            />
          </Field>
          <Details of={t("settings.household.theirName")}>
            <Field label={t("settings.people.personId")} hint={t("settings.people.personIdHelp")}>
              <input
                autoComplete="off"
                spellCheck={false}
                maxLength={128}
                value={value.principal}
                onChange={({ target }) => onChange({ ...value, principal: target.value, ownId: true })}
              />
            </Field>
          </Details>
        </>
      )}
      {descriptor?.sender.authentication === "per-message" ? (
        <SwitchField
          label={t("settings.people.trust")}
          hint={t("settings.people.trustHelp")}
          on={value.trustUnverified}
          onToggle={() => onChange({ ...value, trustUnverified: !value.trustUnverified })}
        />
      ) : null}
    </>
  );
}

/** What a connection is called: one named after its channel says it once. */
export function connectionName(data: Pick<Loaded, "catalog" | "list">, connectionId: string): string {
  const found = data.list.connections.find((candidate) => candidate.connectionId === connectionId);
  if (found === undefined) return connectionId;
  const channel = labelOf(data.catalog, found.providerId);
  return found.label === channel ? channel : `${found.label} · ${channel}`;
}

/** Somebody Tavi knows already, for whom a channel is linked. */
export interface KnownPerson {
  readonly principalId: string;
  readonly name: string;
}

/**
 * Linking somebody who writes on a channel: they send a short code to Tavi there, and it is confirmed here that it was
 * them. Whoever knows their id on the channel can allow them by it instead, folded away under the code.
 */
export function PairDialog({
  data,
  who,
  onClose,
  onAllowed,
}: {
  readonly data: Loaded;
  /** Whose account on the channel it is; absent, that is asked. */
  readonly who?: KnownPerson | undefined;
  readonly onClose: () => void;
  readonly onAllowed: (note: string) => void;
}) {
  const t = useT();
  const { client, workspaceId } = useWorkspace();
  const { connections } = data.list;
  const [picked, setPicked] = useState<ChannelConnectionView | undefined>(connections[0]);
  const connection = connections.find((candidate) => candidate.connectionId === picked?.connectionId);
  const descriptor = data.catalog.find((candidate) => candidate.providerId === connection?.providerId);
  const [person, setPerson] = useState<PersonInput>(() => {
    if (who !== undefined) return { ...NO_PERSON, principal: who.principalId, chosen: true, me: who.principalId === data.me };
    // Nobody writes yet: the first is the reader.
    return data.me !== undefined && data.people.length === 0 ? { ...NO_PERSON, principal: data.me, me: true } : NO_PERSON;
  });
  const [sender, setSender] = useState("");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<ReactNode>();
  const [pairing, setPairing] = useState<
    ChannelsPairAnswer & { readonly connectionId: string; readonly principalId: string; readonly name?: string; readonly me: boolean }
  >();
  // A sender who speaks as somebody with an account reads their chats: an admin proves who they are for it.
  const { askProven, dialog } = useProven();
  const named = who?.name ?? personNamed(person, data.household);
  const ready = connection !== undefined && person.principal.trim() !== "" && !busy;
  const send = async (work: () => Promise<ReactNode>): Promise<void> => {
    setBusy(true);
    setFailure(undefined);
    const refused = await work();
    setBusy(false);
    setFailure(refused);
  };
  const pair = (): Promise<void> =>
    send(async () => {
      if (connection === undefined) return undefined;
      const answer = await askProven((password) =>
        request<ChannelsPairAnswer>(client, {
          action: "pair",
          workspaceId,
          connectionId: connection.connectionId,
          ...personPayload(person, descriptor),
          ...(password === undefined ? {} : { password }),
        }),
      );
      if (!answer.ok) {
        const stopped = notRunningChannel(answer);
        return stopped === undefined ? answer.message : <ChannelNotRunning label={stopped} />;
      }
      const principalId = person.principal.trim();
      setPairing({
        ...answer.value,
        connectionId: connection.connectionId,
        principalId,
        ...(named === principalId ? {} : { name: named }),
        me: data.me !== undefined && person.me === true,
      });
      return undefined;
    });
  const allow = (): Promise<void> =>
    send(async () => {
      if (connection === undefined) return undefined;
      const answer = await askProven((password) =>
        request(client, {
          action: "allow",
          workspaceId,
          connectionId: connection.connectionId,
          sender: sender.trim(),
          ...personPayload(person, descriptor),
          ...(password === undefined ? {} : { password }),
        }),
      );
      if (!answer.ok) return answer.message;
      onAllowed(t("settings.people.allowed", { who: named }));
      return undefined;
    });
  const senderLabel = descriptor?.sender.label ?? t("settings.people.sender");
  return (
    <>
      <Modal title={t("settings.people.pairTitle")} busy={busy} onClose={onClose}>
        {pairing !== undefined ? (
          <PairingPanel
            key={pairing.pairingId}
            pairing={pairing}
            channel={connectionName(data, pairing.connectionId)}
            linked={data.people.some((allowed) => allowed.connectionId === pairing.connectionId)}
            onRetry={() => void pair()}
            onDone={(done) => (done === undefined ? onClose() : onAllowed(done))}
          />
        ) : (
          <form
            className="form"
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              if (ready) void pair();
            }}
          >
            <p className="settings-description">{t("settings.people.pairAbout")}</p>
            {connections.length < 2 ? null : (
              <Field label={t("settings.people.where")}>
                {(control) => (
                  <Select
                    {...control}
                    value={connection?.connectionId ?? ""}
                    onChange={({ target }) => {
                      setPicked(connections.find((candidate) => candidate.connectionId === target.value));
                      setSender("");
                      setPerson({ ...person, trustUnverified: false });
                    }}
                  >
                    {connections.map((candidate) => (
                      <option key={candidate.connectionId} value={candidate.connectionId}>
                        {connectionName(data, candidate.connectionId)}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
            )}
            {who === undefined ? (
              <PersonFields descriptor={descriptor} value={person} onChange={setPerson} me={data.me} household={data.household} />
            ) : null}
            <Failure>{failure}</Failure>
            <Details of={t("settings.people.pairTitle")}>
              <Field label={senderLabel} hint={t("settings.people.byIdHelp")}>
                <input
                  autoComplete="off"
                  spellCheck={false}
                  maxLength={320}
                  value={sender}
                  placeholder={descriptor?.sender.placeholder}
                  onChange={({ target }) => setSender(target.value)}
                />
              </Field>
              <Button size="sm" disabled={!ready || sender.trim() === ""} onClick={() => void allow()}>
                {t("settings.people.byId")}
              </Button>
            </Details>
            <div className="actions">
              <Button variant="ghost" onClick={onClose}>
                {t("ui.confirm.cancel")}
              </Button>
              <Button variant="primary" type="submit" disabled={!ready}>
                {t("settings.people.getCode")}
              </Button>
            </div>
          </form>
        )}
      </Modal>
      {dialog}
    </>
  );
}
