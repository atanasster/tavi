import { useEffect, useRef, useState } from "react";

import type { HardwareJoin, HardwareNumbers } from "@tavi/contracts";

import { LIVE_POLL_MS, usePoll } from "../../hooks/use-poll.js";
import { delay } from "../../lib/delay.js";
import { useT } from "../../lib/i18n.js";
import type { Outcome } from "../../lib/ipc.js";
import { Button } from "../../ui/Button.js";
import { Failure, Notice } from "../../ui/Parts.js";

/** How often the owner is asked whether somebody pressed Yes on the unit, and for how long one that does not answer is asked. */
const YES_LOOK_MS = 2_000;
const YES_SILENT_MS = 60_000;

/** As the unit's own screen shows it. */
const isSame = (one: readonly string[], other: readonly string[] | undefined): boolean => one.join() === other?.join();
const inTwo = (number: string): string => `${number.slice(0, 3)} ${number.slice(3)}`;

type At =
  | { readonly is: "looking" | "checking" | "yes" }
  | { readonly is: "pick"; readonly numbers: readonly string[]; readonly note?: string; readonly problem?: string }
  /** With those that were shown before it ended: the owner may give them for a while yet. */
  | { readonly is: "ended"; readonly why: string; readonly past?: readonly string[] };

/**
 * Finds the number on the screen of a unit that asks among three, then waits for the Yes there. The person is told of that
 * Yes only once the number was found: said sooner, it would be to whoever stands between the unit and this Tavi.
 */
