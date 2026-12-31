import { useEffect, useRef, useState, type ReactNode } from "react";

import {
  areFirstHeld,
  deafIn,
  leftToSay,
  minutesOf,
  readThingCode,
  THING_ADD_STAGES,
  THING_APPS,
  titleOfThing,
  type ThingAddFail,
  type ThingAddStage,
  type ThingApp,
  type ThingCheck,
  type ThingNow,
  type ThingsAdding,
  type ThingsBlinked,
  type ThingsChecks,
  type ThingsFound,
  type ThingsList,
  type ThingsPayload,
  type ThingsSet,
  type ThingsSystems,
} from "@tavi/contracts";
import { definedOnly } from "@tavi/contracts/util";

import { useNow, usePoll } from "../../hooks/use-poll.js";
import { translateCore, useT } from "../../lib/i18n.js";
import { Button } from "../../ui/Button.js";
import { Field } from "../../ui/Field.js";
import { Icon } from "../../ui/Icon.js";
import { Modal } from "../../ui/Modal.js";
import { Failure, Notice } from "../../ui/Parts.js";
import { SwitchField } from "../../ui/SwitchField.js";
import { CameraButton } from "../chat/CameraButton.js";
import { CheckPlugs, CheckThings } from "./CheckThings.js";
import { Choices } from "./Choices.js";
import { HomeAssistant } from "./HomeAssistant.js";
import { scanLabel } from "./scan-label.js";
import { ThingHolds, ThingPlace, ThingRemember } from "./ThingPlace.js";
import { BRINGS_OTHERS, takenOut, type AskThings } from "./use-things.js";

/** What speaks to lights is started for the first of them, and may have much to read then. */
const READY_WAIT_MS = 120_000;
const LOOK_MS = 1_000;
const MINUTE_MS = 60_000;

type AddPayload = Extract<ThingsPayload, { readonly action: "add" }>;
/** `app`: the one that has it already; none for one out of its box. */
type Step =
  | { readonly at: "ready" }
  | { readonly at: "blocked"; readonly failed: ThingCheck }
  | { readonly at: "start" }
  | { readonly at: "makers" }
  | { readonly at: "apps" }
  | { readonly at: "inApp"; readonly app: ThingApp }
  | { readonly at: "code"; readonly app?: ThingApp; readonly since?: number; readonly hasCable?: true }
  | { readonly at: "lost"; readonly hasCable?: true }
  | { readonly at: "going"; readonly job: ThingsAdding }
  | { readonly at: "failed"; readonly stage: ThingAddStage; readonly why: ThingAddFail }
  /** `missing`: so many more of its pack did not come. */
  | { readonly at: "which"; readonly id: string; readonly missing?: number }
  | { readonly at: "notThis"; readonly id: string }
  /** Of all that waits, or of what came just now. */
  | { readonly at: "check"; readonly ids?: readonly string[]; readonly missing?: number }
  | { readonly at: "plugs"; readonly ids: readonly string[] }
  | { readonly at: "assistant" }
  | { readonly at: "place"; readonly ids: readonly string[] }
  | { readonly at: "holds"; readonly id: string }
  /** What was placed, and which of it measures. */
  | { readonly at: "remember"; readonly ids: readonly string[]; readonly meters: readonly string[] }
  | { readonly at: "yours"; readonly ids: readonly string[]; readonly missing?: number };

const unplaced = (things: readonly ThingNow[]): readonly string[] => things.flatMap(({ id, isNew }) => (isNew === true ? [id] : []));
const lines = (said: string): readonly string[] => said.split("\n");

/**
 * Adds a light or a plug, in one window: whether this Tavi can, where the thing is now, its code, how it goes, and then where it is
 * and what it is called. Adding goes on at the owner: opened again meanwhile, the window shows how it goes.
 */
