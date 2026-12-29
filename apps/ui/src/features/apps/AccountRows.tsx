import type { AppAccountView, AppSharing, ConnectableApp } from "@tavi/contracts";
import { signsIn } from "@tavi/contracts";

import { ASKED, useSetting } from "../../hooks/use-setting.js";
import { translateNow, useT } from "../../lib/i18n.js";
import type { Outcome } from "../../lib/ipc.js";
import { localDayWithYear } from "../../lib/time.js";
import type { MenuItem } from "../../ui/Menu.js";
import { ActionRow, ChoiceRow, SwitchRow, ValueRow, type RowDeed } from "../../ui/SettingRow.js";
import { mcpActions } from "../settings/plugins-api.js";
import { useTimeZone, useWorkspace } from "../shell/Workspace.js";
import { appActions } from "./apps-api.js";
import { andList, HEALTH_BADGE, signInByWords } from "./model.js";

/**
 * One account of an app, as rows: who it is and how it is, who may use it, and what it may be used for. Each choice
 * saves as it is made; what the account is connected with is changed in the connect sheet.
 */
export function AccountRows({
  app,
  account,
  busy,
  said = [],
  onReconnect,
  onTest,
  onDisconnect,
  onLend,
  onSettings,
  onRemove,
  reload,
}: {
  readonly app: ConnectableApp;
  readonly account: AppAccountView;
  readonly busy: boolean;
  /** More of how it is now: when a channel last heard something. */
  readonly said?: readonly string[];
  /** Sign in again, or enter its keys again; absent for an app with neither. */
  readonly onReconnect?: (() => void) | undefined;
  readonly onTest?: (() => void) | undefined;
  readonly onDisconnect?: (() => void) | undefined;
  /** Asks before the account is lent to the people allowed here. */
  readonly onLend: () => void;
  /** Opens the settings of its own that it has. */
  readonly onSettings?: (() => void) | undefined;
  readonly onRemove?: (() => void) | undefined;
  readonly reload: () => void;
}) {
  const t = useT();
  const { client, workspaceId } = useWorkspace();
  const timeZone = useTimeZone();
  const { appId } = app;
  const { accountId } = account;
  const name = account.identity ?? account.label;
  /** Saves one choice and reads the app again, which says what the choice changed. */
  const saving =
    <T,>(save: (next: T) => Promise<Outcome<unknown>>) =>
    async (next: T): Promise<Outcome<unknown>> => {
      const saved = await save(next);
      if (saved.ok) reload();
      return saved;
    };
  const deeds: RowDeed[] = [];
  if (onReconnect !== undefined)
    deeds.push({ label: reconnectWords(app, account), name: `${reconnectWords(app, account)}: ${name}`, asks: true, onPress: onReconnect });
  if (onTest !== undefined) deeds.push({ label: t("apps.account.test"), name: `${t("apps.account.test")}: ${name}`, onPress: onTest });
  const more: MenuItem[] = [];
  if (onDisconnect !== undefined) more.push({ label: t("apps.account.disconnect"), danger: true, onSelect: onDisconnect });
  if (onRemove !== undefined) more.push({ label: t("apps.channel.remove"), danger: true, onSelect: onRemove });
  const { mailbox } = account;
  return (
    <>
      <ActionRow
        label={name}
        help={[
          ...(account.signedInAt === undefined
            ? []
            : [t("apps.account.signedIn", { day: localDayWithYear(account.signedInAt, timeZone) })]),
          ...(account.nextSignInBy === undefined ? [] : [`${signInByWords(account.nextSignInBy, timeZone)}.`]),
          ...(account.missingScopes.length === 0 ? [] : [t("apps.account.missingScopes")]),
          ...(app.source.kind === "channel" ? [] : usageLine(account, workspaceId)),
          ...(account.keptBy === undefined || account.keptBy.length === 0
            ? []
            : [t("apps.account.keptBy", { apps: andList(account.keptBy) })]),
          ...said,
        ].join(" ")}
        state={t(HEALTH_BADGE[account.health].textKey)}
        busy={busy}
        deeds={deeds as [] | [RowDeed] | [RowDeed, RowDeed]}
        more={more}
      />
      {account.setup === undefined || account.setup.lines.length === 0 ? null : (
        <ValueRow
          label={t("apps.account.setup")}
          help={
            <>
              {account.setup.lines.join(" ")}{" "}
              {account.setup.link === undefined ? null : (
                <a href={account.setup.link.url} target="_blank" rel="noopener noreferrer">
                  {account.setup.link.label}
                </a>
              )}
            </>
          }
        />
      )}
      {account.readOnly ? null : (
        <Sharing
          sharing={account.sharing}
          save={saving((next) => appActions.sharing(client, workspaceId, appId, accountId, next as AppSharing))}
        />
      )}
      {app.source.kind !== "mcp" || account.sharing !== "shared" ? null : (
        <Option
          label={t("apps.account.people")}
          help={t("apps.account.peopleHelp")}
          on={account.people}
          save={async (on) => {
            // Lending an account is asked first, saying whose it is; taking it back is not.
            if (!on) return saving(() => mcpActions.people(client, { id: accountId, name: app.name }, false, workspaceId))(on);
            onLend();
            return ASKED;
          }}
        />
      )}
      {account.receives === undefined ? null : (
        <Option
          label={t("apps.account.receive")}
          help={t("apps.account.receiveHelp")}
          on={account.receives}
          save={saving((on) => appActions.receive(client, workspaceId, appId, accountId, on))}
        />
      )}
      {mailbox === undefined ? null : (
        <Option
          label={t("apps.account.mailboxRead")}
          help={t("apps.account.mailboxReadHelp")}
          on={mailbox !== "off"}
          save={saving((on) => appActions.mailbox(client, workspaceId, appId, accountId, on ? "read" : "off"))}
        />
      )}
      {mailbox === undefined || mailbox === "off" ? null : (
        <Option
          label={t("apps.account.mailboxSend")}
          help={t("apps.account.mailboxSendHelp")}
          on={mailbox === "send"}
          save={saving((on) => appActions.mailbox(client, workspaceId, appId, accountId, on ? "send" : "read"))}
        />
      )}
      {account.calendar === undefined ? null : (
        <Option
          label={t("apps.account.calendar")}
          help={t("apps.account.calendarHelp")}
          on={account.calendar}
          save={saving((on) => appActions.calendar(client, workspaceId, appId, accountId, on))}
        />
      )}
      {onSettings === undefined ? null : (
        <ActionRow
          label={t("apps.account.settings")}
          help={andList(app.settings.filter((field) => !field.advanced).map((field) => field.label))}
          busy={busy}
          deeds={[
            { label: t("apps.account.settingsOpen"), name: `${t("apps.account.settingsOpen")}: ${name}`, asks: true, onPress: onSettings },
          ]}
        />
      )}
    </>
  );
}

