import { useState } from "react";

import {
  aboutHolds,
  HomeNameSchema,
  isMetered,
  PLUG_HOLDS,
  rememberedOf,
  staysTogether,
  sumsTogether,
  thingLines,
  staysElsewhere,
  titleOfThing,
  usedSaid,
  wattsSaid,
  wattsNow,
  type HomeHistoryKeep,
  type PlugHolds,
  type ThingLine,
  type ThingsBlinked,
  type ThingsList,
  type ThingsPayload,
  type ThingsRemoved,
  elsewhereWords,
} from "@tavi/contracts";
import { definedOnly } from "@tavi/contracts/util";

import { ASKED, useSetting } from "../../hooks/use-setting.js";
import { translateCore, translateNow, useLocale, useT } from "../../lib/i18n.js";
import type { Outcome } from "../../lib/ipc.js";
import { Confirm } from "../../ui/Confirm.js";
import { Modal } from "../../ui/Modal.js";
import { Failure, Notice } from "../../ui/Parts.js";
import { ActionRow, ChoiceRow, SwitchRow, TextRow, ValueRow } from "../../ui/SettingRow.js";
import { Choices } from "./Choices.js";
import { usePower } from "./HomePower.js";
import { hasCards, ThingCards } from "./ThingCards.js";
import type { HomeControls } from "./use-home-controls.js";
import { BRINGS_OTHERS, LET_GO_WAIT_MS, takenOut, type AskThings } from "./use-things.js";

type Change = (what: Omit<Extract<ThingsPayload, { readonly action: "change" }>, "action" | "id">) => Promise<Outcome<unknown>>;

/** What one draws and drew, for how long that is remembered, and of a meter whether it is the whole home's. */
function ThingPower({
  line,
  controls,
  change,
  onForget,
}: {
  readonly line: ThingLine;
  readonly controls: HomeControls;
  readonly change: Change;
  /** What is remembered of it would be deleted, all of it or what is older than a month: that is asked first. */
  readonly onForget: (remember: Forgetting) => void;
}) {
  const locale = useLocale();
  const { first, all } = line;
  const power = usePower(all);
  const watts = wattsNow(
    controls,
    all.map(({ id }) => id),
  );
  const sum = sumsTogether(power.data?.things.filter(({ id }) => all.some((one) => one.id === id)) ?? []);
  const used = sum === undefined ? undefined : usedSaid(sum, translateCore, locale);
  const remember = useSetting<string>(rememberedOf(line) ?? "", async (next) => {
    if (next === "" || (next === "month" && all.some((one) => one.remember === "year"))) {
      onForget(next === "" ? "all" : "older");
      return ASKED;
    }
    return await change({ remember: next as HomeHistoryKeep });
  });
  const whole = useSetting(first.whole === true, async (next) => await change({ whole: next ? true : null }));
  return (
    <>
      <ValueRow
        label={translateCore("things.power.title")}
        {...definedOnly({ help: used, value: watts === undefined ? undefined : wattsSaid(watts, locale) })}
      />
      <ChoiceRow
        label={translateCore("things.power.remember")}
        setting={remember}
        {...(remember.value === "" ? {} : { help: translateCore("things.power.noAbout") })}
      >
        <option value="year">{translateCore("things.power.year")}</option>
        <option value="month">{translateCore("things.power.month")}</option>
        <option value="">{translateCore("things.power.no")}</option>
      </ChoiceRow>
      {first.kind === "meter" && all.length === 1 ? (
        <SwitchRow label={translateCore("things.power.whole")} help={translateCore("things.power.wholeAbout")} setting={whole} />
      ) : null}
    </>
  );
}

type Forgetting = "all" | "older";
type Asking = "replace" | "remove" | Forgetting | undefined;

