import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
  ONBOARDING_DONE_STEP_ID,
  ONBOARDING_WHO_STEP_ID,
  onboardingStepDetail,
  serviceSetupCommand,
  type HubStatus,
  type OnboardingFlowAnswer,
  type OnboardingFlowStep,
  type OnboardingStatus,
} from "@tavi/contracts";

import { translateCore, useT } from "../../lib/i18n.js";
import { Icon } from "../../ui/Icon.js";
import { PluginFrame } from "../plugin-host/PluginFrame.js";
import { AppsStep, ChannelsStep } from "./ConnectSteps.js";
import { connectedApps, IdeasStep } from "./IdeasStep.js";
import { completeOnboarding, completeStep, dismissOnboarding, loadFlow, loadStatus, reachedStep, skipStep } from "./onboarding-api.js";
import { LanguageChoice } from "../settings/LanguageChoice.js";
import { AboutStep } from "./WelcomeAboutStep.js";
import { LightsStep } from "./WelcomeLightsStep.js";
import { ModelStep } from "./WelcomeModelStep.js";
import { SearchStep } from "./WelcomeSearchStep.js";
import { TasksStep } from "./WelcomeTasksStep.js";
import { VoiceStep } from "./WelcomeVoiceStep.js";
import { WhoStep } from "./WelcomeWho.js";
import { askHub } from "./hub-api.js";
import type { WelcomeProps, StepProps } from "./WelcomeStepParts.js";
import { withParts } from "../../ui/with-parts.js";
import { Failure, Notice, Pending } from "../../ui/Parts.js";
import { Button } from "../../ui/Button.js";
import { Command } from "../../ui/Command.js";

/**
 * The command that does a step only a terminal can (`elsewhere: "cli"`): the
 * service's for this owner's data directory (SER8 UI-12), else `tavi onboard`.
 */
function terminalCommand(kind: OnboardingFlowStep["kind"], status: OnboardingStatus): string {
  return kind === "service" ? serviceSetupCommand(status.serviceHost) : "tavi onboard";
}

/**
 * Welcome: the onboarding flow on the
 * canvas, one step at a time, each at `/welcome/<stepId>`. Only the model is
 * required; every other step can be skipped, and Do this later goes Home.
 * The stepper is an ordered list with `aria-current`; focus moves to each
 * step's heading; work in progress is announced in a polite live region.
 * The page writes through the owner's own commands, and a key goes to it
 * once, never shown again.
 */

