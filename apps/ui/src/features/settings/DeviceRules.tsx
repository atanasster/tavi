import type { DeviceRuleAsked, DeviceRuleOffers, HardwarePayload, HardwareRules, ServedDeviceInfo, ShownDeviceRule } from "@tavi/contracts";
import { useState } from "react";

import { useAction } from "../../hooks/use-action.js";
import { useLoaded } from "../../hooks/use-loaded.js";
import { LIVE_POLL_MS, usePoll } from "../../hooks/use-poll.js";
import { useT } from "../../lib/i18n.js";
import { ask, mapOutcome } from "../../lib/ipc.js";
import { Button } from "../../ui/Button.js";
import { Field } from "../../ui/Field.js";
import { LoadState, PageNote } from "../../ui/Parts.js";
import { Select } from "../../ui/Select.js";
import { useWorkspace } from "../shell/Workspace.js";

type Translate = ReturnType<typeof useT>;
type When = DeviceRuleAsked["when"];
type Does = DeviceRuleAsked["does"];
type Test = NonNullable<DeviceRuleAsked["while"]>;

/** What sets it off, in a few words. */
const whenWords = (t: Translate, when: When | ShownDeviceRule["when"]): string =>
  when.kind === "button.pressed" ? t("settings.rules.button", { button: when.button }) : t(`settings.rules.on.${when.kind}`);

/** What it does then. `called`: a device or a chat by its id. */
function doesWords(t: Translate, does: ShownDeviceRule["does"], called: (id: string, otherwise?: string) => string): string {
  switch (does.do) {
    case "ask":
      return t("settings.rules.does.ask", { words: does.words });
    case "stop":
      return t("settings.rules.does.stop", { name: called(does.device) });
    case "tell":
      return t("settings.rules.does.tell", { name: called(does.to.id, t("settings.rules.noName")), words: does.words });
    case "tell-private":
      return t("settings.rules.does.tellPrivate");
    case "call": {
      const [name, words] = [called(does.device), String(does.input?.["text"] ?? "")];
      if (does.tool === "say") return t("settings.rules.does.say", { name, words });
      if (does.tool === "show") return t("settings.rules.does.show", { name, words });
      const input = Object.entries(does.input ?? {}).map(([key, value]) => `${key}: ${String(value)}`);
      return input.length === 0
        ? t("settings.rules.does.call", { name, tool: does.tool })
        : t("settings.rules.does.callWith", { name, tool: does.tool, input: input.join(", ") });
    }
  }
}

function testWords(t: Translate, test: NonNullable<ShownDeviceRule["while"]>, called: (id: string) => string): string {
  const name = called(test.device);
  if ("somebody" in test) return t(test.somebody ? "settings.rules.while.somebody" : "settings.rules.while.nobody", { name });
  return "above" in test
    ? t("settings.rules.while.above", { name, reading: test.reading, figure: test.above })
    : t("settings.rules.while.below", { name, reading: test.reading, figure: test.below });
}

type Suggested = DeviceRuleOffers["suggested"][number];

/** What its maker suggests, in a few words: at a kind of device. */
const suggestedWords = (t: Translate, { when, do: act, to }: Suggested): string =>
  t("settings.rules.sentence", {
    when: whenWords(t, when),
    does: t(`settings.rules.suggests.${act}`, { to: t(`settings.rules.kind.${to ?? "any"}`) }),
  });

/** The choice of the form that a suggestion is, at the first device that would do. */
function suggestedChoice({ do: act, devices: [device] }: Suggested): string | undefined {
  if (act === "ask") return "ask";
  if (device === undefined) return undefined;
  return act === "say" || act === "show" ? `call:${device}:${act}` : `${act}:${device}`;
}

interface Choice<T> {
  /** Tells it from the others, where two devices have one name. */
  readonly key: string;
  readonly label: string;
  /** Whether it needs words, or a figure, that the person types beside. */
  readonly takes: boolean;
  readonly make: (typed: string) => T;
}

