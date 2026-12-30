import { useEffect, useState } from "react";

import { connectionName } from "./ChannelPeople.js";
import type { InviteForPerson, PeopleLinkResult, PeopleListResult, Person, PersonRole } from "@tavi/contracts";

import { useAction } from "../../hooks/use-action.js";
import { useLoaded } from "../../hooks/use-loaded.js";
import { translateNow, useT } from "../../lib/i18n.js";
import { ask, mapOutcome, type Outcome } from "../../lib/ipc.js";
import { localDay, when } from "../../lib/time.js";
import type { UiKey } from "../../locales/en.js";
import { Avatar } from "../../ui/Avatar.js";
import { LoadState, Notice, PageHead, PageNote } from "../../ui/Parts.js";
import { SettingGroup } from "../../ui/SettingGroup.js";
import { ActionRow, ValueRow } from "../../ui/SettingRow.js";
import type { AccountActions } from "../shell/account.js";
import { usePerson, useTimeZone, useWorkspace } from "../shell/Workspace.js";
import { ChannelSenders, PairRow } from "./ChannelSenders.js";
import { load } from "./channels-api.js";
import { HomeDefaults } from "./HomeDefaults.js";
import { useHousehold } from "./household-api.js";
import { InviteDialog } from "./InviteDialog.js";
import { PersonPage } from "./PersonPage.js";
import { SettingsLink, type OpenSettings } from "./SettingsLink.js";

/** What somebody is here, in a word. */
export const roleWord = (person: Pick<Person, "primary" | "role">): UiKey =>
  person.primary ? "settings.household.mainAdmin" : ROLE_WORDS[person.role];

const ROLE_WORDS: Readonly<Record<PersonRole, UiKey>> = {
  admin: "settings.household.admin",
  member: "settings.household.member",
};

/** Whether somebody has an account here, rather than being known from a channel alone. */
export const hasAccount = (person: Pick<Person, "primary" | "state">): boolean => person.primary || person.state === "active";

/** Settings → People: everyone who signs in or writes to this Tavi, each with a page of their own. */
export function People({
  account,
  origin,
  personId,
  add,
  onOpen,
}: {
  readonly account: AccountActions;
  readonly origin?: string;
  /** Whose page it is; absent, everyone's. */
  readonly personId?: string | undefined;
  /** Opened to add somebody, and which time that was asked for. */
  readonly add?: number | undefined;
  readonly onOpen: OpenSettings;
}) {
  const { client, workspaceId } = useWorkspace();
  const household = useLoaded(() => ask<PeopleListResult>(client, "people", { action: "list" }));
  // Who writes on channels is said where it could be read; the page holds without it.
  const channels = useLoaded(() => load(client, workspaceId, true));
  // What taking somebody out had to say: their page is gone, so everyone's says it.
  const [left, setLeft] = useState<string>();
  const reload = (): void => {
    household.reload();
    channels.reload();
  };
  const shared = { household, channels, reload, origin, onOpen };
  return personId === undefined ? (
    <Everyone key={add ?? 0} {...shared} left={left} add={add !== undefined} />
  ) : (
    <PersonPage {...shared} account={account} personId={personId} onGone={setLeft} />
  );
}

/** What the pages of People are drawn from. */
export interface PeopleData {
  readonly household: ReturnType<typeof useLoaded<PeopleListResult>>;
  readonly channels: ReturnType<typeof useLoaded<Awaited<ReturnType<typeof load>> extends Outcome<infer T> ? T : never>>;
  readonly reload: () => void;
  readonly origin: string | undefined;
  readonly onOpen: OpenSettings;
}

