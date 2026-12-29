import { useState, type ReactNode } from "react";

import { CLIENT_DISCONNECTED } from "@tavi/client/browser";
import type { HubStatus } from "@tavi/contracts";

import { useAction } from "../../hooks/use-action.js";
import { useLoaded } from "../../hooks/use-loaded.js";
import { translateNow, useT } from "../../lib/i18n.js";
import { mapOutcome, type Outcome } from "../../lib/ipc.js";
import type { UiKey } from "../../locales/en.js";
import { Button } from "../../ui/Button.js";
import { Command } from "../../ui/Command.js";
import { Details } from "../../ui/Details.js";
import { Confirm } from "../../ui/Confirm.js";
import { Modal } from "../../ui/Modal.js";
import { LoadState, Notice, PageHead, PageNote } from "../../ui/Parts.js";
import { QrCode } from "../../ui/QrCode.js";
import { Switch } from "../../ui/Switch.js";
import { withParts } from "../../ui/with-parts.js";
import { useWorkspace } from "../shell/Workspace.js";
import { askHub } from "../welcome/hub-api.js";
import { CommandDetails } from "./CommandDetails.js";
import { useProven } from "./household-api.js";

/** What is open over the page. */
type Open = { readonly what: "qr"; readonly url: string } | { readonly what: "home-off" } | { readonly what: "tailscale-off" };

/** Settings → Access: every place Tavi can be opened from, each reaching further than the one before, for an admin. */
export function Access({ origin = globalThis.location?.origin }: { /** The page's own address. */ readonly origin?: string }) {
  const t = useT();
  const { client } = useWorkspace();
  const { data, error, loading, reload } = useLoaded(() => askHub(client, { action: "status" }));
  const { busy, note, tone, run } = useAction(reload);
  const { askProven, dialog } = useProven();
  const [open, setOpen] = useState<Open>();
  const close = (): void => setOpen(undefined);
  /** What was turned off was what this page is open at: it is cut off before the answer, and can ask nothing more. */
  const [closed, setClosed] = useState<"home" | "tailscale">();
  const closing = async (what: "home" | "tailscale", here: boolean, asked: Promise<Outcome<HubStatus>>): Promise<Outcome<HubStatus>> => {
    const answer = await asked;
    if (here && !answer.ok && answer.code === CLIENT_DISCONNECTED) setClosed(what);
    return answer;
  };

  const turnTailscale = async (on: boolean): Promise<void> =>
    await run("tailscale", async () =>
      mapOutcome(
        await closing(
          "tailscale",
          !on && origin === data?.tailscale,
          askProven<HubStatus>(async (password) =>
            askHub(client, { action: "tailscale", on, ...(password === undefined ? {} : { password }) }),
          ),
        ),
        ({ tailscale }) =>
          tailscale === undefined
            ? translateNow("settings.access.tailscaleIsOff")
            : translateNow("settings.access.tailscaleIsOn", { url: tailscale }),
      ),
    );
  const turnHomeOff = async (): Promise<void> =>
    await run("home", async () =>
      mapOutcome(
        await closing(
          "home",
          data?.urls.some((url) => url === origin) === true,
          askProven<HubStatus>(async (password) => askHub(client, { action: "off", ...(password === undefined ? {} : { password }) })),
        ),
        () => undefined,
      ),
    );

  if (closed !== undefined)
    return (
      <section className="settings settings-column">
        <PageHead className="settings-head" title={t("settings.access.title")} />
        <Notice role="status">{t(closed === "tailscale" ? "settings.access.closedHere" : "settings.access.closedHome")}</Notice>
        {closed === "tailscale" ? null : <CommandDetails of={t("settings.access.title")} command="tavi ui" />}
      </section>
    );
  return (
    <section className="settings settings-column">
      <PageHead className="settings-head" title={t("settings.access.title")} description={t("settings.access.description")} />
      <LoadState error={error} reload={reload} loading={loading && data === undefined}>
        <PageNote tone={tone} note={note} />
      </LoadState>
      {data === undefined ? null : (
        <Steps
          status={data}
          busy={busy !== undefined}
          onQr={(url) => setOpen({ what: "qr", url })}
          onHomeOff={() => setOpen({ what: "home-off" })}
          onTailscale={() => (data.tailscale === undefined ? void turnTailscale(true) : setOpen({ what: "tailscale-off" }))}
        />
      )}
      {open?.what === "qr" ? (
        <Modal title={t("settings.access.qrTitle")} onClose={close}>
          <div className="pairing-layout">
            <QrCode value={open.url} label={t("settings.access.qrLabel", { url: open.url })} />
            <div className="pairing-details">
              <Command>{open.url}</Command>
              <p className="settings-description">
                {t(
                  open.url === data?.tailscale
                    ? "settings.access.qrTailscale"
                    : open.url === data?.publicUrl
                      ? "settings.access.qrOwn"
                      : "settings.access.qrAbout",
                )}
              </p>
            </div>
          </div>
        </Modal>
      ) : null}
      {open?.what === "home-off" ? (
        <Confirm
          title={t("settings.access.homeOffTitle")}
          message={t("settings.access.homeOffAbout")}
          action={t("settings.access.turnOff")}
          onClose={close}
          onConfirm={turnHomeOff}
        >
          <Details of={t("settings.access.home")}>
            {withParts(t("settings.access.homeOffMore"), { ui: <Command>tavi ui</Command>, hub: <Command>tavi hub on</Command> })}
          </Details>
        </Confirm>
      ) : null}
      {open?.what === "tailscale-off" ? (
        <Confirm
          title={t("settings.access.tailscaleOffTitle")}
          message={t(origin === data?.tailscale ? "settings.access.tailscaleOffHere" : "settings.access.tailscaleOffAbout")}
          action={t("settings.access.turnOff")}
          onClose={close}
          onConfirm={async () => await turnTailscale(false)}
        />
      ) : null}
      {dialog}
    </section>
  );
}

