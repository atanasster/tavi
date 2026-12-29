import { useState } from "react";

import type { PeopleLinkResult, Person, PersonRole, SignIn } from "@tavi/contracts";

import { useAction } from "../../hooks/use-action.js";
import { ASKED, useSetting } from "../../hooks/use-setting.js";
import { translateNow, useT } from "../../lib/i18n.js";
import { mapOutcome } from "../../lib/ipc.js";
import { Avatar } from "../../ui/Avatar.js";
import { Confirm } from "../../ui/Confirm.js";
import { LoadState, Notice, PageHead, PageNote } from "../../ui/Parts.js";
import { SettingGroup } from "../../ui/SettingGroup.js";
import { ActionRow, ChoiceRow, ValueRow } from "../../ui/SettingRow.js";
import type { AccountActions } from "../shell/account.js";
import { usePerson, useTimeZone } from "../shell/Workspace.js";
import { ChannelSenders, PairRow } from "./ChannelSenders.js";
import { deviceName } from "./device-name.js";
import { useHousehold } from "./household-api.js";
import { InviteDialog, LinkDialog } from "./InviteDialog.js";
import { hasAccount, roleWord, type PeopleData } from "./People.js";
import { SettingsUp } from "./SettingsLink.js";
import { signInWords } from "./sign-in-words.js";
import { CommandDetails } from "./CommandDetails.js";

/** What is open over the page. */
type Open =
  | { readonly what: "invite" | "remove" }
  | { readonly what: "reset"; readonly link: PeopleLinkResult }
  | { readonly what: "role"; readonly role: PersonRole };

