import { useEffect, useId, useRef, useState } from "react";

import {
  aboutHolds,
  elsewhereWords,
  HomeNameSchema,
  kindWords,
  makersNameOf,
  nameOffered,
  placeCalled,
  PLUG_HOLDS,
  roomOffered,
  staysTogether,
  type HomeHistoryKeep,
  type PlugHolds,
  type ThingNow,
  type ThingsList,
} from "@tavi/contracts";
import { isKindWord } from "@tavi/contracts/thing-words";
import { definedOnly } from "@tavi/contracts/util";

import { translateCore, useT } from "../../lib/i18n.js";
import { Button } from "../../ui/Button.js";
import { Field } from "../../ui/Field.js";
import { Failure } from "../../ui/Parts.js";
import { Choices } from "./Choices.js";
import type { AskThings } from "./use-things.js";

/** Where `things` stand and what they are called: one of them, or several that are one light. */
export function ThingPlace({
  things,
  list,
  askThings,
  onPlaced,
}: {
  readonly things: readonly ThingNow[];
  readonly list: ThingsList | undefined;
  readonly askThings: AskThings;
  readonly onPlaced: (list: ThingsList) => void;
}) {
  const t = useT();
  const roomsId = useId();
  const first = things[0];
  const kept = first?.foreign === true ? undefined : first?.name;
  const [room, setRoom] = useState(first === undefined ? "" : roomOffered(first, list?.near));
  const [typed, setTyped] = useState<string | undefined>(kept);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const [isRoomWrong, setRoomWrong] = useState(false);
  /** One of its kind in the room has this name. */
  const [isTwice, setTwice] = useState(false);
  // What was pressed is gone with the question and with its answer.
  const question = useRef<HTMLParagraphElement>(null);
  const nameField = useRef<HTMLInputElement>(null);
  const wasTwice = useRef(isTwice);
  useEffect(() => {
    if (wasTwice.current !== isTwice) (isTwice ? question : nameField).current?.focus();
    wasTwice.current = isTwice;
  }, [isTwice]);
  if (first === undefined) return null;
  const makers = makersNameOf(first);
  const others = list?.things.filter(({ id }) => !things.some((one) => one.id === id)) ?? [];
  // As the home calls it, in whatever capitals it was typed.
  const roomMeant = placeCalled(list?.rooms ?? [], room.trim())?.name ?? room.trim();
  const name = typed ?? nameOffered(kindWords(translateCore), { ...first, room: room.trim() }, others);
  const save = async (together: boolean): Promise<void> => {
    if (busy || name.trim() === "") return;
    const its = { name: name.trim(), room: room.trim() === "" ? null : room.trim() };
    // Said here, in the reader's language: the owner refuses such a name by its form, in words of its own.
    const isBad = (said: string | null): boolean => said !== null && !HomeNameSchema.safeParse(said).success;
    setRoomWrong(isBad(its.room));
    setProblem(isBad(its.name) ? translateCore("things.flow.nameBad") : undefined);
    if (isBad(its.room) || isBad(its.name)) return;
    setBusy(true);
    const areOne = together || staysTogether(things, its);
    let placed: ThingsList | undefined;
    for (const [at, { id }] of things.entries()) {
      const answer = await askThings<ThingsList>({
        action: "change",
        id,
        ...its,
        ...definedOnly({ together: areOne || at > 0 ? (true as const) : undefined }),
      });
      if (!answer.ok) {
        setBusy(false);
        if (answer.code === "DUPLICATE" && !together) setTwice(true);
        else setProblem(answer.message);
        return;
      }
      placed = answer.value;
    }
    setBusy(false);
    if (placed !== undefined) onPlaced(placed);
  };
  if (isTwice)
    return (
      <>
        <p ref={question} tabIndex={-1}>
          {translateCore("things.flow.twice", { name: name.trim() })}
        </p>
        <Failure message={problem} />
        <Choices
          disabled={busy}
          choices={[
            { label: translateCore("things.flow.one"), detail: translateCore("things.flow.oneAbout"), onChoose: () => void save(true) },
            {
              label: translateCore("things.flow.two"),
              detail: translateCore("things.flow.twoAbout"),
              onChoose: () => {
                setTwice(false);
                setTyped("");
              },
            },
          ]}
        />
      </>
    );
  return (
    <form
      className="form"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void save(false);
      }}
    >
      {/* Said of a room, such a word would be taken for the things in it. */}
      <Field
        label={translateCore("things.flow.room")}
        hint={isKindWord(room) ? translateCore("things.names.isKind", { name: room.trim() }) : undefined}
        error={isRoomWrong ? translateCore("things.tick.roomBad") : undefined}
      >
        <input name="room" value={room} list={roomsId} autoComplete="off" onChange={({ target }) => setRoom(target.value)} />
      </Field>
      <datalist id={roomsId}>
        {(list?.rooms ?? []).map((one) => (
          <option key={one.name} value={one.name} />
        ))}
      </datalist>
      <Field
        label={translateCore("things.flow.name")}
        hint={
          elsewhereWords({ ids: things.map(({ id }) => id), name, room: roomMeant }, list?.things ?? [], translateCore) ??
          translateCore("things.flow.nameAbout")
        }
        error={problem}
      >
        <input ref={nameField} name="name" value={name} autoComplete="off" onChange={({ target }) => setTyped(target.value)} />
      </Field>
      {makers !== undefined && makers !== name ? (
        <div>
          <Button size="sm" onClick={() => setTyped(makers)}>
            {translateCore("things.flow.makersName", { name: makers })}
          </Button>
        </div>
      ) : null}
      <div className="actions">
        <Button type="submit" variant="primary" disabled={busy || name.trim() === ""}>
          {busy ? t("ui.parts.saving") : translateCore("things.flow.next")}
        </Button>
      </div>
    </form>
  );
}