function doesChoices(t: Translate, { asks, devices, chats }: DeviceRuleOffers, isButton: boolean): readonly Choice<Does>[] {
  return [
    ...devices.map(
      ({ id, name }): Choice<Does> => ({
        key: `stop:${id}`,
        label: t("settings.rules.pick.stop", { name }),
        takes: false,
        make: () => ({ do: "stop", device: id }),
      }),
    ),
    ...devices.flatMap(({ id, name, does }) =>
      does.map((tool): Choice<Does> => {
        const says = tool === "say" || tool === "show";
        return {
          key: `call:${id}:${tool}`,
          label: says ? t(`settings.rules.pick.${tool}`, { name }) : t("settings.rules.pick.call", { name, tool }),
          takes: says,
          make: (text) => ({ do: "call", device: id, tool, ...(says ? { input: { text } } : {}) }),
        };
      }),
    ),
    // What a button asks is said beside its board, with how long it is held.
    ...(asks && !isButton
      ? [{ key: "ask", label: t("settings.rules.pick.ask"), takes: true, make: (words: string): Does => ({ do: "ask", words }) }]
      : []),
    ...[
      ...devices.filter(({ answers }) => answers).map(({ id, name }) => ({ id, label: t("settings.rules.pick.tellDevice", { name }) })),
      ...chats.map(({ id, handle }) => ({ id, label: t("settings.rules.pick.tellChat", { name: handle }) })),
    ].map(({ id, label }): Choice<Does> => ({ key: `tell:${id}`, label, takes: true, make: (words) => ({ do: "tell", to: id, words }) })),
  ];
}

const testChoices = (t: Translate, { devices }: DeviceRuleOffers): readonly Choice<Test>[] =>
  devices.flatMap(({ id: device, name, senses, readings }) => [
    ...(senses
      ? ([true, false] as const).map(
          (somebody): Choice<Test> => ({
            key: `${device}:${somebody ? "somebody" : "nobody"}`,
            label: t(somebody ? "settings.rules.while.somebody" : "settings.rules.while.nobody", { name }),
            takes: false,
            make: () => ({ device, somebody }),
          }),
        )
      : []),
    ...readings.flatMap((reading): readonly Choice<Test>[] => [
      {
        key: `${device}:above:${reading}`,
        label: t("settings.rules.pick.above", { name, reading }),
        takes: true,
        make: (figure) => ({ device, reading, above: Number(figure) }),
      },
      {
        key: `${device}:below:${reading}`,
        label: t("settings.rules.pick.below", { name, reading }),
        takes: true,
        make: (figure) => ({ device, reading, below: Number(figure) }),
      },
    ]),
  ]);

/** What a device sets off by itself: the rules there are, and one more. */
export function DeviceRules({ device: { id, name } }: { readonly device: Pick<ServedDeviceInfo, "id" | "name"> }) {
  const t = useT();
  const { client } = useWorkspace();
  const { data, error, loading, reload, replace } = useLoaded(
    () => ask<HardwareRules>(client, "hardware", { action: "rules", id } satisfies HardwarePayload),
    [id],
    { serial: true },
  );
  // What waits is taken, and what is set off happens, while somebody looks.
  usePoll(reload, LIVE_POLL_MS);
  const { busy, note, tone, run } = useAction(() => undefined);
  const change = async (payload: HardwarePayload, done: string): Promise<boolean> => {
    let saved = false;
    await run("rule", async () => {
      const answer = await ask<HardwareRules>(client, "hardware", payload);
      if (answer.ok) replace(answer.value);
      saved = answer.ok;
      return mapOutcome(answer, () => done);
    });
    return saved;
  };
  // One that can report nothing, and has no rule from before, sets nothing off.
  if (data !== undefined && data.rules.length === 0 && data.offers.when.length === 0) return null;
  return (
    <section aria-label={t("settings.rules.of", { name })}>
      <h4>{t("settings.rules.title")}</h4>
      <p className="settings-description">{t("settings.rules.hint")}</p>
      <LoadState error={error} reload={reload} loading={loading && data === undefined}>
        <PageNote tone={tone} note={note} />
      </LoadState>
      {data === undefined || data.rules.length === 0 ? null : (
        <ul className="rows">
          {data.rules.map((rule) => {
            const called = (one: string, otherwise = one): string => rule.names[one] ?? otherwise;
            const sentence = t(rule.while === undefined ? "settings.rules.sentence" : "settings.rules.sentenceWhile", {
              when: whenWords(t, rule.when),
              does: doesWords(t, rule.does, called),
              ...(rule.while === undefined ? {} : { while: testWords(t, rule.while, called) }),
            });
            return (
              <li key={rule.id} className="row">
                <span className="credential-name">
                  <span>{sentence}</span>
                  {rule.inForce ? null : <span className="meta-sm">{t("settings.rules.notInForce")}</span>}
                  {rule.last === undefined ? null : <span className="meta-sm">{t(`settings.rules.last.${rule.last.end}`)}</span>}
                </span>
                <span className="actions">
                  <Button
                    disabled={busy !== undefined}
                    aria-label={t("settings.rules.removeLabel", { rule: sentence })}
                    onClick={() => void change({ action: "remove-rule", id, rule: rule.id }, t("settings.rules.removed"))}
                  >
                    {t("settings.rules.remove")}
                  </Button>
                </span>
              </li>
            );
          })}
        </ul>
      )}
      {data === undefined || data.offers.when.length === 0 ? null : (
        <NewRule
          offers={data.offers}
          busy={busy !== undefined}
          add={async (rule) => await change({ action: "add-rule", id, rule }, t("settings.rules.added"))}
        />
      )}
    </section>
  );
}