function Steps({
  status,
  busy,
  onQr,
  onHomeOff,
  onTailscale,
}: {
  readonly status: HubStatus;
  readonly busy: boolean;
  readonly onQr: (url: string) => void;
  readonly onHomeOff: () => void;
  readonly onTailscale: () => void;
}) {
  const t = useT();
  const { urls, tailscale, publicUrl } = status;
  const plain = urls.filter((url) => url.startsWith("http://"));
  const shared = { status, onQr } as const;
  return (
    <ol className="access-steps list-reset">
      <Step
        number={1}
        title="settings.access.here"
        about="settings.access.hereAbout"
        end={<span className="badge badge-muted">{t("settings.access.always")}</span>}
      />
      <Step
        number={2}
        title="settings.access.home"
        about="settings.access.homeAbout"
        end={<Switch on={status.mode === "hub"} label={t("settings.access.home")} disabled={busy} onToggle={onHomeOff} />}
      >
        {plain.length === 0 ? <Notice>{t("settings.access.homeNone")}</Notice> : <Addresses urls={plain} {...shared} />}
        {plain.length === 0 ? null : <Notice>{t("settings.access.plainHttp")}</Notice>}
      </Step>
      <Step
        number={3}
        title="settings.access.tailscale"
        about="settings.access.tailscaleAbout"
        end={<Switch on={tailscale !== undefined} label={t("settings.access.tailscale")} disabled={busy} onToggle={onTailscale} />}
      >
        {tailscale === undefined ? (
          <p className="settings-description">{t("settings.access.tailscaleNeeds")}</p>
        ) : (
          <Addresses urls={[tailscale]} {...shared} />
        )}
        {tailscale === undefined ? null : <p className="settings-description">{t("settings.access.secure")}</p>}
      </Step>
      {publicUrl === undefined ? null : (
        <Step
          number={4}
          title="settings.access.own"
          about="settings.access.ownAbout"
          end={<span className="badge badge-muted">{t("settings.access.fromTerminal")}</span>}
        >
          <Addresses urls={[publicUrl]} {...shared} />
          <CommandDetails of={t("settings.access.own")} command="tavi hub on --public-url" />
        </Step>
      )}
    </ol>
  );
}

function Step({
  number,
  title,
  about,
  end,
  children,
}: {
  readonly number: number;
  readonly title: UiKey;
  readonly about: UiKey;
  /** Its switch, or why it has none. */
  readonly end: ReactNode;
  readonly children?: ReactNode;
}) {
  const t = useT();
  return (
    <li className="access-step">
      <div className="access-step-head">
        <span className="access-step-number" aria-hidden="true">
          {number}
        </span>
        <span className="credential-name">
          <strong>{t(title)}</strong>
          <span className="meta-sm">{t(about)}</span>
        </span>
        {end}
      </div>
      {children === undefined ? null : <div className="access-step-body">{children}</div>}
    </li>
  );
}

/** Addresses that lead to the same place, each saying when nothing answers there, with a code of the first that does. */
function Addresses({
  urls,
  status: { open, followed },
  onQr,
}: {
  readonly urls: readonly string[];
  readonly status: HubStatus;
  readonly onQr: (url: string) => void;
}) {
  const t = useT();
  const first = urls.find((url) => open.includes(url));
  return (
    <>
      <ul className="access-addresses list-reset">
        {urls.map((url) => (
          <li key={url}>
            <Command>{url}</Command>
            {first === undefined || open.includes(url) ? null : <span className="meta-sm"> {t("settings.access.closed")}</span>}
          </li>
        ))}
      </ul>
      {first === undefined ? (
        <>
          <Notice>{t(followed ? "settings.access.notOpened" : "settings.access.notServed")}</Notice>
          <CommandDetails of={urls[0] ?? t("settings.access.title")} command="tavi ui" />
        </>
      ) : (
        <div className="actions">
          <Button onClick={() => onQr(first)}>{t("settings.access.showQr")}</Button>
        </div>
      )}
    </>
  );
}
