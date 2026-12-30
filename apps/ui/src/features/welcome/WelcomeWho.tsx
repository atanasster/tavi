import { useEffect, useRef, useState, type ReactNode } from "react";

import { OPERATOR_NAME_MAX, type HubMode, type HubStatus } from "@tavi/contracts";

import { useT } from "../../lib/i18n.js";
import type { SettingsClient } from "../../lib/ipc.js";
import { Button } from "../../ui/Button.js";
import { Command } from "../../ui/Command.js";
import { FieldParts } from "../../ui/Field.js";
import { Icon, type IconName } from "../../ui/Icon.js";
import { NewPassword } from "../../ui/NewPassword.js";
import { Failure, Notice } from "../../ui/Parts.js";
import { QrCode } from "../../ui/QrCode.js";
import { withParts } from "../../ui/with-parts.js";
import { AddressList } from "../settings/AddressList.js";
import { surestFirst } from "../settings/link-addresses.js";
import { askHub } from "./hub-api.js";

/**
 * "Who will use Tavi here?", before setup's steps: one person on this computer, or the household, whose first account
 * is made here. Only a page opened from a terminal link gets this far: nobody signed in may turn the hub on.
 */
export function WhoStep({
  client,
  hub,
  onRead,
  onChosen,
}: {
  readonly client: SettingsClient;
  readonly hub: HubStatus;
  /** The hub as the owner says it is now, which a terminal may have changed since. */
  readonly onRead: (hub: HubStatus) => void;
  /** Answered. `switched`: people sign in from now on, or no longer do, so the page has to load again. */
  readonly onChosen: (hub: HubStatus, switched: boolean) => void;
}) {
  const t = useT();
  /** As the page was loaded: what is around it goes by this until it loads again. */
  const [loadedAs] = useState(hub.mode);
  const [chosen, setPicked] = useState<HubMode>();
  const picked = chosen ?? hub.mode;
  const [page, setPage] = useState<"who" | "account">("who");
  /** The hub as turned on here: where the household finds it is shown before going on. */
  const [on, setOn] = useState<HubStatus>();
  const [working, setWorking] = useState(false);
  const [failure, setFailure] = useState<string>();
  const heading = useRef<HTMLHeadingElement>(null);
  const shown = on === undefined ? page : "reach";
  useEffect(() => {
    heading.current?.focus();
  }, [shown]);

  const send = async (payload: Parameters<typeof askHub>[1]): Promise<void> => {
    setWorking(true);
    setFailure(undefined);
    // Looked at first: a hub turned on or off meanwhile is shown, never undone by a choice made before it.
    const before = await askHub(client, { action: "status" });
    if (before.ok && before.value.mode !== hub.mode) {
      setWorking(false);
      setPage("who");
      onRead(before.value);
      return;
    }
    const answer = await askHub(client, payload);
    if (answer.ok) {
      setWorking(false);
      if (answer.value.mode === "hub") setOn(answer.value);
      else onChosen(answer.value, loadedAs === "hub");
      return;
    }
    // It may have been done all the same, whole or in part: go on from what is there now.
    const after = await askHub(client, { action: "status" });
    setWorking(false);
    if (after.ok) onRead(after.value);
    if (after.ok && after.value.mode === "hub" && payload.action === "on") {
      setOn(after.value);
      return;
    }
    setFailure(answer.message);
    if (after.ok && after.value.admin.hasPassword) setPage("who");
  };
  const onward = (): void => {
    if (working) return;
    if (picked === hub.mode && hub.chosen) onChosen(hub, hub.mode !== loadedAs);
    else if (picked === "solo") void send({ action: "off" });
    else if (hub.admin.hasPassword) void send({ action: "on" });
    else setPage("account");
  };
  const refused = failure === undefined ? null : <Failure>{failure}</Failure>;
  const title = (text: string): ReactNode => (
    <h1 id="welcome-who" ref={heading} tabIndex={-1}>
      {text}
    </h1>
  );

  if (on !== undefined)
    return <Reach on={on} title={title(t("welcome.reach.title"))} onContinue={() => onChosen(on, loadedAs !== "hub")} />;
  if (page === "account")
    return (
      <Account
        hub={hub}
        title={title(t("welcome.account.title"))}
        working={working}
        refused={failure}
        onBack={() => {
          setFailure(undefined);
          setPage("who");
        }}
        onCreate={(account) => void send({ action: "on", ...account })}
      />
    );
  return (
    <section className="welcome welcome-solo welcome-who" aria-labelledby="welcome-who">
      {title(t("welcome.who.title"))}
      <p className="welcome-body">{t("welcome.who.lead")}</p>
      <div className="welcome-who-cards">
        <Choice
          icon="keyboard"
          title={t("welcome.who.solo")}
          lead={t("welcome.who.soloLead")}
          points={[t("welcome.who.solo.here"), t("welcome.who.solo.one"), t("welcome.who.solo.later")]}
          picked={picked === "solo"}
          onPick={() => setPicked("solo")}
        />
        <Choice
          icon="house"
          title={t("welcome.who.hub")}
          lead={t("welcome.who.hubLead")}
          points={[t("welcome.who.hub.own"), t("welcome.who.hub.share"), t("welcome.who.hub.invite")]}
          picked={picked === "hub"}
          onPick={() => setPicked("hub")}
        />
      </div>
      <p className="hint">
        {picked === "hub"
          ? hub.admin.hasPassword
            ? t("welcome.who.hubKnown", { name: hub.admin.name })
            : t("welcome.who.hubNext")
          : withParts(t(hub.mode === "hub" ? "welcome.who.soloOff" : "welcome.who.soloNext"), { command: <Command>tavi hub on</Command> })}
      </p>
      {picked === "hub" ? <DevicesThen devices={hub.devices} /> : null}
      {refused}
      <div className="actions">
        <Button variant="primary" onClick={onward}>
          {t("welcome.action.continue")}
        </Button>
      </div>
    </section>
  );
}

