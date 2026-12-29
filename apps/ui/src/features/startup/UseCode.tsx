import { useEffect, useId, useRef, useState } from "react";

import { readSignInCode, type SignInClaimResult, type UiSignedInAnswer } from "@tavi/contracts";

import { delay } from "../../lib/delay.js";
import { useT } from "../../lib/i18n.js";
import { Button } from "../../ui/Button.js";
import { FieldParts } from "../../ui/Field.js";
import { Failure } from "../../ui/Parts.js";
import { shownPairingCode } from "../../ui/QrCode.js";
import type { Accounts } from "./accounts.js";

/** How often the page asks whether the other device allowed this one. */
const ASK_EVERY_MS = 1_500;

/** Signing in with a code from a device its person is signed in on: the code, then their yes over there. */
export function UseCode({
  code: given = "",
  accounts,
  onSignedIn,
  onLeave,
}: {
  /** The code a scanned link brought. */
  readonly code?: string | undefined;
  readonly accounts: Pick<Accounts, "pair" | "paired">;
  readonly onSignedIn: (answer: UiSignedInAnswer) => void;
  /** To the name and the password. */
  readonly onLeave: () => void;
}) {
  const t = useT();
  const [typed, setTyped] = useState(shownPairingCode(given));
  const [keep, setKeep] = useState(true);
  const [working, setWorking] = useState(false);
  const [failure, setFailure] = useState<string>();
  const [waiting, setWaiting] = useState<SignInClaimResult>();
  const failureId = useId();
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (waiting === undefined) field.current?.focus();
  }, [waiting]);

  const submit = async (): Promise<void> => {
    if (working) return;
    const code = readSignInCode(typed);
    if (code === undefined) {
      setFailure(t("signIn.code.missing"));
      field.current?.focus();
      return;
    }
    setWorking(true);
    setFailure(undefined);
    const answer = await accounts.pair({ code, keep });
    setWorking(false);
    if (answer.ok) setWaiting(answer.value);
    else setFailure(answer.message);
  };

  useEffect(() => {
    if (waiting === undefined) return undefined;
    let here = true;
    void (async () => {
      while (here) {
        await delay(ASK_EVERY_MS);
        if (!here) return;
        const answer = await accounts.paired(waiting.claim);
        if (!here) return;
        // Not reached: it may still be allowed, so it is asked again.
        if (answer.ok ? "waiting" in answer.value : answer.code === undefined) continue;
        if (answer.ok && "secret" in answer.value) onSignedIn(answer.value);
        else if (!answer.ok) {
          setWaiting(undefined);
          setTyped("");
          setFailure(answer.message);
        }
        return;
      }
    })();
    return () => {
      here = false;
    };
    // One wait for each code given.
  }, [waiting]);

  const leave = (
    <Button variant="link" onClick={onLeave}>
      {t("signIn.code.withPassword")}
    </Button>
  );
  if (waiting !== undefined)
    return (
      <>
        <h1 className="sign-in-title">{t("signIn.code.waiting")}</h1>
        <p className="join-lead" role="status">
          {t("signIn.code.waitingWhy", { name: waiting.name })}
        </p>
        {leave}
      </>
    );
  return (
    <>
      <h1 className="sign-in-title">{t("signIn.code.title")}</h1>
      {/* A scanned code came from there already. */}
      {given === "" ? <p className="join-lead">{t("signIn.code.lead")}</p> : null}
      <form
        className="sign-in-form"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <FieldParts label={t("signIn.code.label")}>
          <input
            ref={field}
            name="code"
            value={typed}
            autoComplete="one-time-code"
            autoCapitalize="characters"
            spellCheck={false}
            aria-describedby={failure === undefined ? undefined : failureId}
            aria-invalid={failure === undefined ? undefined : true}
            onChange={(event) => setTyped(event.target.value.toUpperCase())}
          />
        </FieldParts>
        <label className="sign-in-keep">
          <input type="checkbox" checked={keep} onChange={(event) => setKeep(event.target.checked)} />
          <span>{t("signIn.keep")}</span>
        </label>
        {failure === undefined ? null : <Failure id={failureId}>{failure}</Failure>}
        <Button variant="primary" type="submit" className="sign-in-submit" disabled={working}>
          {t("signIn.code.submit")}
        </Button>
      </form>
      {leave}
    </>
  );
}
