import { Suspense, useEffect, useId, useRef, useState } from "react";

import type { UiSignedInAnswer } from "@tavi/contracts";

import { useT } from "../../lib/i18n.js";
import { Avatar } from "../../ui/Avatar.js";
import { Button } from "../../ui/Button.js";
import { Command } from "../../ui/Command.js";
import { FieldParts } from "../../ui/Field.js";
import { Icon } from "../../ui/Icon.js";
import { Failure, Notice } from "../../ui/Parts.js";
import { withParts } from "../../ui/with-parts.js";
import type { Accounts } from "./accounts.js";
import { KeptUsername } from "../../ui/KeptUsername.js";
import { lazyModule } from "../../ui/lazy-module.js";
import { ViewBoundary } from "../../ui/ViewBoundary.js";
import { SignInFrame } from "./SignInFrame.js";

/** Its own chunk, as the join page is: most browsers sign in with a password. */
const codePage = lazyModule(() => import("./UseCode.js").then((module) => module.UseCode));

/**
 * The page of a browser nobody is signed in on: "Who's here?", a tile for each name that signed in on it before, and a
 * password. A browser Tavi has not seen asks for the name: no stranger is shown who lives here.
 */
export function SignIn({
  names,
  notice,
  home,
  code,
  accounts,
  onSignedIn,
}: {
  /** The names that signed in on this browser before. */
  readonly names: readonly string[];
  /** Why the page asks, when it was open a moment ago. */
  readonly notice?: string | undefined;
  /** What the household calls its home, once it was named. */
  readonly home?: string | undefined;
  /** The code the page's address brought, from another of somebody's devices; the code is asked for then, and not a password. */
  readonly code?: string | undefined;
  readonly accounts: Pick<Accounts, "signIn" | "pair" | "paired">;
  readonly onSignedIn: (answer: UiSignedInAnswer) => void;
}) {
  const t = useT();
  const [byCode, setByCode] = useState(code !== undefined);
  /** The tile picked; none, and the name is typed. */
  const [picked, setPicked] = useState(names[0]);
  const [typed, setTyped] = useState("");
  const [password, setPassword] = useState("");
  const [keep, setKeep] = useState(true);
  const [working, setWorking] = useState(false);
  const [failure, setFailure] = useState<{ readonly field: "name" | "password"; readonly message: string }>();
  const failureId = useId();
  const noticeId = useId();
  const nameField = useRef<HTMLInputElement>(null);
  const passwordField = useRef<HTMLInputElement>(null);
  useEffect(() => {
    (picked === undefined ? nameField : passwordField).current?.focus();
  }, [picked, byCode]);
  useEffect(() => {
    document.title = t("signIn.tabTitle");
  }, [t]);
  const name = picked ?? typed.trim();
  const pick = (next: string | undefined): void => {
    setPicked(next);
    setPassword("");
    setFailure(undefined);
  };
  const submit = async (): Promise<void> => {
    if (working) return;
    if (name === "" || password === "") {
      setFailure(
        name === "" ? { field: "name", message: t("signIn.nameMissing") } : { field: "password", message: t("signIn.passwordMissing") },
      );
      (name === "" ? nameField : passwordField).current?.focus();
      return;
    }
    setWorking(true);
    setFailure(undefined);
    const outcome = await accounts.signIn({ name, password, keep });
    if (outcome.ok) {
      onSignedIn(outcome.value);
      return;
    }
    setWorking(false);
    setFailure({ field: "password", message: outcome.message });
    passwordField.current?.select();
  };
  /** What a screen reader hears with a field: why the page asks, and what was wrong with the field. */
  const said = (field: "name" | "password", first: boolean) => {
    const wrong = failure?.field === field;
    const ids = [first && notice !== undefined ? noticeId : undefined, wrong ? failureId : undefined].filter(Boolean).join(" ");
    return { "aria-describedby": ids === "" ? undefined : ids, "aria-invalid": wrong ? (true as const) : undefined };
  };
  if (byCode)
    return (
      <SignInFrame home={home}>
        <ViewBoundary resetKey="code" what="page" onRetry={codePage.retry}>
          <Suspense fallback={null}>
            <codePage.Route code={code} accounts={accounts} onSignedIn={onSignedIn} onLeave={() => setByCode(false)} />
          </Suspense>
        </ViewBoundary>
      </SignInFrame>
    );
  return (
    <SignInFrame home={home}>
      <h1 className="sign-in-title">{t(names.length === 0 ? "signIn.title" : "signIn.who")}</h1>
      {notice === undefined ? null : <Notice id={noticeId}>{notice}</Notice>}
      {names.length === 0 ? null : (
        <ul className="sign-in-people list-reset" aria-label={t("signIn.people")}>
          {names.map((one) => (
            <li key={one}>
              <Button variant="bare" className="sign-in-person" aria-pressed={one === picked} disabled={working} onClick={() => pick(one)}>
                <Avatar name={one} large />
                <span className="sign-in-name">{one}</span>
              </Button>
            </li>
          ))}
          <li>
            <Button
              variant="bare"
              className="sign-in-person"
              aria-pressed={picked === undefined}
              disabled={working}
              onClick={() => pick(undefined)}
            >
              <span className="avatar avatar-lg avatar-other" aria-hidden="true">
                <Icon name="plus" />
              </span>
              <span className="sign-in-name">{t("signIn.someoneElse")}</span>
            </Button>
          </li>
        </ul>
      )}
      <form
        className="sign-in-form"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        {picked === undefined ? (
          <FieldParts label={t("signIn.name")}>
            <input
              ref={nameField}
              name="username"
              value={typed}
              autoComplete="username"
              {...said("name", true)}
              autoCapitalize="words"
              spellCheck={false}
              onChange={(event) => setTyped(event.target.value)}
            />
          </FieldParts>
        ) : (
          // Not shown: a password manager saves and fills by the name beside the password.
          <KeptUsername name={picked} />
        )}
        <FieldParts label={picked === undefined ? t("signIn.password") : t("signIn.passwordOf", { name: picked })}>
          <input
            ref={passwordField}
            name="password"
            type="password"
            value={password}
            autoComplete="current-password"
            {...said("password", picked !== undefined)}
            onChange={(event) => setPassword(event.target.value)}
          />
        </FieldParts>
        <label className="sign-in-keep">
          <input type="checkbox" checked={keep} onChange={(event) => setKeep(event.target.checked)} />
          <span>{t("signIn.keep")}</span>
        </label>
        {failure === undefined ? null : <Failure id={failureId}>{failure.message}</Failure>}
        <Button variant="primary" type="submit" className="sign-in-submit" disabled={working}>
          {t(working ? "signIn.working" : "signIn.submit")}
        </Button>
      </form>
      <Button variant="link" disabled={working} onClick={() => setByCode(true)}>
        {t("signIn.useCode")}
      </Button>
      <p className="sign-in-foot muted">{withParts(t("signIn.forgot"), { command: <Command>tavi people password</Command> })}</p>
    </SignInFrame>
  );
}