/** What the devices here answer as once people have accounts: said before that is agreed to. */
function DevicesThen({ devices = [] }: Pick<HubStatus, "devices">) {
  const t = useT();
  if (devices.length === 0) return null;
  return (
    <div className="notice">
      <p>{t("welcome.who.devices")}</p>
      <ul>
        {devices.map(({ name, of }) => {
          const device = name ?? t("welcome.who.device.own");
          return (
            <li key={name ?? ""}>
              {of === undefined ? t("welcome.who.device.everyone", { device }) : t("welcome.who.device.of", { device, name: of })}
            </li>
          );
        })}
      </ul>
      <p>{t("welcome.who.devicesLater")}</p>
    </div>
  );
}

function Choice({
  icon,
  title,
  lead,
  points,
  picked,
  onPick,
}: {
  readonly icon: IconName;
  readonly title: string;
  readonly lead: string;
  readonly points: readonly string[];
  readonly picked: boolean;
  readonly onPick: () => void;
}) {
  return (
    <Button variant="bare" className="welcome-who-card" aria-pressed={picked} onClick={onPick}>
      <span className="welcome-who-head">
        <Icon name={icon} />
        <span className="welcome-who-dot" aria-hidden="true" />
      </span>
      <span className="welcome-who-title">{title}</span>
      <span className="muted">{lead}</span>
      <Points points={points} />
    </Button>
  );
}

/** Short points with a check before each: in a button, where a list may not stand. */
const Points = ({ points }: { readonly points: readonly string[] }) => (
  <span className="welcome-who-points">
    {points.map((point) => (
      <span key={point}>
        <Icon name="check" size="sm" /> {point}
      </span>
    ))}
  </span>
);

interface NewAccount {
  readonly name: string;
  readonly password: string;
  readonly home?: string;
}