export function Welcome(props: WelcomeProps) {
  const { client, workspaceId, signedIn = false } = props;
  const t = useT();
  const [flow, setFlow] = useState<OnboardingFlowAnswer>();
  const [status, setStatus] = useState<OnboardingStatus>();
  /** Who uses Tavi here, where this page may say: one opened from a terminal link. */
  const [hub, setHub] = useState<HubStatus>();
  const [failure, setFailure] = useState<string>();
  /**
   * The apps connected when this page first read the status: the ideas step's
   * "New with <app>" names only one connected since, during this setup.
   */
  const [appsAtStart, setAppsAtStart] = useState<ReadonlySet<string>>();
  const take = useCallback((read: OnboardingStatus): void => {
    setStatus(read);
    setAppsAtStart((before) => before ?? connectedApps(read));
  }, []);
  const refresh = useCallback(async () => {
    const read = await loadStatus(client, workspaceId);
    if (read.ok) take(read.value);
    else setFailure(read.message);
  }, [client, workspaceId, take]);
  useEffect(() => {
    let live = true;
    void (async () => {
      const [flowRead, statusRead, hubRead] = await Promise.all([
        loadFlow(client, workspaceId),
        loadStatus(client, workspaceId),
        signedIn ? undefined : askHub(client, { action: "status" }),
      ]);
      if (!live) return;
      if (hubRead?.ok === true) setHub(hubRead.value);
      if (!flowRead.ok) setFailure(flowRead.message);
      else setFlow(flowRead.value);
      if (statusRead.ok) take(statusRead.value);
    })();
    return () => {
      live = false;
    };
  }, [client, workspaceId, signedIn, take]);
  // Status is read again when the window regains focus: a step done in another tab or a terminal shows.
  useEffect(() => {
    const onFocus = () => void refresh();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [refresh]);

  /** Every step that applies here. */
  const every = useMemo(() => {
    if (flow === undefined || status === undefined) return [];
    const stateOf = (kind: OnboardingFlowStep["kind"]) => status.steps.find((step) => step.kind === kind)?.state;
    // Every step that applies here, done ones too, checked in the rail: the count is over the whole flow.
    return flow.flow.steps.filter((step) => {
      const state = stateOf(step.kind);
      return state !== undefined && state !== "unavailable";
    });
  }, [flow, status]);
  // Without the steps left for later, until one of them is opened (from Home's checklist), or all are asked for (`?all=1`).
  const opensLater = every.some((step) => step.later === true && step.id === props.stepId);
  const [walksLater, setWalksLater] = useState(false);
  useEffect(() => {
    if (opensLater) setWalksLater(true);
  }, [opensLater]);
  const walksEvery = props.all === true || opensLater || walksLater;
  const steps = useMemo(() => (walksEvery ? every : every.filter((step) => step.later !== true)), [every, walksEvery]);
  const isDone = (candidate: OnboardingFlowStep): boolean => status?.steps.find((entry) => entry.kind === candidate.kind)?.state === "done";
  /** The first step after `from` still to do; -1 when none is (the closing words). */
  const openAfter = (from: number): number => steps.findIndex((candidate, at) => at > from && !isDone(candidate));
  // `done`: past the last step, the flow's closing words (no step may take the id). No step named: the first
  // still to do (`?all=1`: the first of all), or the closing words when every one is done.
  const named = steps.findIndex((step) => step.id === props.stepId);
  const index = props.stepId === ONBOARDING_DONE_STEP_ID ? -1 : named >= 0 ? named : props.all === true ? 0 : openAfter(-1);
  const asksWho =
    hub !== undefined &&
    (props.stepId === ONBOARDING_WHO_STEP_ID ||
      (props.stepId === undefined && (props.all === true || (!hub.chosen && status?.firstRun === true))));
  const step = index < 0 || asksWho ? undefined : steps[index];
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus();
  }, [step?.id, asksWho]);
  // The funnel's "reached", once a step is on screen; the owner counts a visit once.
  const shownKind = step?.kind;
  useEffect(() => {
    if (shownKind !== undefined) void reachedStep(client, workspaceId, shownKind);
  }, [client, workspaceId, shownKind]);
  // Opened on no step (the first-run redirect): the address names the one shown, so it stays shown once done.
  const onStep = props.onStep;
  useEffect(() => {
    if (props.stepId === undefined && asksWho) onStep(ONBOARDING_WHO_STEP_ID, { replace: true });
    if ((props.stepId === undefined || props.stepId === ONBOARDING_WHO_STEP_ID) && step !== undefined) onStep(step.id, { replace: true });
  }, [props.stepId, asksWho, step, onStep]);

  /**
   * The optional steps not set up, but `current` and the ideas and info steps (nothing to set up): what the last
   * step and the done screen name, with where to finish them later (SER8 UI-15).
   */
  const notDone = (current: OnboardingFlowStep | undefined): readonly OnboardingFlowStep[] =>
    every.filter((candidate) => candidate !== current && candidate.kind !== "ideas" && candidate.kind !== "info" && !isDone(candidate));
  if (failure !== undefined && flow === undefined) return <Failure>{failure}</Failure>;
  if (flow === undefined || status === undefined) return <Pending label={t("welcome.page.loading")} className="notice" status />;
  const leave = (): void => props.onLeave();
  const neverAgain = async (): Promise<void> => {
    const dismissed = await dismissOnboarding(client, workspaceId);
    if (!dismissed.ok) return setFailure(t("welcome.page.notTurnedOff", { message: dismissed.message }));
    leave();
  };
  const refused = failure === undefined ? null : <Failure>{failure}</Failure>;
  // No flow is installed: no steps to walk here, only where setup goes on.
  if (status.providerId === null) {
    return (
      <div className="welcome-page">
        <section className="welcome welcome-solo" aria-labelledby="welcome-off">
          <h1 id="welcome-off" ref={heading} tabIndex={-1}>
            {t("welcome.off.title")}
          </h1>
          <p>{withParts(t("welcome.off.body"), { command: <Command>tavi onboard</Command> })}</p>
          <div className="actions">
            <Button variant="primary" onClick={leave}>
              {t("welcome.action.home")}
            </Button>
          </div>
        </section>
      </div>
    );
  }
  if (asksWho) {
    const first = steps[props.all === true ? 0 : openAfter(-1)]?.id ?? ONBOARDING_DONE_STEP_ID;
    return (
      <div className="welcome-page">
        <WhoStep
          client={client}
          hub={hub}
          onRead={setHub}
          onChosen={(chosen, switched) => {
            setHub(chosen);
            if (switched) (props.reload ?? loadPage)(`/welcome/${first}${props.all === true ? "?all=1" : ""}`);
            else props.onStep(first);
          }}
        />
      </div>
    );
  }
  if (step === undefined) {
    return (
      <div className="welcome-page">
        <section className="welcome welcome-solo" aria-labelledby="welcome-done">
          <h1 id="welcome-done" ref={heading} tabIndex={-1}>
            {flow.flow.done.title}
          </h1>
          <p>{flow.flow.done.body}</p>
          <NotDoneSummary steps={notDone(undefined)} />
          <div className="actions">
            <Button
              variant="primary"
              onClick={() => void completeOnboarding(client, workspaceId).then((done) => (done.ok ? leave() : setFailure(done.message)))}
            >
              {t("welcome.action.home")}
            </Button>
          </div>
          {refused}
        </section>
      </div>
    );
  }
  const stepStatus = status.steps.find((candidate) => candidate.kind === step.kind);
  // On to the next step still to do — a done one is there to revisit, never forced — or, walking every step
  // (`?all=1`), the next one.
  const onward = (): string => steps[props.all === true ? index + 1 : openAfter(index)]?.id ?? ONBOARDING_DONE_STEP_ID;
  const next = (): void => {
    void refresh();
    props.onStep(onward());
  };
  const skip = async (): Promise<void> => {
    const skipped = await skipStep(client, workspaceId, step.kind);
    if (!skipped.ok) return setFailure(t("welcome.page.notSkipped", { message: skipped.message }));
    setFailure(undefined);
    setStatus(skipped.value);
    props.onStep(onward());
  };
  const modelOpen = status.steps.find((candidate) => candidate.kind === "model")?.state !== "done";
  /** Leaves Welcome for a chat: that is setup's end, as the last screen's *Go to Home* is, and Home says when ideas come. */
  const toChat = (go: () => void): void => {
    void completeOnboarding(client, workspaceId);
    go();
  };
  // Why the selected flow plugin's steps are not the ones shown: said politely, never blocking.
  const fallback = flow.fallback ?? status.flowFallback;
  const canBack = index > 0;
  // Skip until the step's own action is done, Continue once it is: never both, so neither means the other.
  const canSkip = step.optional && stepStatus?.state !== "done";
  const canContinue = stepStatus?.state === "done";
  return (
    <div className="welcome-page">
      <section className="welcome" aria-labelledby="welcome-step">
        <header className="welcome-rail">
          <p className="welcome-title">{flow.flow.title}</p>
          <p className="welcome-progress meta-sm">
            {t("welcome.rail.progress", { done: steps.filter(isDone).length, total: steps.length })}
          </p>
          <ol className="welcome-stepper list-reset" aria-label={t("welcome.rail.steps")}>
            {steps.map((candidate, at) => (
              <li key={candidate.id} aria-current={at === index ? "step" : undefined} className={at === index ? "current" : undefined}>
                <Button
                  className={isDone(candidate) ? "welcome-step done" : "welcome-step"}
                  disabled={candidate.kind !== "model" && modelOpen}
                  onClick={() => props.onStep(candidate.id)}
                >
                  <span className="welcome-step-mark" aria-hidden="true">
                    {isDone(candidate) ? <Icon name="check" size="sm" /> : String(at + 1)}
                  </span>{" "}
                  <span className="welcome-step-label">{candidate.title}</span>
                  {isDone(candidate) ? <span className="visually-hidden"> {t("welcome.rail.done")}</span> : null}
                </Button>
              </li>
            ))}
          </ol>
          {hub === undefined ? null : (
            <Button variant="link" className="welcome-who-link" onClick={() => props.onStep(ONBOARDING_WHO_STEP_ID)}>
              {t("welcome.rail.who")}
            </Button>
          )}
          <LanguageChoice client={client} workspaceId={workspaceId} />
        </header>
        <div className="welcome-main">
          {fallback === undefined ? null : (
            <Notice className="welcome-fallback" role="status">
              {t("welcome.panel.fallback", { reason: fallback })}
            </Notice>
          )}
          <div className="welcome-panel">
            <p className="eyebrow">
              {t(step.optional ? "welcome.panel.stepOptional" : "welcome.panel.step", { step: index + 1, total: steps.length })}
            </p>
            <h1 id="welcome-step" ref={heading} tabIndex={-1}>
              {step.title}
            </h1>
            {/* Each line of the owner's text is a paragraph of its own, the panel's gap apart, not a bare line break. */}
            {step.body
              .split("\n")
              .filter((line) => line.trim() !== "")
              .map((line) => (
                <p key={line} className="welcome-body">
                  {line}
                </p>
              ))}
            {stepStatus !== undefined && stepStatus.detail !== "" && stepStatus.state !== "todo" ? (
              <p className={stepStatus.state === "done" ? "welcome-state done" : "welcome-state"}>
                {stepStatus.state === "done" ? <Icon name="check" size="sm" /> : null}
                <span>{onboardingStepDetail(stepStatus, translateCore)}</span>
              </p>
            ) : null}
            {stepStatus?.elsewhere === "cli" ? (
              // Only a terminal can do it (installing the service): listed and counted here, with where it is done.
              <>
                <p className="welcome-body">
                  {withParts(t("welcome.panel.terminal"), { command: <code>{terminalCommand(step.kind, status)}</code> })}
                </p>
                {/* On WSL2 the service alone does not keep Tavi running: the distribution stops with its last terminal. */}
                {step.kind === "service" && status.serviceHost?.wslKeepRunning === true ? (
                  <Notice>{translateCore("onboard.say.wslKeepRunning")}</Notice>
                ) : null}
              </>
            ) : (
              <>
                <StepBody
                  {...props}
                  onTry={(prompt, ideaId) => toChat(() => props.onTry?.(prompt, ideaId))}
                  onAsk={props.onAsk === undefined ? undefined : (question) => toChat(() => props.onAsk?.(question))}
                  step={step}
                  status={status}
                  providerId={flow.providerId}
                  appsBefore={appsAtStart}
                  onDone={next}
                  onStatus={setStatus}
                />
                {/* The last step: its question leaves Welcome for a chat, so what was left open is said here. */}
                {step.kind === "ideas" ? <NotDoneSummary steps={notDone(step)} /> : null}
              </>
            )}
            {canBack || canSkip || canContinue ? (
              <div className="welcome-nav">
                {canBack ? (
                  <Button variant="ghost" onClick={() => props.onStep(steps[index - 1]?.id)}>
                    {t("welcome.action.back")}
                  </Button>
                ) : null}
                <span className="welcome-nav-spacer" />
                {canSkip ? (
                  <Button variant="ghost" onClick={() => void skip()}>
                    {t("welcome.nav.skip")}
                  </Button>
                ) : null}
                {canContinue ? (
                  <Button variant="primary" onClick={next}>
                    {t("welcome.action.continue")}
                  </Button>
                ) : null}
              </div>
            ) : null}
          </div>
          {refused}
          <div className="welcome-later">
            <Button variant="link" onClick={leave}>
              {t("welcome.later.later")}
            </Button>
            <Button variant="link" onClick={() => void neverAgain()}>
              {t("welcome.later.never")}
            </Button>
          </div>
        </div>
      </section>
    </div>
  );
}

