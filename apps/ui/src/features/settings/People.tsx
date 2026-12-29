import { useState } from "react";

import type { InviteForPerson, PeopleLinkResult, PeopleListResult, Person, PersonRole, SignIn } from "@tavi/contracts";

import { useAction } from "../../hooks/use-action.js";
import { useLoaded } from "../../hooks/use-loaded.js";
import { translateNow, useT } from "../../lib/i18n.js";
import { ask, mapOutcome, type Outcome } from "../../lib/ipc.js";
import { localDay, when } from "../../lib/time.js";
import { Avatar } from "../../ui/Avatar.js";
import { Button } from "../../ui/Button.js";
import { Confirm } from "../../ui/Confirm.js";
import { LoadState, Notice, PageHead, PageNote } from "../../ui/Parts.js";
import { RowAction } from "../../ui/RowAction.js";
import { SettingGroup } from "../../ui/SettingGroup.js";
import type { AccountActions } from "../shell/account.js";
import { usePerson, useTimeZone, useWorkspace } from "../shell/Workspace.js";
import { DeviceRows } from "./DeviceRows.js";
import { deviceName } from "./device-name.js";
import { useHousehold } from "./household-api.js";
import { HomeDefaults } from "./HomeDefaults.js";
import { InviteDialog, LinkDialog, RoleSelect } from "./InviteDialog.js";
import { SettingsLink, type OpenSettings } from "./SettingsLink.js";

/** What is open over the page. */
type Open =
  /** Asked for a name and a role, or, with a `link`, showing the one just made. */
  | { readonly what: "invite"; readonly person?: Person; readonly link?: PeopleLinkResult }
  | { readonly what: "reset"; readonly link: PeopleLinkResult }
  | { readonly what: "role"; readonly person: Person; readonly role: PersonRole }
  | { readonly what: "remove"; readonly person: Person };

