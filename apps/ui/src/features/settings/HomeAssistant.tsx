import { useEffect, useRef, useState } from "react";

import type { ThingsConnecting, ThingsList, ThingsSystems } from "@tavi/contracts";

import { usePoll } from "../../hooks/use-poll.js";
import { translateCore, useT } from "../../lib/i18n.js";
import { Button } from "../../ui/Button.js";
import { Confirm } from "../../ui/Confirm.js";
import { Field } from "../../ui/Field.js";
import { Failure, Notice } from "../../ui/Parts.js";
import type { AskThings } from "./use-things.js";

const LOOK_MS = 1_000;
/** Its things are there some moments after it let Tavi in; one that is slower brings them to the list of the home. */
const THINGS_WITHIN_LOOKS = 10;
/** It is asked whether it is one, and may be asleep. */
const CONNECT_WAIT_MS = 30_000;

/** Its page in a window of its own, cut off from this one. */
const open = (page: string): void => void window.open(page, "_blank", "popup,noopener,noreferrer,width=560,height=720");

/**
 * Lets Tavi in at the home's Home Assistant: a person signs in on its own page, in another window, and what it has is there to
 * check. Whoever closed this meanwhile finds it as it is.
 */
export function HomeAssistant({
  list,
  found,
  askThings,
  onList,
  onIn,
}: {
  readonly list: ThingsList | undefined;
  readonly found: ThingsSystems["found"];
  readonly askThings: AskThings;
  readonly onList: (list: ThingsList) => void;
  /** It let Tavi in, and what it has waits. */
  readonly onIn: (list: ThingsList) => void;
}) {
  const t = useT();
  const kept = list?.homeAssistant;
  const [typed, setTyped] = useState<string>();
  const [page, setPage] = useState<string>();
  const [isIn, setIn] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const [isLeaving, setLeaving] = useState(false);
  const url = typed ?? kept?.url ?? found[0]?.url ?? "";
  const begun = useRef(askThings);
  begun.current = askThings;
  useEffect(() => {
    let isHere = true;
    void begun.current<ThingsConnecting>({ action: "connecting" }).then((now) => {
      if (isHere && now.ok && now.value.how === "waiting") setPage(now.value.page);
    });
    return () => void (isHere = false);
  }, []);
  const connect = async (): Promise<void> => {
    if (busy || url.trim() === "") return;
    setBusy(true);
    setProblem(undefined);
    const answer = await askThings<ThingsConnecting>(
      { action: "connect", url: url.trim(), origin: window.location.origin },
      { timeoutMs: CONNECT_WAIT_MS },
    );
    setBusy(false);
    if (!answer.ok) return setProblem(answer.message);
    setPage(answer.value.page);
    if (answer.value.page !== undefined) open(answer.value.page);
  };
  const leaves = (isSo: boolean): void => {
    setProblem(undefined);
    setLeaving(isSo);
  };
  const looks = useRef(0);
  const isOut = useRef(false);
  usePoll(
    (alive) => {
      if (isOut.current) return;
      isOut.current = true;
      void (async () => {
        const now = await askThings<ThingsConnecting>({ action: "connecting" });
        if (!alive() || !now.ok || now.value.how === "waiting") return;
        if (now.value.how !== "done") {
          setPage(undefined);
          setIn(false);
          return setProblem(translateCore(`things.connect.${now.value.why ?? "failed"}`));
        }
        setIn(true);
        const its = await askThings<ThingsList>({ action: "list" });
        if (!alive() || !its.ok) return;
        looks.current += 1;
        const hasCome = its.value.homeAssistant?.how === "there" && its.value.things.some(({ isNew }) => isNew === true);
        if (hasCome || looks.current >= THINGS_WITHIN_LOOKS) onIn(its.value);
      })().finally(() => (isOut.current = false));
    },
    LOOK_MS,
    { enabled: page !== undefined },
  );
  if (page !== undefined)
    return (
      <>
        <p role="status">{translateCore(isIn ? "things.assistant.looks" : "things.assistant.waitsAbout")}</p>
        {isIn ? null : (
          <>
            <a href={page} target="_blank" rel="noopener noreferrer">
              {translateCore("things.assistant.open")}
            </a>
            <div className="actions">
              <Button variant="ghost" onClick={() => setPage(undefined)}>
                {translateCore("things.assistant.another")}
              </Button>
            </div>
          </>
        )}
      </>
    );
  if (isLeaving)
    return (
      <Confirm
        title={translateCore("things.assistant.leave")}
        message={translateCore("things.assistant.leaveAbout")}
        action={translateCore("things.assistant.leave")}
        onClose={() => leaves(false)}
        onConfirm={async () => {
          const answer = await askThings<ThingsList>({ action: "disconnect" });
          if (!answer.ok) {
            setProblem(answer.message);
            return false;
          }
          onList(answer.value);
          return true;
        }}
      >
        <Failure message={problem} />
      </Confirm>
    );
  return (
    <form
      className="form"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void connect();
      }}
    >
      {kept === undefined ? (
        <p>
          <strong>{translateCore("things.assistant.lead")}</strong> {translateCore("things.assistant.about")}
        </p>
      ) : (
        <Notice>{translateCore(`things.assistant.${kept.how}`)}</Notice>
      )}
      <Field
        label={translateCore("things.assistant.address")}
        hint={translateCore(
          typed === undefined && kept === undefined && found.length > 0 ? "things.assistant.found" : "things.assistant.addressAbout",
        )}
        error={problem}
      >
        <input name="address" type="url" value={url} maxLength={512} autoComplete="off" onChange={({ target }) => setTyped(target.value)} />
      </Field>
      {found.length < 2 ? null : (
        <div className="actions">
          {found.map((one) => (
            <Button key={one.url} size="sm" onClick={() => setTyped(one.url)}>
              {one.name ?? one.url}
            </Button>
          ))}
        </div>
      )}
      {kept === undefined ? (
        <>
          <h3>{translateCore("things.assistant.next")}</h3>
          <ol className="next-steps">
            <li>
              {translateCore("things.assistant.signs")} <span className="setting-help">{translateCore("things.assistant.signsAbout")}</span>
            </li>
            <li>
              {translateCore("things.assistant.checks")}{" "}
              <span className="setting-help">{translateCore("things.assistant.checksAbout")}</span>
            </li>
          </ol>
        </>
      ) : null}
      <div className="actions">
        {kept === undefined ? null : (
          <Button variant="danger" onClick={() => leaves(true)}>
            {translateCore("things.assistant.leave")}
          </Button>
        )}
        <Button type="submit" variant="primary" disabled={busy || url.trim() === ""}>
          {busy ? t("ui.parts.loading") : translateCore("things.assistant.go")}
        </Button>
      </div>
    </form>
  );
}