/** Whose account it is: who may use it follows from that. */
function Sharing({ sharing, save }: { readonly sharing: AppSharing; readonly save: (next: string) => Promise<Outcome<unknown>> }) {
  const t = useT();
  const setting = useSetting<string>(sharing, save);
  return (
    <ChoiceRow
      label={t("apps.account.whoMayUse")}
      help={t(setting.value === "personal" ? "apps.account.personalHelp" : "apps.account.sharedHelp")}
      setting={setting}
    >
      <option value="personal">{t("apps.account.personal")}</option>
      <option value="shared">{t("apps.account.shared")}</option>
    </ChoiceRow>
  );
}

/** Something that is off until it is turned on for this account. */
export function Option({
  label,
  help,
  on,
  save,
}: {
  readonly label: string;
  readonly help?: string;
  readonly on: boolean;
  readonly save: (on: boolean) => Promise<Outcome<unknown>>;
}) {
  return <SwitchRow label={label} {...(help === undefined ? {} : { help })} setting={useSetting(on, save)} />;
}

/** What connecting it again is called: a sign-in, a setup to finish, or the same again. */
function reconnectWords(app: ConnectableApp, account: AppAccountView): string {
  if (account.health !== "not-set-up") return translateNow("apps.account.reconnect");
  if (!signsIn(app.auth)) return translateNow("apps.account.finishSetup");
  return translateNow(account.signedInAt === undefined ? "apps.account.signIn" : "apps.account.reconnect");
}

/** Where an account is used, as one sentence; which workspaces, only where there are others than the page's own. */
function usageLine({ workspaces, people }: AppAccountView, workspaceId: string): readonly string[] {
  if (workspaces.length === 0) return [translateNow(people ? "apps.account.usedByPeopleOnly" : "apps.account.notOffered")];
  if (workspaces.every((one) => one === workspaceId)) return people ? [translateNow("apps.account.usedByPeopleToo")] : [];
  return [translateNow(people ? "apps.account.usedInAndByPeople" : "apps.account.usedIn", { workspaces: workspaces.join(", ") })];
}
