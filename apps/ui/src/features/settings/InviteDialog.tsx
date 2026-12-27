import { useRef, useState, type ReactNode } from "react";

import { linkPath, type PeopleLinkResult, type Person, type PersonRole } from "@tavi/contracts";

import { useT } from "../../lib/i18n.js";
import { localDay } from "../../lib/time.js";
import { Button } from "../../ui/Button.js";
import { Field } from "../../ui/Field.js";
import { Modal } from "../../ui/Modal.js";
import { Failure } from "../../ui/Parts.js";
import { CopyCommand, QrCode } from "../../ui/QrCode.js";
import { Select } from "../../ui/Select.js";
import { useTimeZone } from "../shell/Workspace.js";
import type { AskHousehold } from "./household-api.js";
import { LinkAddressChoice, useLinkAddress } from "./LinkAddress.js";

/** Invite someone: a name and a role, then a link to send them or to scan off this screen. */
export function InviteDialog({
  person,
  link: made,
  askHousehold,
  onMade,
  onClose,
  origin,
}: {
  /** Somebody Tavi knows from a channel already. */
  readonly person?: Pick<Person, "principalId" | "name"> | undefined;
  /** An invite made already: its link is shown at once. */
  readonly link?: PeopleLinkResult | undefined;
  readonly askHousehold: AskHousehold;
  /** An invite was made or withdrawn: the list under the dialog is read again. */
  readonly onMade: () => void;
  readonly onClose: () => void;
  /** The page's own address. */
  readonly origin?: string | undefined;
}) {
  const t = useT();
  const [name, setName] = useState(person?.name ?? "");
  const [role, setRole] = useState<PersonRole>("member");
  const [working, setWorking] = useState(false);
  const [failure, setFailure] = useState<string>();
  const [link, setLink] = useState(made);
  const work = async (doing: () => Promise<string | undefined>): Promise<void> => {
    if (working) return;
    setWorking(true);
    setFailure(undefined);
    setFailure(await doing());
    setWorking(false);
  };
  const invite = async (): Promise<void> =>
    await work(async () => {
      const answer = await askHousehold<PeopleLinkResult>({
        action: "invite",
        name: name.trim(),
        role,
        ...(person === undefined ? {} : { personId: person.principalId }),
      });
      if (!answer.ok) return answer.message;
      setLink(answer.value);
      onMade();
      return undefined;
    });
  if (link !== undefined)
    return (
      <LinkDialog link={link} origin={origin} busy={working} onClose={onClose} failure={failure}>
        <Button
          variant="danger-ghost"
          disabled={working}
          onClick={() =>
            void work(async () => {
              const cancelled = await askHousehold({ action: "cancel-invite", inviteId: link.id });
              if (!cancelled.ok) return cancelled.message;
              onMade();
              onClose();
              return undefined;
            })
          }
        >
          {t("settings.household.cancelThis")}
        </Button>
      </LinkDialog>
    );
  return (
    <Modal title={t("settings.household.invite")} busy={working} onClose={onClose}>
      <form
        className="form"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          if (name.trim() !== "") void invite();
        }}
      >
        <p className="settings-description">{t("settings.household.inviteAbout")}</p>
        <Field label={t("settings.household.theirName")}>
          <input name="person" value={name} autoComplete="off" spellCheck={false} onChange={(event) => setName(event.target.value)} />
        </Field>
        <Field
          label={t("settings.household.role")}
          hint={t(role === "admin" ? "settings.household.adminsMay" : "settings.household.membersMay")}
          hintClassName="settings-description"
        >
          {({ id, "aria-describedby": describedBy }) => (
            <RoleSelect id={id} describedBy={describedBy} role={role} disabled={working} onRole={setRole} />
          )}
        </Field>
        <Failure message={failure} />
        <div className="actions">
          <Button variant="primary" type="submit" disabled={working || name.trim() === ""}>
            {t("settings.household.makeInvite")}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

export function RoleSelect({
  role,
  onRole,
  id,
  describedBy,
  label,
  disabled,
}: {
  readonly role: PersonRole;
  readonly onRole: (role: PersonRole) => void;
  readonly id?: string;
  readonly describedBy?: string | undefined;
  readonly label?: string;
  readonly disabled: boolean;
}) {
  const t = useT();
  return (
    <Select
      {...(id === undefined ? {} : { id })}
      {...(describedBy === undefined ? {} : { "aria-describedby": describedBy })}
      {...(label === undefined ? {} : { "aria-label": label })}
      value={role}
      disabled={disabled}
      onChange={(event) => onRole(event.target.value === "admin" ? "admin" : "member")}
    >
      <option value="member">{t("settings.household.member")}</option>
      <option value="admin">{t("settings.household.admin")}</option>
    </Select>
  );
}

/** A link just made, shown this once: to copy, or to scan, at the address of whoever is to open it. */
export function LinkDialog({
  link,
  origin,
  busy = false,
  failure,
  onClose,
  children,
}: {
  readonly link: PeopleLinkResult;
  /** The page's own address. */
  readonly origin?: string | undefined;
  readonly busy?: boolean;
  readonly failure?: string | undefined;
  readonly onClose: () => void;
  readonly children?: ReactNode;
}) {
  const t = useT();
  const timeZone = useTimeZone();
  const address = useLinkAddress(link.urls, origin);
  const shown = useRef<HTMLElement>(null);
  const url = `${address.url}${linkPath(link)}`;
  const invite = link.kind === "invite";
  const { name } = link;
  return (
    <Modal title={t(invite ? "settings.household.inviteReady" : "settings.household.resetReady", { name })} busy={busy} onClose={onClose}>
      <LinkAddressChoice link={address} name={name} />
      <div className="pairing-layout">
        <QrCode value={url} label={t(invite ? "settings.household.inviteQr" : "settings.household.resetQr", { name })} />
        <div className="pairing-details">
          <div className="pairing-command">
            <code ref={shown} className="link-shown">
              {url}
            </code>
            <CopyCommand key={url} text={url} target={shown} label={t("settings.household.copyLink")} />
          </div>
          <p>{t("settings.household.sendIt", { name })}</p>
          <p className="settings-description">
            {invite ? t("settings.household.inviteEnds", { date: localDay(link.expiresAt, timeZone) }) : t("settings.household.resetEnds")}
          </p>
        </div>
      </div>
      <Failure message={failure} />
      <div className="actions">
        {children}
        <Button variant="primary" disabled={busy} onClick={onClose}>
          {t("settings.household.done")}
        </Button>
      </div>
    </Modal>
  );
}