/** Settings → People: everyone who signs in to this Tavi, for an admin to invite, change and remove. */
export function People({
  account,
  origin,
  personId,
  onOpen,
}: {
  readonly account: AccountActions;
  readonly origin?: string;
  /** Whose part of the page is open as it opens. */
  readonly personId?: string | undefined;
  readonly onOpen: OpenSettings;
}) {
  const t = useT();
  const { client } = useWorkspace();
  const timeZone = useTimeZone();
  const me = usePerson();
  const { data, error, loading, reload } = useLoaded(() => ask<PeopleListResult>(client, "people", { action: "list" }));
  const { busy, note, tone, run } = useAction(reload);
  const { askHousehold, dialog } = useHousehold();
  const [open, setOpen] = useState<Open>();
  const [unfolded, setUnfolded] = useState(personId);
  const close = (): void => setOpen(undefined);

  const end = async (person: Person, device: SignIn): Promise<void> =>
    await run(`end:${device.id}`, async () =>
      device.id === data?.current
        ? await account.signOut()
        : mapOutcome(await askHousehold({ action: "end-sign-in", signInId: device.id }), () =>
            translateNow("settings.household.deviceEnded", { device: deviceName(translateNow, device.label), name: person.name }),
          ),
    );
  /** A link is said only when it is made: for one that was lost, another takes its place. */
  const renew = async ({ id, name, role, principalId }: InviteForPerson): Promise<Outcome<undefined>> => {
    const personId = principalId === null ? {} : { personId: principalId };
    const made = await askHousehold<PeopleLinkResult>({ action: "invite", name, role, ...personId, replaces: id });
    if (made.ok) setOpen({ what: "invite", link: made.value });
    return mapOutcome(made, () => undefined);
  };
  const everyone = data?.people ?? [];
  const accounts = everyone.filter(({ person }) => person.primary || person.state === "active");
  const known = everyone.filter(({ person }) => !person.primary && person.state !== "active");
  const invites = data?.invites ?? [];
  const waits = (person: Person): boolean => invites.some((invite) => invite.principalId === person.principalId);
  const mainAdmin = accounts.find(({ person }) => person.primary)?.person;
  const admins = accounts.filter(({ person }) => person.role === "admin");
  return (
    <section className="settings">
      <PageHead className="settings-head" title={t("settings.household.title")} description={t("settings.household.description")}>
        <Button variant="primary" onClick={() => setOpen({ what: "invite" })}>
          {t("settings.household.invite")}
        </Button>
      </PageHead>
      <LoadState error={error} reload={reload} loading={loading && data === undefined}>
        <PageNote tone={tone} note={note} />
      </LoadState>
      {admins.length === 1 ? <Notice>{t("settings.household.nameSecond")}</Notice> : null}
      <ul className="rows">
        {accounts.map(({ person, signIns }) => {
          const you = person.principalId === me;
          const { name } = person;
          const [latest] = signIns;
          const shown = unfolded === person.principalId;
          const detail = `person-${person.principalId}`;
          return (
            <li key={person.principalId} className="row household-person">
              <Avatar name={name} />
              <span className="credential-name">
                <strong>
                  {name}
                  {you ? <span className="muted"> {t("settings.household.you")}</span> : null}
                </strong>
                <span className="meta-sm">
                  {t(
                    person.primary
                      ? "settings.household.mainAdmin"
                      : person.role === "admin"
                        ? "settings.household.admin"
                        : "settings.household.member",
                  )}
                  {" · "}
                  {latest === undefined
                    ? t("settings.household.noDevice")
                    : t("settings.household.devices", { count: signIns.length, when: when(latest.lastSeenAt, timeZone) })}
                </span>
              </span>
              {person.primary && signIns.length === 0 ? null : (
                <span className="actions">
                  <RowAction
                    aria-expanded={shown}
                    aria-controls={detail}
                    aria-label={t("settings.household.manageLabel", { name })}
                    onClick={() => setUnfolded(shown ? undefined : person.principalId)}
                  >
                    {t(shown ? "settings.household.fold" : "settings.household.manage")}
                  </RowAction>
                </span>
              )}
              {shown ? (
                <div className="household-detail" id={detail}>
                  <DeviceRows
                    signIns={signIns}
                    current={data?.current}
                    busy={busy !== undefined}
                    onEnd={(device) => void end(person, device)}
                  />
                  {person.primary ? null : (
                    <div className="actions">
                      <RoleSelect
                        role={person.role}
                        label={t("settings.household.roleOf", { name })}
                        disabled={busy !== undefined}
                        onRole={(role) => (role === person.role ? undefined : setOpen({ what: "role", person, role }))}
                      />
                      <Button
                        disabled={busy !== undefined}
                        onClick={() =>
                          void run(`reset:${person.principalId}`, async () => {
                            const made = await askHousehold<PeopleLinkResult>({ action: "reset-link", personId: person.principalId });
                            if (made.ok) setOpen({ what: "reset", link: made.value });
                            return mapOutcome(made, () => undefined);
                          })
                        }
                      >
                        {t("settings.household.resetLink")}
                      </Button>
                      <Button variant="danger" disabled={busy !== undefined} onClick={() => setOpen({ what: "remove", person })}>
                        {t("settings.household.remove", { name })}
                      </Button>
                    </div>
                  )}
                </div>
              ) : null}
            </li>
          );
        })}
        {known
          .filter(({ person }) => !waits(person))
          .map(({ person }) => (
            <li key={person.principalId} className="row household-person">
              <Avatar name={person.name} />
              <span className="credential-name">
                <strong>{person.name}</strong>
                <span className="meta-sm">{t("settings.household.fromChannel")}</span>
              </span>
              <span className="actions">
                <RowAction
                  aria-label={t("settings.household.inviteLabel", { name: person.name })}
                  onClick={() => setOpen({ what: "invite", person })}
                >
                  {t("settings.household.inviteThem")}
                </RowAction>
              </span>
            </li>
          ))}
        {invites.map((invite) => (
          <li key={invite.id} className="row household-person">
            <Avatar name={invite.name} />
            <span className="credential-name">
              <strong>{invite.name}</strong>
              <span className="meta-sm">{t("settings.household.invited", { date: localDay(invite.expiresAt, timeZone) })}</span>
            </span>
            <span className="actions">
              <RowAction
                aria-label={t("settings.household.newLinkLabel", { name: invite.name })}
                disabled={busy !== undefined}
                onClick={() => void run(`renew:${invite.id}`, async () => await renew(invite))}
              >
                {t("settings.household.newLink")}
              </RowAction>
              <RowAction
                aria-label={t("settings.household.cancelLabel", { name: invite.name })}
                disabled={busy !== undefined}
                onClick={() =>
                  void run(`cancel:${invite.id}`, async () =>
                    mapOutcome(await askHousehold({ action: "cancel-invite", inviteId: invite.id }), () =>
                      translateNow("settings.household.cancelled", { name: invite.name }),
                    ),
                  )
                }
              >
                {t("settings.household.cancelInvite")}
              </RowAction>
            </span>
          </li>
        ))}
        {(data?.removed ?? []).map(({ person, erasedAt }) => (
          <li key={person.principalId} className="row household-person">
            <Avatar name={person.name} />
            <span className="credential-name">
              <strong>{person.name}</strong>
              <span className="meta-sm">{t("settings.household.erasedOn", { date: localDay(erasedAt, timeZone) })}</span>
            </span>
          </li>
        ))}
      </ul>
      {mainAdmin === undefined ? null : (
        <p className="settings-description">{t("settings.household.sharedDevice", { name: mainAdmin.name })}</p>
      )}
      <dl className="summary-grid household-about">
        {(
          [
            ["settings.household.members", "settings.household.membersMay"],
            ["settings.household.admins", "settings.household.adminsMay"],
            ["settings.household.private", "settings.household.privateAbout"],
          ] as const
        ).map(([title, about]) => (
          <div key={title}>
            <dt>{t(title)}</dt>
            <dd>{t(about)}</dd>
          </div>
        ))}
      </dl>
      {open?.what === "invite" ? (
        <InviteDialog person={open.person} link={open.link} askHousehold={askHousehold} origin={origin} onMade={reload} onClose={close} />
      ) : null}
      {open?.what === "reset" ? <LinkDialog link={open.link} origin={origin} onClose={close} /> : null}
      {open?.what === "role" ? (
        <Confirm
          title={t(open.role === "admin" ? "settings.household.makeAdminTitle" : "settings.household.makeMemberTitle", {
            name: open.person.name,
          })}
          message={t(open.role === "admin" ? "settings.household.makeAdmin" : "settings.household.makeMember", { name: open.person.name })}
          action={t(open.role === "admin" ? "settings.household.makeAdminYes" : "settings.household.makeMemberYes")}
          onClose={close}
          onConfirm={async () =>
            await run(`role:${open.person.principalId}`, async () =>
              mapOutcome(await askHousehold({ action: "role", personId: open.person.principalId, role: open.role }), () =>
                translateNow(open.role === "admin" ? "settings.household.nowAdmin" : "settings.household.nowMember", {
                  name: open.person.name,
                }),
              ),
            )
          }
        />
      ) : null}
      {open?.what === "remove" ? (
        <Confirm
          title={t("settings.household.removeTitle", { name: open.person.name })}
          message={t("settings.household.removeAbout", { name: open.person.name })}
          action={t("settings.household.remove", { name: open.person.name })}
          onClose={close}
          onConfirm={async () =>
            await run(`remove:${open.person.principalId}`, async () =>
              mapOutcome(await askHousehold({ action: "remove", personId: open.person.principalId }), () =>
                translateNow("settings.household.removed", { name: open.person.name }),
              ),
            )
          }
        />
      ) : null}
      <SettingGroup title={t("settings.channelsPage.title")}>
        <SettingsLink
          to={["people", "channels"]}
          label={t("settings.channelsPage.peopleTitle")}
          help={t("settings.channelsPage.peopleDescription")}
          onOpen={onOpen}
        />
      </SettingGroup>
      <HomeDefaults household />
      {dialog}
    </section>
  );
}