function Everyone({
  household: { data, error, loading },
  channels,
  reload,
  origin,
  onOpen,
  left,
  add,
}: PeopleData & { readonly left: string | undefined; readonly add: boolean }) {
  const t = useT();
  const timeZone = useTimeZone();
  const me = usePerson();
  const { busy: running, note, tone, run, say } = useAction(reload);
  useEffect(() => say(left), [say, left]);
  const busy = running !== undefined;
  const { askHousehold, dialog } = useHousehold();
  const [invite, setInvite] = useState<{ readonly link?: PeopleLinkResult } | undefined>(add ? {} : undefined);
  /** A link is said only when it is made: for one that was lost, another takes its place. */
  const renew = async ({ id, name, role, principalId }: InviteForPerson): Promise<Outcome<undefined>> => {
    const whose = principalId === null ? {} : { personId: principalId };
    const made = await askHousehold<PeopleLinkResult>({ action: "invite", name, role, ...whose, replaces: id });
    if (made.ok) setInvite({ link: made.value });
    return mapOutcome(made, () => undefined);
  };
  const invites = data?.invites ?? [];
  const home = (data?.people ?? []).filter(({ person }) => hasAccount(person));
  const writers = (data?.people ?? []).filter(
    ({ person }) => !hasAccount(person) && !invites.some((waiting) => waiting.principalId === person.principalId),
  );
  /** The channels somebody writes on, by name, once they are read. */
  const writesOn = (principalId: string): string | undefined => {
    const { data: on } = channels;
    if (on === undefined) return undefined;
    const theirs = on.people.filter((sender) => sender.principalId === principalId);
    return [...new Set(theirs.map((sender) => connectionName(on, sender.connectionId)))].join(", ") || undefined;
  };
  const mainAdmin = home.find(({ person }) => person.primary)?.person;
  const removed = data?.removed ?? [];
  return (
    <section className="settings settings-column">
      <PageHead className="settings-head" title={t("settings.household.title")} description={t("settings.household.description")} />
      <LoadState error={error} reload={reload} loading={loading && data === undefined}>
        <PageNote tone={tone} note={note} />
      </LoadState>
      {data === undefined ? null : (
        <>
          {home.filter(({ person }) => person.role === "admin").length === 1 ? <Notice>{t("settings.household.nameSecond")}</Notice> : null}
          <SettingGroup title={t("settings.household.atHome")} about={t("settings.household.privateAbout")}>
            {home.map(({ person, signIns: [latest] }) => (
              <SettingsLink
                key={person.principalId}
                to={["people", person.principalId]}
                icon={<Avatar name={person.name} />}
                label={person.name}
                help={[
                  t(roleWord(person)),
                  latest === undefined
                    ? t("settings.household.noDevice")
                    : t("settings.household.lastSeen", { when: when(latest.lastSeenAt, timeZone) }),
                ].join(" · ")}
                {...(person.principalId === me ? { value: t("settings.household.you") } : {})}
                onOpen={onOpen}
              />
            ))}
            {invites.map((waiting) => (
              <ActionRow
                key={waiting.id}
                icon={<Avatar name={waiting.name} />}
                label={waiting.name}
                help={t("settings.household.invited", { date: localDay(waiting.expiresAt, timeZone) })}
                busy={busy}
                deeds={[
                  {
                    label: t("settings.household.newLink"),
                    name: t("settings.household.newLinkLabel", { name: waiting.name }),
                    asks: true,
                    onPress: () => void run(`renew:${waiting.id}`, async () => await renew(waiting)),
                  },
                  {
                    label: t("settings.household.cancelInvite"),
                    name: t("settings.household.cancelLabel", { name: waiting.name }),
                    onPress: () =>
                      void run(`cancel:${waiting.id}`, async () =>
                        mapOutcome(await askHousehold({ action: "cancel-invite", inviteId: waiting.id }), () =>
                          translateNow("settings.household.cancelled", { name: waiting.name }),
                        ),
                      ),
                  },
                ]}
              />
            ))}
            {removed.map(({ person, erasedAt }) => (
              <ValueRow
                key={person.principalId}
                icon={<Avatar name={person.name} />}
                label={person.name}
                help={t("settings.household.erasedOn", { date: localDay(erasedAt, timeZone) })}
              />
            ))}
          </SettingGroup>
          {writers.length === 0 ? null : (
            <SettingGroup title={t("settings.household.onChannels")} about={t("settings.household.onChannelsAbout")}>
              {writers.map(({ person }) => (
                <SettingsLink
                  key={person.principalId}
                  to={["people", person.principalId]}
                  icon={<Avatar name={person.name} />}
                  label={person.name}
                  value={writesOn(person.principalId)}
                  onOpen={onOpen}
                />
              ))}
            </SettingGroup>
          )}
          <SettingGroup title={t("settings.household.add")}>
            <ActionRow
              label={t("settings.household.livesHere")}
              help={t("settings.household.livesHereHelp")}
              busy={busy}
              deeds={[{ label: t("settings.household.inviteThem"), asks: true, onPress: () => setInvite({}) }]}
            />
            {channels.data === undefined ? (
              <LoadState error={channels.error} reload={channels.reload} loading={channels.loading} />
            ) : (
              <PairRow
                data={channels.data}
                label={t("settings.household.writesOnly")}
                help={t("settings.household.writesOnlyHelp")}
                onAllowed={(said) => {
                  say(said);
                  reload();
                }}
                onOpen={onOpen}
              />
            )}
          </SettingGroup>
        </>
      )}
      <HomeDefaults household />
      {mainAdmin === undefined ? null : <p className="setting-help">{t("settings.household.sharedDevice")}</p>}
      {invite === undefined ? null : (
        <InviteDialog link={invite.link} askHousehold={askHousehold} origin={origin} onMade={reload} onClose={() => setInvite(undefined)} />
      )}
      {dialog}
    </section>
  );
}

/** Settings → People where nobody signs in: those who may write to this Tavi on a channel. */
export function PeopleOnChannels({ onOpen }: { readonly onOpen: OpenSettings }) {
  const t = useT();
  const { client, workspaceId } = useWorkspace();
  const { data, error, loading, reload } = useLoaded(() => load(client, workspaceId, true));
  const { busy, note, tone, run, say } = useAction(reload);
  return (
    <section className="settings settings-column">
      <PageHead className="settings-head" title={t("settings.household.title")} description={t("settings.people.description")} />
      <LoadState error={error} reload={reload} loading={loading && data === undefined}>
        <PageNote tone={tone} note={note} />
      </LoadState>
      {data === undefined ? null : (
        <SettingGroup title={t("settings.people.writers")}>
          <ChannelSenders
            data={data}
            senders={data.people}
            by="person"
            icon={(sender) => <Avatar name={sender.displayName ?? sender.principalId} />}
            busy={busy !== undefined}
            run={run}
          />
          <PairRow
            data={data}
            label={t("settings.people.addWriter")}
            help={t("settings.household.writesOnlyHelp")}
            onAllowed={(said) => {
              say(said);
              reload();
            }}
            onOpen={onOpen}
          />
        </SettingGroup>
      )}
    </section>
  );
}