/** The first account: the main admin's, whose chats and memory are the ones already here. */
function Account({
  hub,
  title,
  working,
  refused,
  onBack,
  onCreate,
}: {
  readonly hub: HubStatus;
  readonly title: ReactNode;
  readonly working: boolean;
  /** Why the owner refused it. */
  readonly refused: string | undefined;
  readonly onBack: () => void;
  readonly onCreate: (account: NewAccount) => void;
}) {
  const t = useT();
  const [name, setName] = useState(hub.admin.name);
  const [password, setPassword] = useState("");
  const [home, setHome] = useState(hub.home ?? "");
  const [missing, setMissing] = useState<"name" | "password">();
  const nameField = useRef<HTMLInputElement>(null);
  const passwordField = useRef<HTMLInputElement>(null);
  const submit = (): void => {
    if (working) return;
    const [who, where] = [name.trim(), home.trim()];
    const lacks = who === "" ? "name" : password === "" ? "password" : undefined;
    setMissing(lacks);
    if (lacks !== undefined) {
      (lacks === "name" ? nameField : passwordField).current?.focus();
      return;
    }
    onCreate({ name: who, password, ...(where === "" ? {} : { home: where }) });
  };
  // Refused: back to the password, which is nearly always what it was about.
  useEffect(() => {
    if (refused === undefined) return;
    passwordField.current?.focus();
    passwordField.current?.select();
  }, [refused]);
  return (
    <section className="welcome welcome-solo welcome-who" aria-labelledby="welcome-who">
      {title}
      <p className="welcome-body">{t("welcome.account.lead")}</p>
      <div className="welcome-who-cards">
        <form
          id="welcome-account"
          className="welcome-account"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          <FieldParts
            label={t("welcome.account.name")}
            hint={t("welcome.account.nameHint")}
            hintClassName="hint"
            error={missing === "name" ? t("signIn.nameMissing") : undefined}
          >
            <input
              ref={nameField}
              name="username"
              value={name}
              autoComplete="username"
              maxLength={OPERATOR_NAME_MAX}
              readOnly={working}
              onChange={(event) => setName(event.target.value)}
            />
          </FieldParts>
          <NewPassword
            label={t("signIn.password")}
            value={password}
            onChange={setPassword}
            inputRef={passwordField}
            readOnly={working}
            error={missing === "password" ? t("signIn.passwordMissing") : refused}
          />
          <FieldParts label={t("welcome.account.home")} hint={t("welcome.account.homeHint")} hintClassName="hint">
            <input
              name="home"
              value={home}
              autoComplete="off"
              maxLength={OPERATOR_NAME_MAX}
              placeholder={t("welcome.account.homeExample")}
              readOnly={working}
              onChange={(event) => setHome(event.target.value)}
            />
          </FieldParts>
        </form>
        <div className="welcome-account-notes">
          <h2>{t("welcome.account.can")}</h2>
          <Points points={[t("welcome.account.can.people"), t("welcome.account.can.models"), t("welcome.account.can.reach")]} />
          <h2>{t("welcome.account.never")}</h2>
          <p>{t("welcome.account.never.chats")}</p>
          <Notice>{t("welcome.account.kept")}</Notice>
        </div>
      </div>
      <div className="actions">
        <Button variant="ghost" onClick={onBack}>
          {t("welcome.action.back")}
        </Button>
        <Button variant="primary" type="submit" form="welcome-account">
          {t(working ? "welcome.account.working" : "welcome.account.create")}
        </Button>
      </div>
    </section>
  );
}

/** The hub just turned on: where the household's other devices find it. */
function Reach({ on, title, onContinue }: { readonly on: HubStatus; readonly title: ReactNode; readonly onContinue: () => void }) {
  const t = useT();
  const urls = on.open.length > 0 ? on.open : on.urls;
  const [surest] = surestFirst(on.open);
  return (
    <section className="welcome welcome-solo welcome-who" aria-labelledby="welcome-who">
      {title}
      {urls.length === 0 ? (
        <p className="welcome-body">{t("welcome.reach.none")}</p>
      ) : (
        <>
          <p className="welcome-body">
            {t(surest === undefined ? "welcome.reach.openOnly" : "welcome.reach.open", { name: on.admin.name })}
          </p>
          <div className="pairing-layout">
            {surest === undefined ? null : <QrCode value={surest} label={t("settings.access.qrLabel", { url: surest })} />}
            <div className="pairing-details">
              <AddressList urls={urls} />
              {surest === undefined ? null : <p className="hint">{t("welcome.reach.scan")}</p>}
            </div>
          </div>
          {on.open.length > 0 ? null : (
            <Notice role="status">{withParts(t("welcome.reach.closed"), { command: <Command>tavi hub status</Command> })}</Notice>
          )}
        </>
      )}
      <p className="hint">{t("welcome.reach.plain")}</p>
      <div className="actions">
        <Button variant="primary" onClick={onContinue}>
          {t("welcome.action.continue")}
        </Button>
      </div>
    </section>
  );
}