/** What is plugged into a plug, which decides what Tavi asks before it switches it. */
export function ThingHolds({
  id,
  askThings,
  onSaid,
}: {
  readonly id: string;
  readonly askThings: AskThings;
  readonly onSaid: (list: ThingsList) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const choose = async (holds: PlugHolds): Promise<void> => {
    setBusy(true);
    const answer = await askThings<ThingsList>({ action: "change", id, holds });
    setBusy(false);
    if (answer.ok) onSaid(answer.value);
    else setProblem(answer.message);
  };
  return (
    <>
      <p>{translateCore("things.flow.holds")}</p>
      <Failure message={problem} />
      <Choices
        disabled={busy}
        choices={PLUG_HOLDS.map((holds) => ({
          label: translateCore(`things.holds.${holds}`),
          ...definedOnly({ detail: aboutHolds(holds, translateCore) }),
          onChoose: () => void choose(holds),
        }))}
      />
    </>
  );
}

/** Whether what a thing draws is remembered, and for how long: nothing is before somebody says so. */
export function ThingRemember({
  ids,
  wordedBy,
  askThings,
  onSaid,
}: {
  readonly ids: readonly string[];
  /** The model that puts what is noticed into words, where it runs somewhere else. */
  readonly wordedBy: ThingsList["wordedBy"];
  readonly askThings: AskThings;
  readonly onSaid: (list: ThingsList | undefined) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const choose = async (remember: HomeHistoryKeep): Promise<void> => {
    setBusy(true);
    setProblem(undefined);
    let said: ThingsList | undefined;
    for (const id of ids) {
      const answer = await askThings<ThingsList>({ action: "change", id, remember, ...(ids.length > 1 ? { together: true } : {}) });
      if (!answer.ok) {
        setBusy(false);
        return setProblem(answer.message);
      }
      said = answer.value;
    }
    setBusy(false);
    onSaid(said);
  };
  return (
    <>
      <p>{translateCore("things.flow.remember")}</p>
      <p className="muted">{translateCore("things.flow.rememberAbout")}</p>
      {wordedBy === undefined ? null : (
        <p className="muted">{translateCore(`things.flow.wordedBy.${wordedBy.is}`, { name: wordedBy.name })}</p>
      )}
      <Failure message={problem} />
      <Choices
        disabled={busy}
        choices={[
          { label: translateCore("things.flow.rememberYear"), onChoose: () => void choose("year") },
          { label: translateCore("things.flow.rememberMonth"), onChoose: () => void choose("month") },
          { label: translateCore("things.flow.rememberNo"), onChoose: () => onSaid(undefined) },
        ]}
      />
    </>
  );
}