/** One person's page: what they may do, how they reach Tavi, and their account. */
export function PersonPage({
  household: { data, error, loading },
  channels,
  reload,
  origin,
  onOpen,
  account,
  personId,
  onGone,
}: PeopleData & {
  readonly account: AccountActions;
  readonly personId: string;
  /** They are no longer here, with what taking them out had to say. */
  readonly onGone: (said: string | undefined) => void;
}) {
  const t = useT();
  const timeZone = useTimeZone();
  const me = usePerson();
  const { busy: running, note, tone, run, say } = useAction(reload);
  const busy = running !== undefined;
  const { askHousehold, dialog } = useHousehold();
  const [open, setOpen] = useState<Open>();
  const close = (): void => setOpen(undefined);
  const found = data?.people.find(({ person }) => person.principalId === personId);
  const up = <SettingsUp to={["people"]} label={t("settings.household.title")} onOpen={onOpen} />;
  if (found === undefined)
    return (
      <section className="settings settings-column">
        {up}
        <LoadState error={error} reload={reload} loading={loading && data === undefined} />
        {data === undefined ? null : <Notice>{t("settings.person.gone")}</Notice>}
      </section>
    );
  const { person, signIns } = found;
  const { name, principalId } = person;
  const lives = hasAccount(person);
  const you = principalId === me;
  const senders = channels.data?.people.filter((sender) => sender.principalId === principalId) ?? [];
  const end = (device: SignIn): Promise<void> =>
    run(`end:${device.id}`, async () =>
      device.id === data?.current
        ? await account.signOut()
        : mapOutcome(await askHousehold({ action: "end-sign-in", signInId: device.id }), () =>
            translateNow("settings.household.deviceEnded", { device: deviceName(translateNow, device.label), name }),
          ),
    );
  return (
    <section className="settings settings-column">
      {up}
      <PageHead
        className="settings-head"
        title={
          <span className="apps-page-title">
            <Avatar name={name} /> {name}
          </span>
        }
        {...(you ? { description: t("settings.person.you") } : {})}
      />
      <PageNote tone={tone} note={note} />
      <SettingGroup title={t(you ? "settings.person.mayYou" : "settings.person.may")}>
        {!lives ? (
          <ActionRow
            label={t("settings.person.noAccount")}
            help={t("settings.person.noAccountHelp")}
            busy={busy}
            deeds={[
              {
                label: t("settings.household.inviteThem"),
                name: t("settings.household.inviteLabel", { name }),
                asks: true,
                onPress: () => setOpen({ what: "invite" }),
              },
            ]}
          />
        ) : person.primary ? (
          <ValueRow label={t("settings.household.role")} help={t("settings.person.mainAdminHelp")} value={t(roleWord(person))} />
        ) : (
          <RoleRow person={person} onAsk={(role) => setOpen({ what: "role", role })} />
        )}
      </SettingGroup>
      <SettingGroup title={t(you ? "settings.person.reachesYou" : "settings.person.reaches")}>
        {signIns.map((device) => {
          const label = deviceName(t, device.label);
          return (
            <ActionRow
              key={device.id}
              label={label}
              help={signInWords(t, device, data?.current, timeZone)}
              busy={busy}
              deeds={[
                {
                  label: t("settings.devices.end"),
                  name: t("settings.devices.endLabel", { device: label }),
                  onPress: () => void end(device),
                },
              ]}
            />
          );
        })}
        {lives && signIns.length === 0 ? <ValueRow label={t("settings.household.noDevice")} /> : null}
        {channels.data === undefined ? (
          <LoadState error={channels.error} reload={channels.reload} loading={channels.loading} />
        ) : (
          <>
            <ChannelSenders data={channels.data} senders={senders} by="channel" busy={busy} run={run} />
            <PairRow
              data={channels.data}
              who={{ principalId, name }}
              label={t("settings.person.link")}
              help={t(you ? "settings.person.linkHelpYou" : "settings.person.linkHelp")}
              onAllowed={(said) => {
                say(said);
                reload();
              }}
              onOpen={onOpen}
            />
          </>
        )}
      </SettingGroup>
      {!lives || person.primary ? null : (
        <SettingGroup title={t("settings.person.account")}>
          <ActionRow
            label={t("settings.person.password")}
            help={t("settings.person.passwordHelp")}
            busy={busy}
            deeds={[
              {
                label: t("settings.household.resetLink"),
                asks: true,
                onPress: () =>
                  void run(`reset:${principalId}`, async () => {
                    const made = await askHousehold<PeopleLinkResult>({ action: "reset-link", personId: principalId });
                    if (made.ok) setOpen({ what: "reset", link: made.value });
                    return mapOutcome(made, () => undefined);
                  }),
              },
            ]}
          />
          <ActionRow
            label={t("settings.household.remove", { name })}
            help={t("settings.person.removeHelp")}
            busy={busy}
            deeds={[{ label: t("settings.person.removeOpen"), asks: true, danger: true, onPress: () => setOpen({ what: "remove" }) }]}
          />
        </SettingGroup>
      )}
      {open?.what === "invite" ? (
        <InviteDialog person={person} askHousehold={askHousehold} origin={origin} onMade={reload} onClose={close} />
      ) : null}
      {open?.what === "reset" ? <LinkDialog link={open.link} origin={origin} onClose={close} /> : null}
      {open?.what === "role" ? (
        <Confirm
          title={t(open.role === "admin" ? "settings.household.makeAdminTitle" : "settings.household.makeMemberTitle", { name })}
          message={t(open.role === "admin" ? "settings.household.makeAdmin" : "settings.household.makeMember", { name })}
          action={t(open.role === "admin" ? "settings.household.makeAdminYes" : "settings.household.makeMemberYes")}
          grave={false}
          onClose={close}
          onConfirm={() =>
            run(`role:${principalId}`, async () =>
              mapOutcome(await askHousehold({ action: "role", personId: principalId, role: open.role }), () =>
                translateNow(open.role === "admin" ? "settings.household.nowAdmin" : "settings.household.nowMember", { name }),
              ),
            )
          }
        />
      ) : null}
      {open?.what === "remove" ? (
        <Confirm
          title={t("settings.household.removeTitle", { name })}
          message={t("settings.household.removeAbout", { name })}
          action={t("settings.household.remove", { name })}
          onClose={close}
          onConfirm={() =>
            run(`remove:${principalId}`, async () => {
              const gone = mapOutcome(await askHousehold({ action: "remove", personId: principalId }), () =>
                translateNow("settings.household.removed", { name }),
              );
              if (gone.ok) {
                onGone(gone.value);
                onOpen("people");
              }
              return gone;
            })
          }
        >
          <CommandDetails of={name} command="tavi people export" />
        </Confirm>
      ) : null}
      {dialog}
    </section>
  );
}

/** What somebody may do here: asked before it changes, so the choice made goes back until that is answered. */
function RoleRow({ person, onAsk }: { readonly person: Person; readonly onAsk: (role: PersonRole) => void }) {
  const t = useT();
  const setting = useSetting<string>(person.role, async (role) => {
    onAsk(role === "admin" ? "admin" : "member");
    return ASKED;
  });
  return (
    <ChoiceRow
      label={t("settings.household.role")}
      help={t(person.role === "admin" ? "settings.household.adminsMay" : "settings.household.membersMay")}
      setting={setting}
    >
      <option value="member">{t("settings.household.member")}</option>
      <option value="admin">{t("settings.household.admin")}</option>
    </ChoiceRow>
  );
}