export function AddThing({
  things,
  list,
  askThings,
  beginning,
  onList,
  onClose,
}: {
  readonly things: readonly ThingNow[];
  readonly list: ThingsList | undefined;
  readonly askThings: AskThings;
  /** Where to begin: at one that came already, of which only where it is is to be said; at all of those; or at Home Assistant. */
  readonly beginning?: Extract<Step, { readonly at: "which" | "check" | "assistant" }> | undefined;
  readonly onList: (list: ThingsList) => void;
  readonly onClose: () => void;
}) {
  const t = useT();
  const [step, setStep] = useState<Step>(beginning ?? { at: "ready" });
  const [checks, setChecks] = useState<ThingsChecks>();
  const [found, setFound] = useState<ThingsFound["found"]>([]);
  const [systems, setSystems] = useState<ThingsSystems["found"]>([]);
  const [problem, setProblem] = useState<string>();
  /** The first thing of this kind that the home gets: only then is said what a backup holds from now on. */
  const [isFirst, setFirst] = useState(areFirstHeld(things, unplaced(things)));
  /** One that is not this home's came with others, and it was said that they go with it. */
  const [bringsOthers, setBringsOthers] = useState(false);
  const [busy, setBusy] = useState(false);
  const here = useRef(true);
  const go = (next: Step): void => {
    if (!here.current) return;
    setProblem(undefined);
    setStep(next);
  };

  /** Where one that is over goes on: nothing came of it, or what came is to be placed. */
  const over = async (job: ThingsAdding): Promise<void> => {
    if (job.how === "failed") return go({ at: "failed", stage: job.stage, why: job.why ?? "failed" });
    const now = await askThings<ThingsList>({ action: "list" });
    if (now.ok && here.current) {
      onList(now.value);
      setFirst(areFirstHeld(now.value.things, unplaced(now.value.things)));
    }
    const came = (job.things ?? []).filter((id) => !now.ok || now.value.things.some((one) => one.id === id));
    // Of a pack that is added again, some have their room already.
    const [one, ...more] = came.filter((id) => !now.ok || now.value.things.some((its) => its.id === id && its.isNew === true));
    go({
      ...(one === undefined
        ? { at: "yours", ids: came.slice(0, 1) }
        : more.length === 0
          ? { at: "which", id: one }
          : { at: "check", ids: [one, ...more] }),
      ...definedOnly({ missing: job.missing }),
    });
  };
  /** The Home Assistants of the network: whoever knows where theirs is does not wait for it. */
  const lookForSystems = async (): Promise<void> => {
    const seen = await askThings<ThingsSystems>({ action: "systems" });
    if (here.current && seen.ok) setSystems(seen.value.found);
  };
  const ready = async (): Promise<void> => {
    go({ at: "ready" });
    void lookForSystems();
    setFound([]);
    const job = await askThings<ThingsAdding>({ action: "adding" });
    if (job.ok && job.value.how === "going") return go({ at: "going", job: job.value });
    const checked = await askThings<ThingsChecks>({ action: "checks" }, { timeoutMs: READY_WAIT_MS });
    if (!here.current) return;
    if (!checked.ok) return setProblem(checked.message);
    setChecks(checked.value);
    if (checked.value.failed !== undefined) return go({ at: "blocked", failed: checked.value.failed });
    go({ at: "start" });
    // It looks for some seconds, and whoever knows what they have does not wait for it.
    const seen = await askThings<ThingsFound>({ action: "find" }, { timeoutMs: READY_WAIT_MS });
    if (here.current && seen.ok) setFound(seen.value.found);
  };
  const begin = useRef((): void => undefined);
  begin.current = () => void (beginning === undefined ? ready() : beginning.at === "assistant" ? lookForSystems() : undefined);
  useEffect(() => {
    here.current = true;
    begin.current();
    return () => void (here.current = false);
  }, []);
  // What was pressed is gone with each step: a screen reader goes on from the new one.
  const body = useRef<HTMLDivElement>(null);
  const seen = useRef(step.at);
  useEffect(() => {
    if (seen.current !== step.at) body.current?.focus();
    seen.current = step.at;
  }, [step.at]);

  const add = async (payload: Omit<AddPayload, "action">): Promise<string | undefined> => {
    const job = await askThings<ThingsAdding>({ action: "add", ...payload }, { timeoutMs: READY_WAIT_MS });
    if (!job.ok) return job.message;
    go({ at: "going", job: job.value });
    return undefined;
  };
  const notMine = async (id: string): Promise<void> => {
    setBusy(true);
    const gone = await takenOut(askThings, [id], bringsOthers);
    if (!here.current) return;
    setBusy(false);
    if (gone.ok) return onClose();
    setBringsOthers(gone.code === BRINGS_OTHERS);
    setProblem(gone.message);
  };
  /** After one has its place: what is plugged in, whether its power is remembered, and the end. */
  const placed = (now: ThingsList, ids: readonly string[]): void => {
    onList(now);
    const {
      plugs: [plug],
      meters,
    } = leftToSay(now.things, ids);
    if (plug !== undefined) go({ at: "holds", id: plug.id });
    else if (meters.length > 0) go({ at: "remember", ids, meters: meters.map(({ id }) => id) });
    else go({ at: "yours", ids });
  };
  /** Of many, one is enough to try. */
  const brought = (now: ThingsList, ids: readonly string[]): void => {
    onList(now);
    const { plugs, meters } = leftToSay(now.things, ids);
    if (plugs.length + meters.length > 0) return go({ at: "plugs", ids });
    allBrought(now.things, ids);
  };
  const allBrought = (now: readonly ThingNow[], ids: readonly string[]): void => {
    const its = now.filter(({ id }) => ids.includes(id));
    const one = its.find(({ kind }) => kind === "light") ?? its.find(({ kind }) => kind !== "sensor") ?? its[0];
    go({ at: "yours", ids: [one?.id ?? ids[0] ?? ""] });
  };

  /** What waits of the list that is checked. */
  const toPlace = things.filter(({ id, isNew }) => isNew === true && (step.at !== "check" || step.ids?.includes(id) !== false));
  const thingOf = (id: string): ThingNow | undefined => things.find((one) => one.id === id);
  const title = ((): string => {
    switch (step.at) {
      case "blocked":
        return translateCore("things.flow.firstThing");
      case "start":
        return translateCore("things.flow.isNew");
      case "makers":
        return translateCore("things.flow.makersFirst");
      case "apps":
        return translateCore("things.flow.which");
      case "inApp":
        return step.app === "other"
          ? translateCore("things.app.other")
          : translateCore("things.flow.in", { app: translateCore(`things.app.${step.app}`) });
      case "code":
        return translateCore("things.flow.code");
      case "lost":
        return translateCore("things.flow.lostTitle");
      case "going":
        return translateCore("things.flow.going");
      case "failed":
        return translateCore(`things.fail.${step.why}`);
      case "which":
        return translateCore("things.flow.blink");
      case "notThis":
        return translateCore("things.flow.notThis");
      case "check":
        return step.ids === undefined
          ? translateCore("things.tick.title")
          : translateCore("things.flow.several", { count: step.ids.length });
      case "plugs":
        return translateCore(leftToSay(things, step.ids).plugs.length > 0 ? "things.tick.plugs" : "things.tick.remember");
      case "assistant":
        return translateCore("things.assistant.title");
      case "place":
        return translateCore("things.flow.where");
      case "holds":
        return titleOfThing(thingOf(step.id) ?? { kind: "plug" }, translateCore);
      case "remember":
        return titleOfThing(thingOf(step.ids[0] ?? "") ?? { kind: "plug" }, translateCore);
      case "yours":
        return translateCore("things.flow.yours");
      case "ready":
        return translateCore("things.flow.title");
    }
  })();
  /** Where this computer can add nothing by itself: Home Assistant needs nothing of it. */
  const insteadOrAgain = (
    <Actions>
      <Button variant="ghost" onClick={() => go({ at: "assistant" })}>
        {translateCore("things.assistant.title")}
      </Button>
      <Button variant="primary" onClick={() => void ready()}>
        {translateCore("things.flow.checkAgain")}
      </Button>
    </Actions>
  );
  return (
    <Modal title={title} onClose={onClose}>
      <div ref={body} tabIndex={-1} className="hardware-steps">
        {step.at === "ready" ? (
          problem === undefined ? (
            <p role="status">{translateCore("things.flow.ready")}</p>
          ) : (
            <>
              <Failure message={problem} />
              {insteadOrAgain}
            </>
          )
        ) : null}
        {step.at === "blocked" ? (
          <>
            <p>{translateCore(`things.check.${step.failed}`)}</p>
            <p>{translateCore(`things.check.${step.failed}.do`)}</p>
            {insteadOrAgain}
          </>
        ) : null}
        {step.at === "start" ? (
          <>
            <div role="status">
              {found[0] === undefined ? null : (
                <Notice>
                  {translateCore("things.flow.found", {
                    name: found.map(({ title: name, maker }) => name ?? maker ?? translateCore("things.flow.foundOne")).join(", "),
                  })}{" "}
                  {/* It is new, and on the network already: neither is asked. */}
                  <Button size="sm" onClick={() => go({ at: "code", hasCable: true })}>
                    {translateCore("things.flow.add")}
                  </Button>
                </Notice>
              )}
            </div>
            <Choices
              choices={[
                {
                  label: translateCore("things.flow.new"),
                  detail: translateCore("things.flow.newAbout"),
                  onChoose: () => go(checks?.hasBluetooth === true ? { at: "code" } : { at: "makers" }),
                },
                {
                  label: translateCore("things.flow.inApp"),
                  detail: translateCore("things.flow.inAppAbout"),
                  onChoose: () => go({ at: "apps" }),
                },
                {
                  label: translateCore("things.assistant.title"),
                  detail: translateCore(systems.length > 0 ? "things.assistant.found" : "things.assistant.offer"),
                  onChoose: () => go({ at: "assistant" }),
                },
              ]}
            />
            <p className="muted">{translateCore("things.flow.isNewHint")}</p>
          </>
        ) : null}
        {step.at === "makers" ? (
          <>
            <p>{translateCore("things.flow.makersAbout")}</p>
            <ol>
              {lines(translateCore("things.flow.makersDo")).map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ol>
            <Button size="sm" onClick={() => go({ at: "code", hasCable: true })}>
              {translateCore("things.flow.cable")}
            </Button>
            <Actions>
              <Button variant="primary" onClick={() => go({ at: "apps" })}>
                {translateCore("things.flow.makersDone")}
              </Button>
            </Actions>
          </>
        ) : null}
        {step.at === "apps" ? (
          <>
            <Choices
              choices={THING_APPS.map(({ id }) => ({
                label: translateCore(`things.app.${id}`),
                onChoose: () => go({ at: "inApp", app: id }),
              }))}
            />
            <p className="muted">{translateCore("things.flow.keeps")}</p>
          </>
        ) : null}
        {step.at === "inApp" ? (
          <>
            <ol>
              {lines(translateCore(`things.app.${step.app}.steps`)).map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ol>
            {minutesOf(step.app) === undefined ? null : <p>{translateCore("things.flow.lives", { count: minutesOf(step.app) ?? 0 })}</p>}
            <Actions>
              <Button variant="ghost" onClick={() => go({ at: "apps" })}>
                {translateCore("things.flow.back")}
              </Button>
              <Button variant="primary" onClick={() => go({ at: "code", app: step.app, since: Date.now() })}>
                {translateCore("things.flow.haveCode")}
              </Button>
            </Actions>
          </>
        ) : null}
        {step.at === "code" ? (
          <ThingCode
            app={step.app}
            since={step.since}
            asksWifi={step.app === undefined && step.hasCable !== true}
            kept={checks?.wifi}
            add={add}
            onForget={async () => {
              const forgot = await askThings({ action: "forget-wifi" });
              if (forgot.ok) setChecks((now) => (now === undefined ? now : { hasBluetooth: now.hasBluetooth }));
              return forgot.ok ? undefined : forgot.message;
            }}
            onCable={() => go({ at: "code", hasCable: true })}
            onLost={() => go({ at: "lost", ...(step.hasCable === true ? { hasCable: true } : {}) })}
          />
        ) : null}
        {step.at === "lost" ? (
          <>
            <ul>
              {lines(translateCore("things.flow.lostAbout")).map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
            <p>{translateCore("things.flow.lostEnd")}</p>
            <Actions>
              <Button variant="ghost" onClick={() => go({ at: "code", ...(step.hasCable === true ? { hasCable: true } : {}) })}>
                {translateCore("things.flow.haveCode")}
              </Button>
              <Button variant="primary" onClick={() => go({ at: "apps" })}>
                {translateCore("things.flow.isInApp")}
              </Button>
            </Actions>
          </>
        ) : null}
        {step.at === "going" ? (
          <Going job={step.job} askThings={askThings} onStage={(job) => go({ at: "going", job })} onOver={over} onUnknown={ready} />
        ) : null}
        {step.at === "failed" ? (
          <>
            {step.why === "stopped" ? null : <Stages stage={step.stage} failed />}
            <h3>{translateCore("things.flow.likely")}</h3>
            <ul>
              {lines(translateCore(`things.fail.${step.why}.why`)).map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
            <Actions>
              <Button variant="primary" onClick={() => (checks === undefined ? void ready() : go({ at: "start" }))}>
                {translateCore("things.flow.again")}
              </Button>
            </Actions>
          </>
        ) : null}
        {"missing" in step && step.missing !== undefined ? (
          <Notice role="status">{translateCore("things.flow.missing", { count: step.missing })}</Notice>
        ) : null}
        {step.at === "which" ? (
          <Which
            key={step.id}
            id={step.id}
            askThings={askThings}
            onYes={() => go({ at: "place", ids: [step.id] })}
            onNo={() => go({ at: "notThis", id: step.id })}
          />
        ) : null}
        {step.at === "notThis" ? (
          <>
            <p>{translateCore("things.flow.notThisAbout")}</p>
            <Failure message={problem} />
            <Choices
              disabled={busy}
              choices={[
                {
                  label: translateCore("things.flow.elsewhere"),
                  detail: translateCore("things.flow.elsewhereAbout"),
                  onChoose: () => go({ at: "place", ids: [step.id] }),
                },
                {
                  label: translateCore("things.flow.noneDid"),
                  detail: translateCore("things.flow.blinkAgain"),
                  onChoose: () => go({ at: "which", id: step.id }),
                },
                {
                  label: translateCore(bringsOthers ? "things.list.removeAll" : "things.flow.notMine"),
                  detail: translateCore("things.flow.notMineAbout"),
                  onChoose: () => void notMine(step.id),
                },
              ]}
            />
          </>
        ) : null}
        {step.at === "assistant" ? (
          <HomeAssistant
            list={list}
            found={systems}
            askThings={askThings}
            onList={onList}
            onIn={(now) => {
              onList(now);
              go({ at: "check" });
            }}
          />
        ) : null}
        {step.at === "check" ? (
          list === undefined || toPlace.length === 0 ? (
            <p role="status">{translateCore("things.assistant.nothing")}</p>
          ) : (
            <>
              {step.ids !== undefined && toPlace.length > 1 && toPlace.every(({ kind }) => kind === "light") ? (
                <Choices
                  choices={[
                    {
                      label: translateCore("things.flow.severalOne"),
                      detail: translateCore("things.flow.oneAbout"),
                      onChoose: () => go({ at: "place", ids: toPlace.map(({ id }) => id) }),
                    },
                  ]}
                />
              ) : null}
              <CheckThings waiting={toPlace} list={list} askThings={askThings} onBrought={brought} onLater={onClose} />
            </>
          )
        ) : null}
        {step.at === "plugs" && list !== undefined ? (
          <CheckPlugs
            ids={step.ids}
            list={list}
            askThings={askThings}
            onSaid={(now) => {
              if (now !== undefined) onList(now);
              allBrought(now?.things ?? things, step.ids);
            }}
          />
        ) : null}
        {step.at === "place" ? (
          <ThingPlace
            key={step.ids.join()}
            things={step.ids.map((id) => thingOf(id) ?? { id, kind: "light", state: "unknown", has: [] })}
            list={list}
            askThings={askThings}
            onPlaced={(now) => placed(now, step.ids)}
          />
        ) : null}
        {step.at === "holds" ? <ThingHolds id={step.id} askThings={askThings} onSaid={(now) => placed(now, [step.id])} /> : null}
        {step.at === "remember" ? (
          <ThingRemember
            ids={step.meters}
            wordedBy={list?.wordedBy}
            askThings={askThings}
            onSaid={(now) => {
              if (now !== undefined) onList(now);
              go({ at: "yours", ids: step.ids });
            }}
          />
        ) : null}
        {step.at === "yours" ? (
          <Yours things={step.ids.map(thingOf).filter((one) => one !== undefined)} isFirst={isFirst} askThings={askThings}>
            <Button variant="ghost" onClick={() => void ready()}>
              {translateCore("things.flow.another")}
            </Button>
            <Button variant="primary" onClick={onClose}>
              {t("settings.things.done")}
            </Button>
          </Yours>
        ) : null}
      </div>
    </Modal>
  );
}

const Actions = ({ children }: { readonly children: ReactNode }) => <div className="actions">{children}</div>;

/** The code, typed, pasted or off a photo, with the time that the other app's has left; and for one on no network, the Wi-Fi. */
function ThingCode({
  app,
  since,
  asksWifi,
  kept,
  add,
  onForget,
  onCable,
  onLost,
}: {
  readonly app: ThingApp | undefined;
  /** When the other app's code was there. */
  readonly since: number | undefined;
  readonly asksWifi: boolean;
  /** The Wi-Fi that this Tavi remembers. */
  readonly kept: string | undefined;
  readonly add: (payload: Omit<AddPayload, "action">) => Promise<string | undefined>;
  readonly onForget: () => Promise<string | undefined>;
  /** It is on the network by a cable, and needs no Wi-Fi. */
  readonly onCable: () => void;
  readonly onLost: () => void;
}) {
  const t = useT();
  const [code, setCode] = useState("");
  const [network, setNetwork] = useState("");
  const [password, setPassword] = useState("");
  const [isToKeep, setToKeep] = useState(false);
  const [usesOther, setUsesOther] = useState(false);
  const [busy, setBusy] = useState(false);
  const [wrong, setWrong] = useState<string>();
  const [problem, setProblem] = useState<string>();
  const networkField = useRef<HTMLInputElement>(null);
  // The button that was pressed is gone.
  useEffect(() => {
    if (usesOther) networkField.current?.focus();
  }, [usesOther]);
  const minutes = app === undefined ? undefined : minutesOf(app);
  const now = useNow(LOOK_MS, minutes !== undefined);
  const left = minutes === undefined || since === undefined ? undefined : since + minutes * MINUTE_MS - now;
  const usesKept = asksWifi && kept !== undefined && !usesOther;
  const submit = async (): Promise<void> => {
    const read = readThingCode(code);
    if (read === undefined) return setWrong(translateCore("things.flow.codeWrong"));
    if (busy) return;
    setWrong(undefined);
    setProblem(undefined);
    setBusy(true);
    const typed = network.trim() === "" ? undefined : { name: network.trim(), password, ...(isToKeep ? { keep: true as const } : {}) };
    const wifi = usesKept ? ("kept" as const) : asksWifi ? typed : undefined;
    const said = await add({ code: read, ...(wifi === undefined ? {} : { wifi }) });
    setBusy(false);
    setProblem(said);
  };
  const scan = async (photo: File | undefined): Promise<void> => {
    if (photo === undefined) return;
    setBusy(true);
    const read = await scanLabel(photo).catch(() => undefined);
    setBusy(false);
    const its = read === undefined ? undefined : readThingCode(read);
    setWrong(its === undefined ? translateCore("things.flow.scanNone") : undefined);
    if (its !== undefined) setCode(its);
  };
  return (
    <form
      className="form"
      noValidate
      autoComplete="off"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <Field
        label={translateCore("things.flow.code")}
        hint={translateCore(app === undefined ? "things.flow.codeNew" : "things.flow.codeFrom")}
        error={wrong}
      >
        {(control) => (
          <span className="hardware-code-entry">
            <input
              {...control}
              name="code"
              value={code}
              autoComplete="off"
              spellCheck={false}
              maxLength={256}
              onChange={({ target }) => setCode(target.value)}
            />
            <CameraButton
              disabled={busy}
              label={translateCore("things.flow.scan")}
              onPicture={(file) => void scan(file)}
              onPhoto={([file]) => void scan(file)}
            />
          </span>
        )}
      </Field>
      {left === undefined ? null : left > 0 ? (
        <p className="muted">{translateCore("things.flow.left", { time: clock(left) })}</p>
      ) : (
        <Notice>{translateCore("things.flow.ranOut")}</Notice>
      )}
      {usesKept ? (
        <>
          <p>{translateCore("things.flow.kept", { network: kept })}</p>
          <div className="actions">
            <Button variant="link" disabled={busy} onClick={() => setUsesOther(true)}>
              {translateCore("things.flow.otherWifi")}
            </Button>
            <Button variant="link" disabled={busy} onClick={() => void onForget().then(setProblem)}>
              {translateCore("things.flow.forgetWifi")}
            </Button>
          </div>
        </>
      ) : asksWifi ? (
        <>
          <Field label={translateCore("things.flow.network")} hint={translateCore("things.flow.wifiAbout")}>
            <input
              ref={networkField}
              name="network"
              value={network}
              maxLength={32}
              autoComplete="off"
              onChange={({ target }) => setNetwork(target.value)}
            />
          </Field>
          <Field label={translateCore("things.flow.password")}>
            <input
              name="wifi-password"
              type="password"
              value={password}
              maxLength={64}
              autoComplete="off"
              onChange={({ target }) => setPassword(target.value)}
            />
          </Field>
          <SwitchField
            label={translateCore("things.flow.keep")}
            hint={translateCore("things.flow.keepAbout")}
            on={isToKeep}
            disabled={busy}
            onToggle={() => setToKeep(!isToKeep)}
          />
        </>
      ) : null}
      {asksWifi ? (
        <Button variant="link" disabled={busy} onClick={onCable}>
          {translateCore("things.flow.cable")}
        </Button>
      ) : null}
      <Failure message={problem} />
      <div className="actions">
        {app === undefined ? (
          <Button variant="ghost" disabled={busy} onClick={onLost}>
            {translateCore("things.flow.lost")}
          </Button>
        ) : null}
        <Button type="submit" variant="primary" disabled={busy || code.trim() === "" || (asksWifi && !usesKept && network.trim() === "")}>
          {busy ? t("ui.parts.loading") : translateCore("things.flow.add")}
        </Button>
      </div>
    </form>
  );
}

const clock = (ms: number): string => {
  const seconds = Math.ceil(ms / 1_000);
  return `${String(Math.floor(seconds / 60))}:${String(seconds % 60).padStart(2, "0")}`;
};

/** Each stage, up to the one it is at or failed at. */
function Stages({ stage, failed = false }: { readonly stage: ThingAddStage; readonly failed?: boolean }) {
  const at = THING_ADD_STAGES.indexOf(stage);
  return (
    <ol className="thing-stages">
      {THING_ADD_STAGES.map((one, index) => (
        <li key={one} {...(index === at ? { "aria-current": "step" as const } : {})} className={index > at ? "muted" : undefined}>
          {index < at ? (
            <Icon name="check" />
          ) : index === at && failed ? (
            <Icon name="close" />
          ) : (
            <span className="thing-stage-mark" aria-hidden="true" />
          )}
          <span>{translateCore(`things.stage.${one}`)}</span>
        </li>
      ))}
    </ol>
  );
}

function Going({
  job,
  askThings,
  onStage,
  onOver,
  onUnknown,
}: {
  readonly job: ThingsAdding;
  readonly askThings: AskThings;
  readonly onStage: (job: ThingsAdding) => void;
  readonly onOver: (job: ThingsAdding) => Promise<void>;
  /** The owner knows of it no more, as after a new start: it is over, and nothing says how. */
  readonly onUnknown: () => Promise<void>;
}) {
  const [problem, setProblem] = useState<string>();
  const [isStopping, setStopping] = useState(false);
  const isOut = useRef(false);
  usePoll((alive) => {
    if (isOut.current) return;
    isOut.current = true;
    void askThings<ThingsAdding>({ action: "adding", job: job.job }).then(async (now) => {
      isOut.current = false;
      if (!alive()) return;
      if (!now.ok && now.code === "NOT_FOUND") {
        isOut.current = true;
        return await onUnknown();
      }
      setProblem(now.ok ? undefined : now.message);
      if (!now.ok) return;
      if (now.value.how === "going") {
        if (now.value.stage !== job.stage) onStage(now.value);
      } else {
        isOut.current = true;
        await onOver(now.value);
      }
    });
  }, LOOK_MS);
  return (
    <>
      <p>{translateCore("things.flow.goingAbout")}</p>
      <div role="status">
        <Stages stage={job.stage} />
      </div>
      <Failure message={problem} />
      <Actions>
        <Button
          variant="ghost"
          disabled={isStopping}
          onClick={() => {
            setStopping(true);
            void askThings<ThingsAdding>({ action: "stop", job: job.job }).then((stopped) => {
              if (stopped.ok) return;
              setStopping(false);
              setProblem(stopped.message);
            });
          }}
        >
          {translateCore("things.flow.stop")}
        </Button>
      </Actions>
    </>
  );
}

/** It shows which one it is: of several alike, only this tells them apart. */
function Which({
  id,
  askThings,
  onYes,
  onNo,
}: {
  readonly id: string;
  readonly askThings: AskThings;
  readonly onYes: () => void;
  readonly onNo: () => void;
}) {
  const [blinks, setBlinks] = useState<boolean>();
  const blink = (): void => {
    void askThings<ThingsBlinked>({ action: "blink", id }).then((answer) => setBlinks(answer.ok && answer.value.blinks));
  };
  const first = useRef(blink);
  useEffect(() => first.current(), []);
  return (
    <>
      <p role="status">{blinks === undefined ? "" : translateCore(blinks ? "things.flow.blinkAbout" : "things.flow.blinkNot")}</p>
      <Button size="sm" onClick={blink}>
        {translateCore("things.flow.blinkAgain")}
      </Button>
      <Actions>
        <Button onClick={onNo}>{translateCore("things.flow.blinkNo")}</Button>
        <Button variant="primary" onClick={onYes}>
          {translateCore("things.flow.blinkYes")}
        </Button>
      </Actions>
    </>
  );
}

/** What came is in the home: a switch to try it, a sentence to say, and with the first of them what a backup holds now. */
function Yours({
  things,
  isFirst,
  askThings,
  children,
}: {
  readonly things: readonly ThingNow[];
  readonly isFirst: boolean;
  readonly askThings: AskThings;
  readonly children: ReactNode;
}) {
  const [first] = things;
  const isOn = first?.has.some(({ trait, value }) => trait === "onOff" && value === true) === true;
  const [on, setOn] = useState(isOn);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const canSwitch = first?.has.some(({ trait }) => trait === "onOff") === true;
  const name = first === undefined ? "" : titleOfThing(first, translateCore);
  const toggle = async (): Promise<void> => {
    if (first === undefined) return;
    setBusy(true);
    const answers = await Promise.all(
      things.map(async ({ id }) => await askThings<ThingsSet>({ action: "set", id, trait: "onOff", value: !on })),
    );
    setBusy(false);
    const deaf = answers
      .map((answer) => (answer.ok ? deafIn(answer.value, translateCore) : answer.message))
      .find((said) => said !== undefined);
    setProblem(deaf);
    if (deaf === undefined) setOn(!on);
  };
  return (
    <>
      {first === undefined ? <p>{translateCore("things.flow.noThings")}</p> : null}
      {first?.kind === "sensor" ? <p>{translateCore("things.flow.senses")}</p> : null}
      {canSwitch ? (
        <>
          <SwitchField label={name} on={on} disabled={busy} onToggle={() => void toggle()} />
          <Failure message={problem} />
          <p>
            {translateCore("things.flow.say")} <strong>{translateCore("things.flow.sayThis", { name })}</strong>
          </p>
        </>
      ) : null}
      {isFirst ? <Notice>{translateCore("things.flow.backup")}</Notice> : null}
      <Actions>{children}</Actions>
    </>
  );
}