function NewRule({
  offers,
  busy,
  add,
}: {
  readonly offers: DeviceRuleOffers;
  readonly busy: boolean;
  readonly add: (rule: DeviceRuleAsked) => Promise<boolean>;
}) {
  const t = useT();
  const [picked, setPicked] = useState({ when: "", does: "", test: "" });
  const [typed, setTyped] = useState({ words: "", figure: "" });
  const when = offers.when[Number(picked.when || Number.NaN)];
  const does = doesChoices(t, offers, when?.kind === "button.pressed");
  const act = does.find(({ key }) => key === picked.does);
  // A stop is always sent.
  const stops = act?.make("").do === "stop";
  const tests = testChoices(t, offers);
  const test = stops ? undefined : tests.find(({ key }) => key === picked.test);
  const figure = typed.figure.trim().replace(",", ".");
  const whole =
    when !== undefined &&
    act !== undefined &&
    (!act.takes || typed.words.trim() !== "") &&
    (test?.takes !== true || (figure !== "" && Number.isFinite(Number(figure))));
  const suggested = offers.suggested.flatMap((one) => {
    const choice = suggestedChoice(one);
    const at = offers.when.findIndex((when) => whenWords(t, when) === whenWords(t, one.when));
    return choice === undefined || at < 0 ? [] : [{ words: suggestedWords(t, one), choice, at: String(at) }];
  });
  return (
    <form
      className="form"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (!whole || busy) return;
        void add({ when, does: act.make(typed.words.trim()), ...(test === undefined ? {} : { while: test.make(figure) }) }).then(
          (saved) => {
            if (!saved) return;
            setPicked({ when: "", does: "", test: "" });
            setTyped({ words: "", figure: "" });
          },
        );
      }}
    >
      {suggested.length === 0 ? null : (
        <>
          <p className="meta-sm">{t("settings.rules.suggested")}</p>
          <ul className="rows">
            {suggested.map(({ words, choice, at }) => (
              <li key={words} className="row">
                <span>{words}</span>
                <span className="actions">
                  <Button
                    aria-label={t("settings.rules.useLabel", { rule: words })}
                    onClick={() => setPicked({ when: at, does: choice, test: "" })}
                  >
                    {t("settings.rules.use")}
                  </Button>
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
      <Field label={t("settings.rules.when")}>
        {(control) => (
          <Select {...control} value={picked.when} onChange={({ target }) => setPicked({ ...picked, when: target.value })}>
            <option value="">{t("settings.rules.choose")}</option>
            {offers.when.map((one, at) => (
              <option key={whenWords(t, one)} value={String(at)}>
                {whenWords(t, one)}
              </option>
            ))}
          </Select>
        )}
      </Field>
      <Field label={t("settings.rules.then")}>
        {(control) => (
          <Select {...control} value={act?.key ?? ""} onChange={({ target }) => setPicked({ ...picked, does: target.value })}>
            <option value="">{t("settings.rules.choose")}</option>
            {does.map(({ key, label }) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </Select>
        )}
      </Field>
      {act?.takes === true ? (
        <Field label={t("settings.rules.words")}>
          <input
            name="words"
            value={typed.words}
            maxLength={500}
            autoComplete="off"
            onChange={({ target }) => setTyped({ ...typed, words: target.value })}
          />
        </Field>
      ) : null}
      {stops || tests.length === 0 ? null : (
        <Field label={t("settings.rules.onlyWhile")}>
          {(control) => (
            <Select {...control} value={test?.key ?? ""} onChange={({ target }) => setPicked({ ...picked, test: target.value })}>
              <option value="">{t("settings.rules.always")}</option>
              {tests.map(({ key, label }) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </Select>
          )}
        </Field>
      )}
      {test?.takes === true ? (
        <Field label={t("settings.rules.figure")}>
          <input
            name="figure"
            inputMode="decimal"
            value={typed.figure}
            autoComplete="off"
            onChange={({ target }) => setTyped({ ...typed, figure: target.value })}
          />
        </Field>
      ) : null}
      <div className="actions">
        <Button type="submit" disabled={busy || !whole}>
          {t("settings.rules.add")}
        </Button>
      </div>
    </form>
  );
}
