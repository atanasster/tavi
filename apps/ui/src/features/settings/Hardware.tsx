import { useState } from "react";

import { doorLink } from "@tavi/contracts";
import type {
  HardwarePairing,
  HardwareChange,
  HardwareList,
  HardwareManifestReview,
  HardwarePayload,
  HardwareShown,
  ServedDeviceInfo,
} from "@tavi/contracts";

import { useAnnounce } from "../../hooks/use-announce.js";
import { useAction, useFormSubmit } from "../../hooks/use-action.js";
import { useLoaded } from "../../hooks/use-loaded.js";
import { LIVE_POLL_MS, useNow, usePoll } from "../../hooks/use-poll.js";
import { translateNow, useT } from "../../lib/i18n.js";
import { ask, mapOutcome, type Outcome } from "../../lib/ipc.js";
import { localTime, when } from "../../lib/time.js";
import { Button } from "../../ui/Button.js";
import { Command } from "../../ui/Command.js";
import { Confirm } from "../../ui/Confirm.js";
import { Field } from "../../ui/Field.js";
import { Modal } from "../../ui/Modal.js";
import { Failure, LoadState, Notice, PageHead, PageNote } from "../../ui/Parts.js";
import { RowAction } from "../../ui/RowAction.js";
import { withParts } from "../../ui/with-parts.js";
import { useTimeZone, useWorkspace } from "../shell/Workspace.js";
import { useProven } from "./household-api.js";
import { buttonWords, nowWords } from "./hardware-now.js";
import { HardwareReview } from "./HardwareReview.js";

/** What is open over the page. */
type Open =
  | { readonly what: "add" }
  /** A code for a board of `device`, as it was when the code was made. */
  | { readonly what: "code"; readonly device: ServedDeviceInfo; readonly code: HardwarePairing; readonly replaces?: string }
  | { readonly what: "remove"; readonly device: ServedDeviceInfo }
  | { readonly what: "forget"; readonly device: ServedDeviceInfo; readonly board: string; readonly cable: boolean };

/** The longest name of a device, and of where it stands. */
const NAME_MAX = 40;

const waits = ({ manifests }: ServedDeviceInfo): boolean => manifests.some(({ state }) => state !== "approved");

