import { useState, type ReactNode } from "react";

import { IPC_PASSWORD_NEEDED, type PeoplePayload } from "@tavi/contracts";

import { translateNow, useT } from "../../lib/i18n.js";
import { ask, type Outcome } from "../../lib/ipc.js";
import { Button } from "../../ui/Button.js";
import { Field } from "../../ui/Field.js";
import { Failure } from "../../ui/Parts.js";
import { Modal } from "../../ui/Modal.js";
import { useWorkspace } from "../shell/Workspace.js";

/** One of an admin's `people` requests, sent; it answers once the owner has, the password asked for when it wants one. */
export type AskHousehold = <T>(payload: PeoplePayload) => Promise<Outcome<T>>;

interface Asking {
  readonly payload: PeoplePayload;
  readonly settle: (outcome: Outcome<unknown>) => void;
}

/**
 * An admin's changes to the household's people. An admin who signed in on this device a while ago gives their password
 * again: `dialog`, which the view draws, asks for it and sends the same change once more.
 */
export function useHousehold(): { readonly askHousehold: AskHousehold; readonly dialog: ReactNode } {
  const { client } = useWorkspace();
  const [asking, setAsking] = useState<Asking>();
  const askHousehold: AskHousehold = async <T,>(payload: PeoplePayload): Promise<Outcome<T>> => {
    const answer = await ask<T>(client, "people", payload);
    if (answer.ok || answer.code !== IPC_PASSWORD_NEEDED) return answer;
    return await new Promise((settle) => setAsking({ payload, settle: settle as Asking["settle"] }));
  };
  const settled = (outcome: Outcome<unknown>): void => {
    asking?.settle(outcome);
    setAsking(undefined);
  };
  return { askHousehold, dialog: asking === undefined ? null : <PasswordAgain payload={asking.payload} onSettled={settled} /> };
}

/** The codes a wrong password is refused with, or one of too many: the dialog stays for another. */
const TRY_AGAIN: ReadonlySet<string | undefined> = new Set(["NOT_AUTHORIZED", "RATE_LIMITED", IPC_PASSWORD_NEEDED]);

function PasswordAgain({ payload, onSettled }: { readonly payload: PeoplePayload; readonly onSettled: Asking["settle"] }) {
  const t = useT();
  const { client } = useWorkspace();
  const [password, setPassword] = useState("");
  const [working, setWorking] = useState(false);
  const [failure, setFailure] = useState<string>();
  const submit = async (): Promise<void> => {
    if (working || password === "") return;
    setWorking(true);
    setFailure(undefined);
    const answer = await ask<unknown>(client, "people", { ...payload, password });
    if (answer.ok || !TRY_AGAIN.has(answer.code)) {
      onSettled(answer);
      return;
    }
    setWorking(false);
    setFailure(answer.message);
  };
  return (
    <Modal
      title={t("settings.household.passwordTitle")}
      busy={working}
      onClose={() => onSettled({ ok: false, message: translateNow("settings.household.unchanged") })}
    >
      <form
        className="form"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <p>{t("settings.household.passwordWhy")}</p>
        <Field label={t("settings.household.password")}>
          <input
            name="password"
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
          />
        </Field>
        <Failure message={failure} />
        <div className="actions">
          <Button variant="primary" type="submit" disabled={working || password === ""}>
            {t("settings.household.passwordSubmit")}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