export function MatchNumber({
  asks,
  setBusy,
  numbers,
  stillAsks,
  join,
  onJoined,
  onCode,
  notMine,
  look,
}: {
  readonly asks: "now" | "over";
  readonly setBusy: (busy: boolean) => void;
  /** Those its own is among, none for one that shows a code; with `none` a person found it in none of them. */
  readonly numbers: (none?: true) => Promise<Outcome<HardwareNumbers>>;
  /** Whether the unit asks to be added at this moment. */
  readonly stillAsks: () => Promise<boolean>;
  readonly join: (number: string) => Promise<Outcome<HardwareJoin>>;
  readonly onJoined: () => void;
  /** It shows a code, to be typed. */
  readonly onCode: () => void;
  readonly notMine: () => void;
  /** Reads again who asks. */
  readonly look: () => void;
}) {
  const t = useT();
  const [at, setAt] = useState<At>({ is: "looking" });
  const gone = useRef<AbortController>(undefined);
  useEffect(() => {
    const here = new AbortController();
    gone.current = here;
    return () => here.abort();
  }, []);
  const isHere = (): boolean => gone.current?.signal.aborted === false;
  const asksNow = asks === "now";
  /** Whether a number or none of them was chosen, and what comes of it is not known yet. */
  const choosing = useRef(false);
  const end = (why: string, past?: readonly string[]): void => {
    setAt({ is: "ended", why, ...(past === undefined ? {} : { past }) });
    look();
  };

  const begin = async (): Promise<void> => {
    const answer = await numbers();
    if (!isHere() || choosing.current) return;
    if (!answer.ok) return setAt({ is: "ended", why: answer.message });
    const shows = answer.value.numbers;
    if (shows.length === 0) return onCode();
    setAt((before) => ({
      is: "pick",
      numbers: shows,
      ...(before.is === "pick" && !isSame(shows, before.numbers) ? { note: t("settings.hardware.match.another") } : {}),
    }));
  };
  useEffect(() => {
    // It asks, or asks anew with another number or with a code. One that was picked is followed to its end.
    if (asksNow && (at.is === "looking" || at.is === "pick" || at.is === "ended")) void begin();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asksNow]);
  // One that asks anew within moments never left the list.
  usePoll(
    (alive) =>
      void numbers().then((answer) => {
        if (!alive() || !answer.ok || answer.value.numbers.length === 0) return;
        if (at.is === "ended" && !isSame(answer.value.numbers, at.past)) setAt({ is: "pick", numbers: answer.value.numbers });
      }),
    LIVE_POLL_MS,
    { enabled: at.is === "ended" && asksNow },
  );

  const steps = useRef<HTMLDivElement>(null);
  const shown = at.is === "pick" ? at.numbers.join() : "";
  // The button that held the focus is gone with each step, and with the numbers.
  useEffect(() => {
    if (at.is !== "looking") steps.current?.focus();
  }, [at.is, shown]);

  /**
   * Tavi refused, for `why`: the number stands and something else is wrong, or the unit shows another by now, or a code, or
   * asks no more. With `isLost` that may be since it has what it needs.
   */
  const refused = async (why: string, among: readonly string[], isLost: boolean): Promise<void> => {
    const answer = await numbers();
    if (!isHere()) return;
    if (!answer.ok) return end(why, among);
    const shows = answer.value.numbers;
    if (shows.length > 0)
      return setAt({
        is: "pick",
        numbers: shows,
        ...(isSame(shows, among) ? { problem: why } : { note: t("settings.hardware.match.another") }),
      });
    const asksStill = await stillAsks();
    if (!isHere()) return;
    if (asksStill) return onCode();
    if (isLost) return onJoined();
    end(why, among);
  };
  const pick = async (number: string, among: readonly string[]): Promise<void> => {
    setAt({ is: "checking" });
    setBusy(true);
    let isFound = false;
    /** An answer never came: the unit may have what it needs already. */
    let isLost = false;
    /** Counted from the first that failed: the computer may have slept since the answer before it. */
    let silentUntil: number | undefined;
    for (;;) {
      const answer = await join(number);
      setBusy(false);
      if (answer.ok && answer.value.state === "joined") return onJoined();
      if (!isHere()) return;
      if (answer.ok) {
        const { value } = answer;
        if (value.state === "wrong") return end(t("settings.hardware.match.wrong"), among);
        if (value.state === "refused" && value.why === "joined" && isLost) return onJoined();
        if (value.state === "refused") return end(t(`settings.hardware.find.refused.${value.why}`), among);
        isFound = true;
        isLost = false;
        silentUntil = undefined;
        setAt({ is: "yes" });
      } else if (answer.code === "CONFLICT") {
        return await refused(answer.message, among, isLost);
      } else if (answer.code === undefined || answer.code === "UNAVAILABLE") {
        silentUntil ??= Date.now() + YES_SILENT_MS;
        isLost = true;
        if (Date.now() >= silentUntil) {
          // Tavi answers and the unit does not: it starts anew with what it was given.
          if (isFound && answer.code === "UNAVAILABLE") return onJoined();
          return setAt({ is: "pick", numbers: among, problem: answer.message });
        }
      } else return setAt({ is: "pick", numbers: among, problem: answer.message });
      await delay(YES_LOOK_MS, gone.current?.signal, { onAbort: "resolve" });
      if (!isHere()) return;
    }
  };
  const none = async (among: readonly string[]): Promise<void> => {
    setAt({ is: "checking" });
    setBusy(true);
    const now = await numbers();
    if (now.ok && now.value.numbers.length > 0 && !isSame(now.value.numbers, among)) {
      // It shows another since: none of those is no word on that one.
      setBusy(false);
      return setAt({ is: "pick", numbers: now.value.numbers, note: t("settings.hardware.match.another") });
    }
    const answer = await numbers(true);
    setBusy(false);
    if (!isHere()) return;
    if (answer.ok) end(t("settings.hardware.match.noneOf"), among);
    else setAt({ is: "pick", numbers: among, problem: answer.message });
  };

  const choose = (following: Promise<void>): void => {
    choosing.current = true;
    void following.finally(() => void (choosing.current = false));
  };

  const over = !asksNow && (at.is === "pick" || at.is === "looking");
  const itsCode = (
    <Button variant="link" disabled={!asksNow} onClick={onCode}>
      {t("settings.hardware.match.code")}
    </Button>
  );
  return (
    <div ref={steps} tabIndex={-1} className="form hardware-steps">
      {at.is === "pick" ? (
        <>
          <p>{t("settings.hardware.match.which")}</p>
          <div className="hardware-numbers" role="group" aria-label={t("settings.hardware.match.list")}>
            {at.numbers.map((number) => (
              <Button key={number} disabled={over} onClick={() => choose(pick(number, at.numbers))}>
                {inTwo(number)}
              </Button>
            ))}
          </div>
        </>
      ) : null}
      <div role="status">
        {at.is === "pick" && at.note !== undefined && !over ? <Notice>{at.note}</Notice> : null}
        {at.is === "looking" && !over ? <p className="muted">{t("settings.hardware.match.looking")}</p> : null}
        {at.is === "checking" ? <p className="muted">{t("settings.hardware.match.checking")}</p> : null}
        {at.is === "yes" ? (
          <>
            <p>
              <strong>{t("settings.hardware.match.yes")}</strong>
            </p>
            <p>{t("settings.hardware.match.yesWhy")}</p>
          </>
        ) : null}
        {over ? <Notice>{t("settings.hardware.asks.over")}</Notice> : null}
      </div>
      <Failure message={at.is === "ended" ? at.why : at.is === "pick" ? at.problem : undefined} />
      {at.is === "pick" ? (
        <div className="actions">
          <Button disabled={over} onClick={() => choose(none(at.numbers))}>
            {t("settings.hardware.match.none")}
          </Button>
          <Button variant="danger" disabled={over} onClick={notMine}>
            {t("settings.hardware.asks.notMine")}
          </Button>
          {itsCode}
        </div>
      ) : null}
      {at.is === "ended" && asksNow ? <div className="actions">{itsCode}</div> : null}
    </div>
  );
}