/** The page loaded again at `path`: what it shows around Welcome depends on whether people sign in. */
const loadPage = (path: string): void => window.location.assign(path);

/** The steps not set up, by their titles, and where to finish them: Home's checklist, or `tavi setup` in a terminal. */
function NotDoneSummary({ steps }: { readonly steps: readonly OnboardingFlowStep[] }) {
  const t = useT();
  if (steps.length === 0) return null;
  return (
    <Notice role="note">
      {t("welcome.summary.notDone", { steps: steps.map((step) => step.title).join(", ") })}{" "}
      {withParts(t("welcome.summary.later"), { command: <Command>tavi setup</Command> })}
    </Notice>
  );
}

function StepBody(props: StepProps) {
  switch (props.step.kind) {
    case "model":
      return <ModelStep {...props} />;
    case "about":
      return <AboutStep {...props} />;
    case "search":
      return <SearchStep {...props} />;
    case "apps":
      return <AppsStep {...props} />;
    case "tasks":
      return <TasksStep {...props} />;
    case "channels":
      return <ChannelsStep {...props} />;
    case "voice":
      return <VoiceStep {...props} />;
    case "lights":
      return <LightsStep {...props} />;
    case "ideas":
      return (
        <IdeasStep
          {...props}
          connectedBefore={props.appsBefore}
          onTry={(prompt, ideaId) => props.onTry?.(prompt, ideaId)}
          onAsk={props.onAsk}
        />
      );
    case "info":
      return <InfoStep {...props} />;
    // The service is the terminal's.
    default:
      return null;
  }
}

