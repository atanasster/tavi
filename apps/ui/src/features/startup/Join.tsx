import { useCallback, useEffect, useRef, useState } from "react";

import type { LinkKind, LinkLook, UiSignedInAnswer } from "@tavi/contracts";

import { translateNow, useT } from "../../lib/i18n.js";
import type { Outcome } from "../../lib/ipc.js";
import { localDay } from "../../lib/time.js";
import { Avatar } from "../../ui/Avatar.js";
import { Button } from "../../ui/Button.js";
import { Field } from "../../ui/Field.js";
import { Icon } from "../../ui/Icon.js";
import { NewPassword } from "../../ui/NewPassword.js";
import { Failure } from "../../ui/Parts.js";
import type { Accounts } from "./accounts.js";
import { SignInFrame } from "./SignInFrame.js";

/**
 * The page a link opens: an invite's, where somebody new gives a name and chooses a password, or the one an admin sent
 * somebody who forgot theirs. Whoever holds the link is told who made it, and a link that is over says why.
 */
export function Join({
  kind,
  token,
  home,
  accounts,
  onSignedIn,
  onLeave,
}: {
  readonly kind: LinkKind;
  /** Absent when the link lost part of itself on its way here. */
  readonly token: string | undefined;
  /** What the household calls its home, once it was named. */
  readonly home?: string | undefined;
  readonly accounts: Pick<Accounts, "look" | "join" | "reset">;
  readonly onSignedIn: (answer: UiSignedInAnswer) => void;
  /** To the sign-in page, for somebody who has an account or whose link is over. */
  readonly onLeave: () => void;
}) {
  const t = useT();
  const [looked, setLooked] = useState<Outcome<LinkLook>>();
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [keep, setKeep] = useState(true);
  const [working, setWorking] = useState(false);
  const [failure, setFailure] = useState<string>();
  const [missing, setMissing] = useState<"name" | "password">();
  const nameField = useRef<HTMLInputElement>(null);
  const passwordField = useRef<HTMLInputElement>(null);
  const invite = kind === "invite";
  const look = useCallback(async (): Promise<void> => {
    setLooked(undefined);
    // Nothing to ask of a link that is not whole.
    const answer: Outcome<LinkLook> =
      token === undefined ? { ok: false, code: "NOT_FOUND", message: translateNow("join.notWholeWhy") } : await accounts.look(token);
    setLooked(answer);
    if (answer.ok) setName(answer.value.name);
  }, [accounts, token]);
  useEffect(() => void look(), [look]);
  useEffect(() => {
    document.title = t(invite ? "join.tabTitle" : "join.reset.tabTitle");
  }, [t, invite]);
  useEffect(() => {
    if (looked?.ok === true) passwordField.current?.focus();
  }, [looked]);

  const submit = async (): Promise<void> => {
    if (working || token === undefined) return;
    const called = name.trim();
    const without = called === "" ? "name" : password === "" ? "password" : undefined;
    setMissing(without);
    if (without !== undefined) {
      setFailure(undefined);
      (without === "name" ? nameField : passwordField).current?.focus();
      return;
    }
    setWorking(true);
    setFailure(undefined);
    const outcome = await (invite ? accounts.join({ token, name: called, password, keep }) : accounts.reset({ token, password, keep }));
    if (outcome.ok) {
      onSignedIn(outcome.value);
      return;
    }
    setWorking(false);
    setFailure(outcome.message);
  };

  const leave = (
    <Button variant="link" onClick={onLeave}>
      {t("join.signIn")}
    </Button>
  );
  if (looked === undefined)
    return (
      <SignInFrame home={home}>
        <p role="status">{t("join.looking")}</p>
      </SignInFrame>
    );
  if (!looked.ok) {
    // One that was looked up and is no good stays so; one that could not be looked up may still be good.
    const over = looked.code !== undefined;
    return (
      <SignInFrame home={home}>
        <h1 className="sign-in-title">{t(token === undefined ? "join.notWhole" : over ? "join.over" : "join.unchecked")}</h1>
        <Failure>{looked.message}</Failure>
        {over ? null : (
          <Button variant="primary" onClick={() => void look()}>
            {t("ui.boundary.tryAgain")}
          </Button>
        )}
        {leave}
      </SignInFrame>
    );
  }
  const { invitedBy, expiresAt } = looked.value;
  return (
    <SignInFrame home={home}>
      {invitedBy === undefined ? null : (
        <p className="join-by muted">
          <Avatar name={invitedBy} />
          {t(invite ? "join.invitedBy" : "join.reset.sentBy", { name: invitedBy })}
        </p>
      )}
      <h1 className="sign-in-title">
        {invite ? (home === undefined ? t("join.title") : t("join.titleHome", { home })) : t("join.reset.title", { name })}
      </h1>
      <p className="join-lead muted">{t(invite ? "join.lead" : "join.reset.lead")}</p>
      <form
        className="sign-in-form"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        {invite ? (
          <Field label={t("join.name")} error={missing === "name" ? t("signIn.nameMissing") : undefined}>
            <input
              ref={nameField}
              name="username"
              value={name}
              autoComplete="username"
              autoCapitalize="words"
              spellCheck={false}
              onChange={(event) => setName(event.target.value)}
            />
          </Field>
        ) : (
          // Not shown: a password manager keeps the new password by the name beside it.
          <input
            className="visually-hidden"
            name="username"
            value={name}
            autoComplete="username"
            readOnly
            tabIndex={-1}
            aria-hidden="true"
          />
        )}
        <NewPassword
          label={t("join.password")}
          value={password}
          onChange={setPassword}
          error={missing === "password" ? t("signIn.passwordMissing") : undefined}
          inputRef={passwordField}
        />
        <label className="sign-in-keep">
          <input type="checkbox" checked={keep} onChange={(event) => setKeep(event.target.checked)} />
          <span>{t("signIn.keep")}</span>
        </label>
        <Failure message={failure} />
        <Button variant="primary" type="submit" className="sign-in-submit" disabled={working}>
          {t(working ? "join.working" : invite ? "join.submit" : "join.reset.submit")}
        </Button>
      </form>
      {invite ? (
        <p className="join-note">
          <Icon name="shield" />
          <span>
            <strong>{t("join.private")}</strong> {t("join.privateNote")}
          </span>
        </p>
      ) : null}
      <p className="sign-in-foot muted">{invite ? t("join.until", { date: localDay(expiresAt, undefined) }) : t("join.reset.until")}</p>
      {leave}
    </SignInFrame>
  );
}