/** Settings → Hardware: the home's own small devices, for an admin to let in, name, place, approve and take out. */
export function Hardware() {
  const t = useT();
  const { client } = useWorkspace();
  const timeZone = useTimeZone();
  const { data, error, loading, reload } = useLoaded(() => ask<HardwareList>(client, "hardware", { action: "list" }), [], { serial: true });
  // A board joins, and says what it is, whenever it likes.
  usePoll(reload, LIVE_POLL_MS);
  const { busy, note, tone, run, say } = useAction(reload);
  const { askProven, dialog } = useProven();
  const [open, setOpen] = useState<Open>();
  const [unfolded, setUnfolded] = useState<string>();
  const close = (): void => setOpen(undefined);
  const askHardware = async <T,>(payload: HardwarePayload): Promise<Outcome<T>> =>
    await askProven((password) => ask<T>(client, "hardware", password === undefined ? payload : { ...payload, password }));
  /** Does `payload`, and says `done` of the device it changed. */
  const change = async (payload: HardwarePayload, done: (device: ServedDeviceInfo) => string): Promise<void> =>
    await run(payload.action, async () => mapOutcome(await askHardware<HardwareChange>(payload), ({ device }) => done(device)));
  const letIn = async (device: ServedDeviceInfo, replaces?: string): Promise<void> =>
    await run("pair", async () => {
      const made = await askHardware<HardwarePairing>({ action: "pair", id: device.id, ...(replaces === undefined ? {} : { replaces }) });
      if (made.ok) setOpen({ what: "code", device: made.value.device, code: made.value, ...(replaces === undefined ? {} : { replaces }) });
      return mapOutcome(made, () => undefined);
    });

  const devices = [...(data?.devices ?? [])].sort((left, right) => Number(waits(right)) - Number(waits(left)));
  const waiting = devices.filter(waits).length;
  const waitingText = waiting === 0 ? undefined : t("settings.hardware.waiting", { count: waiting });
  useAnnounce(waitingText);
  return (
    <section className="settings">
      <PageHead className="settings-head" title={t("settings.hardware.title")} description={t("settings.hardware.description")}>
        <Button variant="primary" onClick={() => setOpen({ what: "add" })}>
          {t("settings.hardware.add")}
        </Button>
      </PageHead>
      <LoadState error={error} reload={reload} loading={loading && data === undefined}>
        <PageNote tone={tone} note={note} />
      </LoadState>
      {data?.door === "off" || data?.door === "unheard" ? (
        <Notice>
          {withParts(t(data.door === "off" ? "settings.hardware.doorOff" : "settings.hardware.doorUnheard"), {
            command: <Command>{data.door === "off" ? "tavi door on" : "tavi door serve"}</Command>,
          })}
        </Notice>
      ) : null}
      {waitingText === undefined ? null : <Notice>{waitingText}</Notice>}
      {data !== undefined && devices.length === 0 ? <Notice>{t("settings.hardware.none")}</Notice> : null}
      <ul className="rows">
        {devices.map((device) => {
          const { id, name, area, parts, reports, buttons } = device;
          const shown = unfolded === id;
          const seen = parts.flatMap(({ seenAt }) => (seenAt === null ? [] : [seenAt])).sort();
          const latest = seen.at(-1);
          return (
            <li key={id} className="row household-person">
              <span className="credential-name">
                <strong>{name}</strong>
                <span className="meta-sm">
                  {[
                    ...(area === null ? [] : [area]),
                    parts.length === 0
                      ? t("settings.hardware.noBoard")
                      : latest === undefined
                        ? t("settings.hardware.boards", { count: parts.length })
                        : t("settings.hardware.boardsSeen", { count: parts.length, when: when(latest, timeZone) }),
                  ].join(" · ")}
                </span>
              </span>
              {waits(device) ? <span className="badge badge-warning">{t("settings.hardware.waits")}</span> : null}
              <span className="actions">
                <RowAction
                  tone={waits(device) && !shown ? "awaited" : "plain"}
                  aria-expanded={shown}
                  aria-controls={`hardware-${id}`}
                  aria-label={t(
                    shown ? "settings.hardware.foldLabel" : waits(device) ? "settings.hardware.lookLabel" : "settings.hardware.manageLabel",
                    {
                      name,
                    },
                  )}
                  onClick={() => setUnfolded(shown ? undefined : id)}
                >
                  {t(shown ? "settings.hardware.fold" : waits(device) ? "settings.hardware.look" : "settings.hardware.manage")}
                </RowAction>
              </span>
              {shown ? (
                <div className="household-detail" id={`hardware-${id}`}>
                  <Reviews
                    device={device}
                    nameOf={(other) => devices.find((one) => one.id === other)?.name ?? other}
                    busy={busy !== undefined}
                    onApprove={(review, marked) =>
                      void change(
                        {
                          action: "approve",
                          id,
                          digest: review.digest,
                          ...(review.board === null ? {} : { board: review.board }),
                          ...(marked ? { marked: true } : {}),
                        },
                        () => translateNow("settings.hardware.approved", { name: review.board ?? name }),
                      )
                    }
                  />
                  <Names
                    device={device}
                    save={async (next) => {
                      const { name: called, area: place } = next;
                      if (called !== name) {
                        const renamed = await askHardware<HardwareChange>({ action: "rename", id, name: called });
                        if (!renamed.ok) return renamed.message;
                        reload();
                      }
                      if (place !== (area ?? "")) {
                        const placed = await askHardware<HardwareChange>({ action: "area", id, area: place === "" ? null : place });
                        if (!placed.ok) return placed.message;
                      }
                      reload();
                      say(translateNow("settings.hardware.saved", { name: called }));
                      return undefined;
                    }}
                  />
                  {parts.length === 0 ? null : (
                    <ul className="rows" aria-label={t("settings.hardware.boardsOf", { name })}>
                      {parts.map(({ part, seenAt, cable }) => {
                        const report = reports.find(({ board }) => board === part);
                        return (
                          <li key={part} className="row">
                            <span className="credential-name">
                              <strong>{part}</strong>
                              <span className="meta-sm">
                                {[
                                  report?.health !== undefined
                                    ? t("settings.hardware.here")
                                    : seenAt === null
                                      ? t("settings.hardware.neverSeen")
                                      : t("settings.hardware.seen", { when: when(seenAt, timeZone) }),
                                  ...(cable === null ? [] : [t("settings.hardware.onCable", { port: cable.port })]),
                                  ...(report === undefined ? [] : nowWords(t, report)),
                                  ...(report?.names === undefined ? [] : [t("settings.hardware.undescribed")]),
                                ].join(" · ")}
                              </span>
                            </span>
                            <span className="actions">
                              {/* What is on a cable is replaced by plugging another in. */}
                              {cable !== null ? null : (
                                <RowAction
                                  aria-label={t("settings.hardware.replaceLabel", { board: part })}
                                  disabled={busy !== undefined}
                                  onClick={() => void letIn(device, part)}
                                >
                                  {t("settings.hardware.replace")}
                                </RowAction>
                              )}
                              <RowAction
                                tone="danger"
                                aria-label={t("settings.hardware.forgetLabel", { board: part })}
                                disabled={busy !== undefined}
                                onClick={() => setOpen({ what: "forget", device, board: part, cable: cable !== null })}
                              >
                                {t("settings.hardware.forget")}
                              </RowAction>
                            </span>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                  {reports
                    .filter(({ board, readings }) => board === null && readings.length > 0)
                    .map((report) => (
                      <p key="itself" className="muted">
                        {nowWords(t, report).join(" · ")}
                      </p>
                    ))}
                  {buttons.map((one) => (
                    <p key={one.button} className="muted">
                      {buttonWords(t, one)}
                    </p>
                  ))}
                  <div className="actions">
                    <Button disabled={busy !== undefined} onClick={() => void letIn(device)}>
                      {t("settings.hardware.letIn")}
                    </Button>
                    <Button variant="danger" disabled={busy !== undefined} onClick={() => setOpen({ what: "remove", device })}>
                      {t("settings.hardware.remove", { name })}
                    </Button>
                  </div>
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
      {open?.what === "add" ? (
        <AddHardware
          onClose={close}
          add={async (name) => {
            const added = await askHardware<HardwareChange>({ action: "add", name });
            if (!added.ok) return added.message;
            setUnfolded(added.value.device.id);
            reload();
            say(translateNow("settings.hardware.added", { name: added.value.device.name }));
            return undefined;
          }}
        />
      ) : null}
      {open?.what === "code" ? (
        <BoardCode
          key={open.code.code}
          {...open}
          now={data?.devices.find(({ id }) => id === open.device.id)}
          heard={data?.door === "on"}
          again={() => void letIn(open.device, open.replaces)}
          onClose={close}
        />
      ) : null}
      {open?.what === "forget" ? (
        <Confirm
          title={t("settings.hardware.forgetTitle", { board: open.board, name: open.device.name })}
          message={t(open.cable ? "settings.hardware.forgetCable" : "settings.hardware.forgetAbout")}
          action={t("settings.hardware.forgetYes")}
          onClose={close}
          onConfirm={async () =>
            await change({ action: "forget", id: open.device.id, board: open.board }, () =>
              translateNow("settings.hardware.forgotten", { board: open.board }),
            )
          }
        />
      ) : null}
      {open?.what === "remove" ? (
        <Confirm
          title={t("settings.hardware.removeTitle", { name: open.device.name })}
          message={t("settings.hardware.removeAbout")}
          action={t("settings.hardware.remove", { name: open.device.name })}
          onClose={close}
          onConfirm={async () =>
            await change({ action: "remove", id: open.device.id }, ({ name }) => translateNow("settings.hardware.removed", { name }))
          }
        />
      ) : null}
      {dialog}
    </section>
  );
}

/** What a device and its boards say they are, read as it is unfolded and again when one says something else. */
function Reviews({
  device,
  nameOf,
  busy,
  onApprove,
}: {
  readonly device: ServedDeviceInfo;
  /** What the home calls the device of this id. */
  readonly nameOf: (id: string) => string;
  readonly busy: boolean;
  readonly onApprove: (review: HardwareManifestReview, marked: boolean) => void;
}) {
  const t = useT();
  const { client } = useWorkspace();
  const key = device.manifests.map(({ board, digest, state }) => `${board ?? ""}:${digest}:${state}`).join("\n");
  const { data, error, reload } = useLoaded(() => ask<HardwareShown>(client, "hardware", { action: "show", id: device.id }), [key]);
  return (
    <LoadState error={error} reload={reload} loading={data === undefined}>
      {data?.reviews.length === 0 ? <p className="muted">{t("settings.hardware.saidNothing")}</p> : null}
      {(data?.reviews ?? []).map((review) => (
        <HardwareReview
          key={`${review.board ?? ""}:${review.digest}`}
          review={review}
          nameOf={nameOf}
          busy={busy}
          onApprove={(marked) => onApprove(review, marked)}
        />
      ))}
    </LoadState>
  );
}

/** A device's name and place. */
function Names({
  device,
  save,
}: {
  readonly device: ServedDeviceInfo;
  readonly save: (next: { readonly name: string; readonly area: string }) => Promise<string | undefined>;
}) {
  const t = useT();
  /** What was typed and is not saved: with none, the device's own as it is now. */
  const [name, setName] = useState<string>();
  const [area, setArea] = useState<string>();
  const next = { name: (name ?? device.name).trim(), area: (area ?? device.area ?? "").trim() };
  const changed = next.name !== device.name || next.area !== (device.area ?? "");
  const { saving, failure, submit } = useFormSubmit(
    next.name !== "" && changed,
    async () => await save(next),
    () => {
      setName(undefined);
      setArea(undefined);
    },
  );
  return (
    <form
      className="form"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <Field label={t("settings.hardware.name")}>
        <input
          name="name"
          value={name ?? device.name}
          maxLength={NAME_MAX}
          autoComplete="off"
          onChange={(event) => setName(event.target.value)}
        />
      </Field>
      <Field label={t("settings.hardware.place")} hint={t("settings.hardware.placeHint")}>
        <input
          name="area"
          value={area ?? device.area ?? ""}
          maxLength={NAME_MAX}
          autoComplete="off"
          onChange={(event) => setArea(event.target.value)}
        />
      </Field>
      <Failure message={failure} />
      <div className="actions">
        <Button type="submit" disabled={saving}>
          {t("settings.hardware.save")}
        </Button>
      </div>
    </form>
  );
}

function AddHardware({ add, onClose }: { readonly add: (name: string) => Promise<string | undefined>; readonly onClose: () => void }) {
  const t = useT();
  const [name, setName] = useState("");
  const { saving, failure, submit } = useFormSubmit(name.trim() !== "", async () => await add(name.trim()), onClose);
  return (
    <Modal title={t("settings.hardware.addTitle")} busy={saving} onClose={onClose}>
      <form
        className="form"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <p>{t("settings.hardware.addAbout")}</p>
        <Field label={t("settings.hardware.name")} hint={t("settings.hardware.nameHint")}>
          <input name="name" value={name} maxLength={NAME_MAX} autoComplete="off" onChange={(event) => setName(event.target.value)} />
        </Field>
        <Failure message={failure} />
        <div className="actions">
          <Button variant="primary" type="submit" disabled={saving || name.trim() === ""}>
            {t("settings.hardware.addYes")}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

/** The code a board joins with, and that it did. */
function BoardCode({
  device,
  code,
  replaces,
  now,
  heard,
  again,
  onClose,
}: {
  readonly device: ServedDeviceInfo;
  readonly code: HardwarePairing;
  readonly replaces?: string | undefined;
  /** The device as it is now. */
  readonly now: ServedDeviceInfo | undefined;
  /** A door listens for the board. */
  readonly heard: boolean;
  /** Asks for another code. */
  readonly again: () => void;
  readonly onClose: () => void;
}) {
  const t = useT();
  const timeZone = useTimeZone();
  const over = useNow(1_000) >= Date.parse(code.expiresAt);
  const joined = now?.parts.find(({ part, addedAt }) => !device.parts.some((one) => one.part === part && one.addedAt === addedAt));
  return (
    <Modal
      title={
        replaces === undefined
          ? t("settings.hardware.codeTitle", { name: device.name })
          : t("settings.hardware.replaceTitle", { board: replaces })
      }
      onClose={onClose}
    >
      <div role="status">
        {joined !== undefined ? (
          <Notice>{t("settings.hardware.joined", { board: joined.part, name: device.name })}</Notice>
        ) : over ? (
          <Notice>{t("settings.hardware.codeOver")}</Notice>
        ) : null}
      </div>
      {joined === undefined && !over ? (
        <>
          <p>{t("settings.hardware.codeAbout")}</p>
          <p className="hardware-code">
            <code>{code.code}</code>
          </p>
          <p className="muted">{t("settings.hardware.codeEnds", { time: localTime(code.expiresAt, timeZone) })}</p>
          <p className="muted">
            {code.addresses.length === 0
              ? t("settings.hardware.codeNowhere")
              : withParts(t("settings.hardware.codeWhere"), {
                  where: <code>{code.addresses.map((address) => doorLink(address, code.port)).join(", ")}</code>,
                })}
          </p>
          {heard ? null : <Notice>{withParts(t("settings.hardware.doorUnheard"), { command: <Command>tavi door serve</Command> })}</Notice>}
        </>
      ) : null}
      <div className="actions">
        {joined === undefined && over ? (
          <Button variant="primary" onClick={again}>
            {t("settings.hardware.codeAgain")}
          </Button>
        ) : null}
        <Button onClick={onClose}>{t(joined === undefined ? "settings.hardware.codeClose" : "settings.hardware.done")}</Button>
      </div>
    </Modal>
  );
}
