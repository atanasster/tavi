import { useCallback, useEffect, useId, useState, type FormEvent, type ReactNode } from "react";

import type { HomeServer, LocalModelStatus, NoLocalModelReason, OnboardingConnectAnswer } from "@tavi/contracts";

import { decimal, formatTokens, hostOf } from "../../lib/format.js";
import { translateNow, useT } from "../../lib/i18n.js";
import type { Outcome } from "../../lib/ipc.js";
import type { UiKey } from "../../locales/en.js";
import { Button } from "../../ui/Button.js";
import { Command } from "../../ui/Command.js";
import { FieldParts } from "../../ui/Field.js";
import { Failure, Notice, Pending } from "../../ui/Parts.js";
import { withParts } from "../../ui/with-parts.js";
import { connectHome, homeServers, localModel, type LocalModelAsk } from "./onboarding-api.js";
import { type StepProps, useFocusOnEnter, Working } from "./WelcomeStepParts.js";

/** How often the page reads the owner's one job while it runs. */
const POLL_MS = 1_000;

/** A size as Ollama's own library says it: whole gigabytes past ten. */
const gigabytes = (bytes: number): string => translateNow("welcome.home.gigabytes", { size: decimal(bytes / 1e9, bytes >= 1e10 ? 0 : 1) });

const NONE: Readonly<Record<NoLocalModelReason, UiKey>> = {
  "raspberry-pi": "welcome.home.none.raspberryPi",
  "no-graphics": "welcome.home.none.noGraphics",
  memory: "welcome.home.none.memory",
  disk: "welcome.home.none.disk",
  untried: "welcome.home.none.untried",
};

const PHASES: Readonly<Record<NonNullable<LocalModelStatus["job"]>["phase"], UiKey>> = {
  install: "welcome.home.installing",
  start: "welcome.home.starting",
  download: "welcome.home.downloading",
  size: "welcome.home.sizing",
};

/** How long is left, by the minute: a figure that jumps by the second says less. */
function timeLeft(seconds: number | undefined): string {
  if (seconds === undefined) return "";
  if (seconds < 60) return translateNow("welcome.home.leftSoon");
  if (seconds < 90 * 60) return translateNow("welcome.home.leftMinutes", { count: Math.ceil(seconds / 60) });
  return translateNow("welcome.home.leftHours", { hours: decimal(seconds / 3_600) });
}

/** The job as it stands: what it is doing, how much of the download is here and how long the rest takes. */
function JobProgress({ job, name }: { readonly job: NonNullable<LocalModelStatus["job"]>; readonly name: string }) {
  const t = useT();
  const { received, total } = job;
  const sized = (job.phase === "download" || job.phase === "install") && received !== undefined && total !== undefined && total > 0;
  return (
    <>
      <Working>{t(job.waiting === true ? "welcome.home.waiting" : PHASES[job.phase], { name })}</Working>
      {sized ? (
        <>
          <progress className="delete-progress" max={total} value={Math.min(received, total)} aria-label={t("welcome.home.progress")} />
          <p className="hint">
            {/* The installer is a fifth of a gigabyte: its bar says more than figures would. */}
            {job.phase === "download" ? `${t("welcome.home.received", { received: gigabytes(received), total: gigabytes(total) })} ` : ""}
            {job.waiting === true ? "" : timeLeft(job.secondsLeft)}
          </p>
        </>
      ) : null}
    </>
  );
}

/**
 * A model on this computer, from nothing: the one that fits it, with its size and licence, Ollama installed by its own
 * installer after a clear yes, then the download with its progress. The owner does the work, so a page that is closed
 * and opened again finds the job where it is.
 */
