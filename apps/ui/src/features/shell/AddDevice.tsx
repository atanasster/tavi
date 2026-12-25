import { useCallback, useEffect, useRef, useState } from "react";

import { pairPath, type Pairing, type PeoplePairResult } from "@tavi/contracts";

import { useNow, usePoll } from "../../hooks/use-poll.js";
import { useT } from "../../lib/i18n.js";
import { ask, type Outcome } from "../../lib/ipc.js";
import { formatElapsed } from "../../lib/time.js";
import { Button } from "../../ui/Button.js";
import { Modal } from "../../ui/Modal.js";
import { Failure, Notice, Pending } from "../../ui/Parts.js";
import { QrCode, shownPairingCode } from "../../ui/QrCode.js";
import { deviceName } from "../settings/device-name.js";
import { LinkAddressChoice, useLinkAddress } from "../settings/LinkAddress.js";
import { useWorkspace } from "./Workspace.js";

/** How often this device asks whether the other one gave the code. */
const ASK_EVERY_MS = 1_500;

/**
 * "Sign in on another device": a code to scan or to type on it, good for a few minutes, and then the question whether the
 * device that gave it is one's own. Closing it takes the code back.
 */
export function AddDevice({
  name,
  origin,
  onClose,
}: {
  readonly name: string;
  /** The page's own address. */
  readonly origin?: string | undefined;
  readonly onClose: () => void;
}) {
  const t = useT();
  const { client } = useWorkspace();
  const [made, setMade] = useState<Outcome<PeoplePairResult>>();
  const [pairing, setPairing] = useState<Pairing>();
  const [failure, setFailure] = useState<string>();
  const make = useCallback(async (): Promise<void> => {
    setFailure(undefined);
    setMade(undefined);
    setPairing(undefined);
    const answer = await ask<PeoplePairResult>(client, "people", { action: "pair" });
    setMade(answer);
    if (answer.ok) setPairing(answer.value.pairing);
  }, [client]);
  useEffect(() => void make(), [make]);

  const id = pairing?.id;
  const state = pairing?.state;
  const open = state === "waiting" || state === "claimed";
  /** What the owner says of the pairing now; one it no longer knows (it started again, or another tab made one) is over. */
  const follow = (now: Outcome<Pairing>): boolean => {
    if (now.ok) setPairing(now.value);
    else if (now.code === "NOT_FOUND")
      setPairing((was) => (was === undefined ? was : { id: was.id, expiresAt: was.expiresAt, state: "over", device: null }));
    else return false;
    return true;
  };
  const asking = useRef<() => boolean>(undefined);
  usePoll(
    (alive) => {
      if (id === undefined || asking.current?.() === true) return;
      asking.current = alive;
      void ask<Pairing>(client, "people", { action: "pairing", pairingId: id }).then((now) => {
        if (asking.current === alive) asking.current = undefined;
        // Not reached, the owner is asked again on the next beat.
        if (alive()) follow(now);
      });
    },
    ASK_EVERY_MS,
    { enabled: open },
    [client, id],
  );
  // The other device gave the code: the question takes focus, so it is heard as well as seen.
  const question = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (state === "claimed") question.current?.focus();
  }, [state]);

  const [working, setWorking] = useState(false);
  const answer = async (allow: boolean): Promise<void> => {
    if (id === undefined || working) return;
    setWorking(true);
    const now = await ask<Pairing>(client, "people", { action: "confirm-pair", pairingId: id, allow });
    setWorking(false);
    setFailure(follow(now) || now.ok ? undefined : now.message);
  };
  const close = (): void => {
    if (id !== undefined && open) void ask(client, "people", { action: "cancel-pair", pairingId: id });
    onClose();
  };
  return (
    <Modal title={t("shell.addDevice.title")} busy={working} onClose={close}>
      {made === undefined ? (
        <Pending error={undefined} reload={() => undefined} className="notice" status />
      ) : !made.ok ? (
        <Failure>{made.message}</Failure>
      ) : pairing?.state === "waiting" ? (
        <Code key={made.value.code} made={made.value} name={name} origin={origin} />
      ) : pairing?.state === "claimed" ? (
        <div role="alert">
          <h3 ref={question} tabIndex={-1}>
            {t("shell.addDevice.asks", { device: deviceName(t, pairing.device.label) })}
          </h3>
          <p className="muted">{t("shell.addDevice.from", { via: t(`settings.devices.via.${pairing.device.via}`) })}</p>
          <p>{t("shell.addDevice.check")}</p>
        </div>
      ) : pairing?.state === "allowed" ? (
        <Notice>{t("shell.addDevice.allowed", { device: deviceName(t, pairing.device.label) })}</Notice>
      ) : pairing?.state === "refused" ? (
        <Notice>{t("shell.addDevice.refused", { device: deviceName(t, pairing.device.label) })}</Notice>
      ) : (
        <Notice>{t("shell.addDevice.over")}</Notice>
      )}
      <Failure message={failure} />
      <div className="actions">
        {pairing?.state === "claimed" ? (
          <>
            <Button disabled={working} onClick={() => void answer(false)}>
              {t("shell.addDevice.notMine")}
            </Button>
            <Button variant="primary" disabled={working} onClick={() => void answer(true)}>
              {t("shell.addDevice.allow")}
            </Button>
          </>
        ) : pairing?.state === "over" || pairing?.state === "refused" || made?.ok === false ? (
          <Button variant="primary" onClick={() => void make()}>
            {t("shell.addDevice.again")}
          </Button>
        ) : (
          <Button onClick={close}>{t(pairing?.state === "allowed" ? "shell.addDevice.done" : "shell.addDevice.cancel")}</Button>
        )}
      </div>
    </Modal>
  );
}

/** The code, to scan and to type, and how long it is still good. */
function Code({ made, name, origin }: { readonly made: PeoplePairResult; readonly name: string; readonly origin: string | undefined }) {
  const t = useT();
  const link = useLinkAddress(made.urls, origin);
  // Counted here: the two clocks need not agree.
  const [until] = useState(() => performance.now() + made.forMs);
  const left = Math.max(0, until - useNow(1_000, true, () => performance.now()));
  return (
    <>
      <p className="settings-description">{t("shell.addDevice.lead", { name })}</p>
      <LinkAddressChoice link={link} />
      <div className="pairing-layout">
        <QrCode value={`${link.url}${pairPath(made.code)}`} label={t("shell.addDevice.qr")} />
        <div className="pairing-details">
          <p>{t("shell.addDevice.scan")}</p>
          <p>{t("shell.addDevice.type", { address: new URL(link.url).host })}</p>
          <code data-pairing-code="">{shownPairingCode(made.code)}</code>
          <p className="muted">{t("shell.addDevice.ends", { time: formatElapsed(left) })}</p>
        </div>
      </div>
      <p className="muted" role="status">
        {t("shell.addDevice.waiting")}
      </p>
      <p className="settings-description">{t("shell.addDevice.once")}</p>
    </>
  );
}