/** One light or plug, or the several that are one: its name, its room, what it holds, and taking it out or putting a new one in its place. */
export function OneThing({
  line,
  list,
  controls,
  askThings,
  onList,
  onGone,
  onClose,
}: {
  readonly line: ThingLine;
  readonly list: ThingsList | undefined;
  readonly controls: HomeControls;
  readonly askThings: AskThings;
  readonly onList: (list: ThingsList) => void;
  /** It is in the home no more, and what is to be said of that. */
  readonly onGone: (note: string) => void;
  readonly onClose: () => void;
}) {
  const t = useT();
  const { first, all } = line;
  const title = titleOfThing(first, translateCore);
  const [asking, setAsking] = useState<Asking>();
  const [note, setNote] = useState<string>();
  const [problem, setProblem] = useState<string>();
  const [busy, setBusy] = useState(false);
  /** It came with others, and it was said that they go with it. */
  const [bringsOthers, setBringsOthers] = useState(false);
  /** Says the same of each of them, one after the other: they stay one. */
  const change: Change = async (what) => {
    const areOne = staysTogether(all, what);
    let last: Outcome<ThingsList> | undefined;
    for (const [at, { id }] of all.entries()) {
      last = await askThings<ThingsList>({ action: "change", id, ...what, ...(areOne || at > 0 ? { together: true } : {}) });
      if (!last.ok) return last;
    }
    if (last?.ok === true) onList(last.value);
    return { ok: true, value: undefined };
  };
  const name = useSetting(first.name ?? "", async (next) =>
    // Said here, in the reader's language: the owner refuses such a name by its form, in words of its own.
    HomeNameSchema.safeParse(next).success ? await change({ name: next }) : { ok: false, message: translateCore("things.flow.nameBad") },
  );
  const room = useSetting(first.room ?? "", async (next) =>
    next === "" || HomeNameSchema.safeParse(next).success
      ? await change({ room: next === "" ? null : next })
      : { ok: false, message: translateCore("things.tick.roomBad") },
  );
  const elsewhere =
    first.name === undefined
      ? undefined
      : elsewhereWords({ ids: all.map(({ id }) => id), name: first.name, room: first.room ?? "" }, list?.things ?? [], translateCore);
  const holds = useSetting<string>(first.holds ?? "", async (next) => await change({ holds: next === "" ? null : (next as PlugHolds) }));
  /** Those that could take its place, of its kind: first what nobody placed yet, as a new one is. */
  const others = thingLines(list?.things ?? [])
    .map((one) => one.first)
    .filter(({ id, kind, state }) => kind === first.kind && state !== "gone" && !all.some((one) => one.id === id))
    .toSorted((one, other) => Number(other.isNew === true) - Number(one.isNew === true));
  const isAway = all.some(({ state }) => state !== "there");
  const about = aboutHolds(first.holds ?? "lamp", translateCore);
  const ask = (what: Asking): void => {
    setProblem(undefined);
    setBringsOthers(false);
    setAsking(what);
  };
  const removeWords = all.every(({ id }) => staysElsewhere(id)) ? "things.list.removeStays" : "things.list.removeAbout";
  /** What is said of one that is gone: one that was not told holds on to this home until it is reset. */
  const goneWords = (isTold: boolean): string => translateCore(isTold ? "things.list.removed" : "things.list.untold", { name: title });
  const remove = async (): Promise<boolean> => {
    const ids = all.map(({ id }) => id);
    const gone = await takenOut(askThings, ids, bringsOthers);
    if (gone.ok) {
      onGone(goneWords(gone.value.isTold));
      return true;
    }
    setBringsOthers(gone.code === BRINGS_OTHERS);
    setProblem(gone.message);
    return false;
  };
  const replace = async (by: string): Promise<void> => {
    setBusy(true);
    const answer = await askThings<ThingsRemoved>({ action: "replace", id: first.id, by }, { timeoutMs: LET_GO_WAIT_MS });
    setBusy(false);
    if (answer.ok) onGone(goneWords(answer.value.isTold));
    else setProblem(answer.message);
  };
  if (asking === "remove")
    return (
      <Confirm
        title={translateNow("settings.things.removeTitle", { name: title })}
        message={translateCore(removeWords)}
        more={isAway ? <p>{translateCore("things.list.removeAway")}</p> : undefined}
        action={translateCore(bringsOthers ? "things.list.removeAll" : "things.list.remove")}
        onClose={() => ask(undefined)}
        onConfirm={remove}
      >
        <Failure message={problem} />
      </Confirm>
    );
  if (asking === "all" || asking === "older")
    return (
      <Confirm
        title={translateCore("things.power.forgetTitle")}
        message={translateCore("things.power.noAbout")}
        action={translateCore("things.power.forget")}
        onClose={() => ask(undefined)}
        onConfirm={async () => {
          const answer = await change({ remember: asking === "all" ? null : "month" });
          if (!answer.ok) setProblem(answer.message);
          return answer.ok;
        }}
      >
        <Failure message={problem} />
      </Confirm>
    );
  if (asking === "replace")
    return (
      <Modal title={translateCore("things.list.replace")} busy={busy} onClose={() => ask(undefined)}>
        <p>{translateCore("things.list.replaceAbout")}</p>
        <Failure message={problem} />
        {others.length === 0 ? (
          <Notice>{translateCore("things.list.replaceNone")}</Notice>
        ) : (
          <Choices
            disabled={busy}
            choices={others.map((one) => ({
              label: titleOfThing(one, translateCore),
              detail: one.room ?? translateCore("things.list.newAbout"),
              onChoose: () => void replace(one.id),
            }))}
          />
        )}
      </Modal>
    );
  return (
    // What it is, where its card's head right under says its name, so that the name is said once; its name where it has
    // no card, or two sensors' windows could not be told apart.
    <Modal title={hasCards(line, controls) ? translateCore(`things.kind.${first.kind}`) : title} onClose={onClose}>
      {/* As a chat draws it: the card is the thing, and the rows under it are what the home keeps of it. */}
      <ThingCards line={line} controls={controls} />
      <div className="setting-rows">
        {first.maker === undefined ? null : (
          <p role="status" className="muted">
            {first.maker}
          </p>
        )}
        {isAway ? <Notice>{translateCore(`things.state.${all.find(({ state }) => state !== "there")?.state as "away"}`)}</Notice> : null}
        <TextRow
          label={translateCore("things.flow.name")}
          setting={name}
          name="name"
          autoComplete="off"
          {...definedOnly({ help: elsewhere })}
        />
        <TextRow label={translateCore("things.flow.room")} setting={room} name="room" autoComplete="off" valid={() => true} />
        {first.kind === "plug" ? (
          <ChoiceRow label={translateCore("things.flow.holds")} setting={holds} {...(about === undefined ? {} : { help: about })}>
            <option value="">{t("settings.things.notSaid")}</option>
            {PLUG_HOLDS.map((one) => (
              <option key={one} value={one}>
                {translateCore(`things.holds.${one}`)}
              </option>
            ))}
          </ChoiceRow>
        ) : null}
        {all.every(isMetered) ? <ThingPower line={line} controls={controls} change={change} onForget={ask} /> : null}
        <ActionRow
          label={translateCore("things.list.blink")}
          {...(note === undefined ? {} : { help: note })}
          deeds={[
            {
              label: translateCore("things.list.blink"),
              onPress: () =>
                void Promise.all(all.map(async ({ id }) => await askThings<ThingsBlinked>({ action: "blink", id }))).then((answers) =>
                  setNote(
                    translateCore(
                      answers.some((answer) => answer.ok && answer.value.blinks) ? "things.list.blinks" : "things.flow.blinkNot",
                    ),
                  ),
                ),
            },
          ]}
        />
        {all.length > 1 ? null : (
          <ActionRow
            label={translateCore("things.list.replace")}
            help={translateCore("things.list.replaceAbout")}
            deeds={[
              {
                label: t("settings.things.replace"),
                name: translateCore("things.list.replace"),
                asks: true,
                onPress: () => ask("replace"),
              },
            ]}
          />
        )}
        <ActionRow
          label={translateNow("settings.things.remove")}
          help={translateCore(removeWords)}
          deeds={[{ label: translateCore("things.list.remove"), asks: true, danger: true, onPress: () => ask("remove") }]}
        />
      </div>
    </Modal>
  );
}