export function LocalModelPanel(
  props: StepProps & {
    readonly onBack: () => void;
    readonly onConnected: (answer: OnboardingConnectAnswer) => void;
    /** Use another computer's model instead. */
    readonly onHome: () => void;
  },
) {
  const { client, workspaceId, onConnected } = props;
  const t = useT();
  const [status, setStatus] = useState<LocalModelStatus>();
  const [problem, setProblem] = useState<string>();
  const [asking, setAsking] = useState(false);
  const entered = useFocusOnEnter(status === undefined);

  const take = useCallback((answer: Outcome<LocalModelStatus>): void => {
    if (!answer.ok) return setProblem(answer.message);
    setProblem(undefined);
    setStatus(answer.value);
  }, []);
  const look = useCallback(
    async () => take(await localModel(client, workspaceId, { action: "local-status", look: true })),
    [client, workspaceId, take],
  );
  useEffect(() => {
    void look();
  }, [look]);

  const job = status?.job;
  const running = job?.state === "running";
  useEffect(() => {
    if (!running) return;
    let left = false;
    const timer = setTimeout(() => {
      void localModel(client, workspaceId, { action: "local-status" }).then((answer) => {
        // Not reached for a moment: the owner goes on with the download, and the next look finds it.
        if (!left) setStatus((held) => (answer.ok ? answer.value : held === undefined ? held : { ...held }));
      });
    }, POLL_MS);
    return () => {
      left = true;
      clearTimeout(timer);
    };
  }, [running, status, client, workspaceId]);

  const connection = job?.state === "done" ? job.connection : undefined;
  useEffect(() => {
    if (connection !== undefined) onConnected(connection);
    // The page's own callback is new on every render; the connection is what this waits for.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connection]);

  const act = async (what: LocalModelAsk): Promise<void> => {
    setAsking(true);
    take(await localModel(client, workspaceId, what));
    setAsking(false);
  };

  const back = (
    <Button variant="ghost" onClick={props.onBack}>
      {t("welcome.action.back")}
    </Button>
  );
  if (status === undefined)
    return (
      <div className="welcome-local">
        <Pending label={t("welcome.home.looking")} error={problem} reload={() => void look()} status />
        <div className="actions">{back}</div>
      </div>
    );
  const { offer, none, installer } = status;
  const missing = status.ollama === "missing";
  const stopped = job?.state === "stopped" || job?.state === "failed" ? job : undefined;
  const body = (): ReactNode => {
    if (running && job !== undefined)
      return (
        <>
          <JobProgress job={job} name={offer?.name ?? ""} />
          <p>{t(job.phase === "install" ? "welcome.home.goesOnInstall" : "welcome.home.goesOn")}</p>
          <div className="actions">
            <Button disabled={asking} onClick={() => void act({ action: "local-stop" })}>
              {t("welcome.home.stop")}
            </Button>
          </div>
        </>
      );
    if (offer === undefined)
      return (
        <>
          <p>{t(NONE[none?.reason ?? "no-graphics"], { size: String(none?.needsGb ?? 0) })}</p>
          <p>{t("welcome.home.none.instead")}</p>
          <div className="actions">
            {back}
            <Button variant="primary" onClick={props.onHome}>
              {t("welcome.home.other")}
            </Button>
          </div>
        </>
      );
    return (
      <>
        <p>
          {t(offer.here ? "welcome.home.offerHere" : "welcome.home.offer", {
            name: offer.name,
            size: gigabytes(offer.downloadBytes),
            licence: offer.licence,
            context: formatTokens(Math.round(offer.context / 1_024) * 1_000),
          })}
          {offer.firstSeconds === undefined ? null : ` ${t("welcome.home.offerWait", { count: offer.firstSeconds })}`}
        </p>
        {missing && installer !== undefined ? (
          installer.automatic ? (
            <p>{t("welcome.home.installOffer", { size: gigabytes(installer.downloadBytes) })}</p>
          ) : (
            <Notice>{withParts(t("welcome.home.installByHand"), { command: <Command>{installer.command}</Command> })}</Notice>
          )
        ) : null}
        <div className="actions">
          {back}
          {missing && installer?.automatic !== true ? (
            <Button variant="primary" disabled={asking} onClick={() => void look()}>
              {t("welcome.home.checkAgain")}
            </Button>
          ) : missing ? (
            <Button variant="primary" disabled={asking} onClick={() => void act({ action: "local-install" })}>
              {t("welcome.home.install")}
            </Button>
          ) : (
            <Button variant="primary" disabled={asking} onClick={() => void act({ action: "local-download", model: offer.model })}>
              {t(
                offer.here
                  ? "welcome.home.use"
                  : stopped?.phase !== "download" || stopped.received === undefined
                    ? "welcome.home.download"
                    : "welcome.home.resume",
                {
                  name: offer.name,
                },
              )}
            </Button>
          )}
        </div>
      </>
    );
  };
  return (
    <div className="welcome-local" ref={entered}>
      {body()}
      {stopped?.state === "failed" ? <Failure>{t("welcome.home.failed", { reason: stopped.message ?? "" })}</Failure> : null}
      {problem === undefined ? null : <Failure>{problem}</Failure>}
    </div>
  );
}

/** A model on another computer at home: looked for on the home's network when the person asks, or given by its address. */
export function HomeModelPanel(
  props: StepProps & { readonly onBack: () => void; readonly onConnected: (answer: OnboardingConnectAnswer) => void },
) {
  const { client, workspaceId } = props;
  const t = useT();
  const addressId = useId();
  const entered = useFocusOnEnter();
  const [address, setAddress] = useState("");
  const [found, setFound] = useState<readonly HomeServer[]>();
  const [working, setWorking] = useState<string>();
  const [problem, setProblem] = useState<string>();
  const connect = async (to: string): Promise<void> => {
    setProblem(undefined);
    setWorking(t("welcome.model.connecting", { provider: to }));
    const answer = await connectHome(client, workspaceId, to);
    setWorking(undefined);
    if (!answer.ok) return setProblem(answer.message);
    props.onConnected(answer.value);
  };
  const look = async (): Promise<void> => {
    setProblem(undefined);
    setWorking(t("welcome.home.searching"));
    const answer = await homeServers(client, workspaceId);
    setWorking(undefined);
    if (!answer.ok) return setProblem(answer.message);
    setFound(answer.value.servers);
  };
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    if (address.trim() !== "") void connect(address.trim());
  };
  return (
    <div className="welcome-local" ref={entered}>
      <p>{t("welcome.home.otherLead")}</p>
      <form onSubmit={submit}>
        <p>
          <FieldParts
            id={addressId}
            label={t("welcome.home.address")}
            hintAs="span"
            hintClassName="hint"
            hint={t("welcome.home.addressHint")}
          >
            <input
              type="text"
              autoComplete="off"
              spellCheck={false}
              maxLength={300}
              value={address}
              onChange={(event) => setAddress(event.target.value)}
            />
          </FieldParts>
        </p>
        <div className="actions">
          <Button variant="ghost" onClick={props.onBack}>
            {t("welcome.action.back")}
          </Button>
          <Button disabled={working !== undefined} onClick={() => void look()}>
            {t("welcome.home.look")}
          </Button>
          <Button variant="primary" type="submit" disabled={working !== undefined || address.trim() === ""}>
            {t("welcome.action.connect")}
          </Button>
        </div>
      </form>
      {found === undefined ? null : found.length === 0 ? (
        <Notice>{t("welcome.home.foundNone")}</Notice>
      ) : (
        <ul className="list-reset welcome-local" aria-label={t("welcome.home.found")}>
          {found.map((server) => (
            <li key={server.address}>
              <Button size="sm" disabled={working !== undefined || server.models === 0} onClick={() => void connect(server.address)}>
                {t("welcome.home.server", { address: hostOf(server.address), count: server.models })}
              </Button>
            </li>
          ))}
        </ul>
      )}
      <p className="hint">{withParts(t("welcome.home.ollamaListens"), { setting: <Command>OLLAMA_HOST=0.0.0.0</Command> })}</p>
      {working === undefined ? null : <Working>{working}</Working>}
      {problem === undefined ? null : <Failure>{problem}</Failure>}
    </div>
  );
}