/**
 * An info step: the flow's words, the flow plugin's own frame under
 * them when it has one — sandboxed, no network, no channel — and *Got it*,
 * which marks the step seen. Another plugin's contribution is never shown.
 */
function InfoStep(props: StepProps) {
  const t = useT();
  const [problem, setProblem] = useState<string>();
  // The flow's own plugin's, and one that receives nothing, whatever a placement said.
  const item =
    props.step.frame === undefined
      ? undefined
      : props.frames?.items.find(
          (candidate) =>
            candidate.pluginId === props.providerId &&
            candidate.contribution.id === props.step.frame &&
            candidate.contribution.channels.length === 0,
        );
  const bounds = item?.placement.height ?? { min: 120, default: 320, max: 640 };
  const [height, setHeight] = useState(bounds.default);
  const seen = props.status.steps.find((step) => step.kind === "info")?.state === "done";
  const read = async (): Promise<void> => {
    const marked = await completeStep(props.client, props.workspaceId, "info");
    if (!marked.ok) return setProblem(marked.message);
    props.onStatus(marked.value);
    props.onDone();
  };
  return (
    <div className="welcome-info">
      {item === undefined || props.frames === undefined ? null : (
        <PluginFrame
          key={`${item.pluginId}/${item.contribution.id}@${item.contentHash}`}
          className="welcome-frame"
          style={{ height }}
          resolved={item}
          slot="onboarding.step"
          placement={item.placement}
          context={{ workspaceId: props.workspaceId }}
          client={props.frames.client}
          visible
          onRequestHeight={(px) => setHeight(Math.min(bounds.max, Math.max(bounds.min, px)))}
        />
      )}
      {seen ? null : (
        <div className="actions">
          <Button variant="primary" onClick={() => void read()}>
            {t("welcome.info.gotIt")}
          </Button>
        </div>
      )}
      {problem === undefined ? null : <Failure>{problem}</Failure>}
    </div>
  );
}
