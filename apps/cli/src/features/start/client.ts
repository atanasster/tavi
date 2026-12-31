import { existsSync } from "node:fs";
import { createServer } from "node:net";

import {
  DEFAULT_HUB_PORT,
  DEFAULT_WORKSPACE_ID,
  isProtocolMismatch,
  type DoorStatus,
  type HubStatus,
  type OnboardingStatus,
} from "@tavi/contracts";
import { coreEnglish, type CoreT } from "@tavi/contracts/locales/core";
import { errorMessage } from "@tavi/contracts/util";
import { makePrivateDirectory, openerShowsUrl, openUrl, prefixedId } from "@tavi/node-kit";

import { BUILD_ID } from "../../build-id.js";
import { EXIT } from "../../cli/exit.js";
import type { CliIo } from "../../cli/io.js";
import { connectLiveOwner } from "../../cli/owner-connection.js";
import type { ResolvedDataDirectory } from "../../cli/store.js";
import { terminalText } from "../../shared/terminal-text.js";
import { ownerWords, pageIn } from "../../shared/terminal-words.js";
import { isUiAt, leaveUiLink } from "../../shared/ui-links.js";
import { GLYPHS } from "../../tui/theme.js";
import { ONBOARD_EXIT } from "../onboard/flow.js";
import { unitRunsFrom } from "../onboard/facts.js";
import { createTerminalPrompter, OnboardCancelled, type Prompter } from "../onboard/prompter.js";
import { defaultStepSystem, serviceLogCommand, taskWaitsForSignIn, userScopeRunner, type StepSystem } from "../onboard/steps.js";
import { wslKeepRunningHint } from "../sandbox/wsl-keep-running.js";
import { hasMatterServer } from "../things/matter.js";
import { sharedHostNote } from "../ui/client.js";
import { serviceManager, type Ran, type ServiceManager } from "./manager.js";
import type { StartCommandOptions, StopCommandOptions } from "./parse.js";
import { startRecord, type StartRecord } from "./record.js";
import { bringUp, isWritten, labelOf, partAt, PARTS, partTaken, portIn, takeDown } from "./units.js";

/** What a running owner says of itself. */
export interface OwnerAnswer {
  /** A service manager runs it. */
  readonly service: boolean;
  /** Where the page of its hub is, with the hub on. */
  readonly hubPort?: number;
  readonly doorOn: boolean;
  readonly words: CoreT;
}

/** One that is there and does not answer, as while it starts: `why` is what the attempt met. */
interface OwnerSilent {
  readonly why: string;
}

/** `outdated`: it is of a version that this one cannot talk to. */
export type OwnerSays = "outdated" | OwnerSilent | OwnerAnswer;

export const isAnswer = (owner: OwnerSays | undefined): owner is OwnerAnswer => typeof owner === "object" && "words" in owner;
const isSilent = (owner: OwnerSays | undefined): owner is OwnerSilent => typeof owner === "object" && "why" in owner;

/** What `tavi start` reads and does beside the service manager, injectable for tests. */
export interface StartHooks {
  readonly system?: StepSystem;
  readonly prompter?: () => Promise<Prompter>;
  /** Undefined: none is there. */
  readonly ownerSays?: () => Promise<OwnerSays | undefined>;
  /** Tells setup that the service named is this account's own. */
  readonly recordService?: (label: string) => Promise<void>;
  /** Whether this data directory's own page answers there, as it proves. */
  readonly pageAnswers?: (origin: string) => Promise<boolean>;
  readonly portFree?: (port: number) => Promise<boolean>;
  readonly openBrowser?: (url: string) => Promise<boolean>;
  /** This build of Tavi: a service another build started is started again. */
  readonly build?: string;
  readonly remoteOwner?: () => Promise<string | undefined>;
}

const OWNER_WAIT_MS = 60_000;
const PAGE_WAIT_MS = 30_000;
/** How long a page that should be running has before it is started again. */
const PAGE_LOOK_MS = 3_000;
const LOOK_MS = 250;
/** How long Windows has to run a task before it is asked whether it waits for somebody to sign in. */
const SIGN_IN_LOOK_MS = 5_000;
/** A link the browser opens at once, and one a person carries to it by hand. */
const OPENED_LINK_MS = 60_000;
const PRINTED_LINK_MS = 10 * 60_000;
/** How many ports after a taken one are tried. */
const PORTS_TRIED = 20;

/** `tavi start`: the owner, its page and its door, now and at every login, and the page open and signed in. */
export async function startCommand(
  options: ResolvedDataDirectory<StartCommandOptions>,
  io: CliIo,
  hooks: StartHooks = {},
): Promise<number> {
  const { dataDirectory } = options;
  const system = hooks.system ?? defaultStepSystem(dataDirectory, userScopeRunner);
  const ownerSays = hooks.ownerSays ?? (async () => await askOwner(dataDirectory));
  let t: CoreT = coreEnglish;
  const say = (text: string): void => io.stdout(`${pageIn(t, text, io.columns)}\n`);
  const refuse = (text: string): number => {
    io.stderr(`${pageIn(t, text, io.columns)}\n`);
    return EXIT.unavailable;
  };

  const elsewhere = await (hooks.remoteOwner ?? (async () => await remoteOwner(dataDirectory)))();
  if (elsewhere !== undefined) return refuse(t("cli.start.elsewhere", { target: terminalText(elsewhere) }));
  const manager = system.wsl === 1 ? undefined : serviceManager(system);
  if (manager === undefined || !(await manager.answers())) return refuse(t("cli.start.byHand"));
  const noAnswer = (said: OwnerSays | undefined): number => {
    const refused = refuse(t("cli.start.noAnswer", { log: serviceLogCommand(manager.kind, labelOf("serve"), dataDirectory) }));
    if (isSilent(said)) io.stderr(`${terminalText(said.why)}\n`);
    return refused;
  };

  // One that is starting, as just after a login or while it upgrades its data, is waited for and never cut off.
  let owner = await ownerSays();
  if (isSilent(owner)) {
    say(t("cli.start.starting"));
    owner = await waitFor(system, OWNER_WAIT_MS, ownerSays, (one) => !isSilent(one));
    if (isSilent(owner)) return noAnswer(owner);
  }
  if (isAnswer(owner)) t = owner.words;
  const there = await partAt(manager, system, "serve");
  const taken = await partTaken(manager, system, "serve");
  if (!isAnswer(owner)) {
    if (taken !== undefined) return refuse(t(taken.ours ? "cli.start.systemService" : "cli.start.anothers", { path: taken.path }));
    // Not one of a service here, so one in a terminal: a service beside it could never have the data.
    if (owner === "outdated" && there === undefined) return refuse(t("cli.start.olderByHand"));
  }
  // Somebody's own to start and stop: the page is opened on it, and nothing of it is changed.
  const byHand = isAnswer(owner) && !owner.service;
  const otherwise = isAnswer(owner) && owner.service && (there === undefined || taken?.ours === true);
  const leaveOwner = byHand || otherwise;

  const record = startRecord(dataDirectory);
  let atLogin = options.login ?? (leaveOwner ? (await partAt(manager, system, "ui"))?.atLogin : there?.atLogin === true || undefined);
  // Asked until it is answered; and again where a service that a login started was taken out elsewhere, which is not put back unasked.
  const answered = record.atLogin();
  if (atLogin === undefined && !leaveOwner && io.isTty && (there === undefined ? answered !== false : answered === undefined)) {
    atLogin = await askLogin(hooks.prompter, io, t);
    if (atLogin === undefined) return ONBOARD_EXIT.cancelled;
    record.keep({ atLogin });
  }
  if (options.login !== undefined && !leaveOwner) record.keep({ atLogin: options.login });
  atLogin ??= false;
  if (system.wsl === 2) {
    const hint = wslKeepRunningHint();
    if (hint !== undefined) say(hint);
  }

  // The owner makes its folder private as it is made; whoever is first here does the same.
  if (!existsSync(dataDirectory)) makePrivateDirectory(dataDirectory);
  const how = { record, build: hooks.build ?? BUILD_ID, again: owner === "outdated" };
  let kept: string | undefined;
  if (!leaveOwner) {
    if (!isAnswer(owner)) say(t("cli.start.starting"));
    const up = await bringUp(manager, system, { part: "serve", atLogin }, how);
    if (up.failed !== undefined) return refuse(couldNot(up.failed, t));
    if (options.login === false && up.atLogin) kept = there?.path;
    atLogin = up.atLogin;
    const waitsForSignIn = async (): Promise<boolean> => manager.kind === "task" && (await taskWaitsForSignIn(system, labelOf("serve")));
    owner = await waitFor(system, SIGN_IN_LOOK_MS, ownerSays, isAnswer);
    if (!isAnswer(owner) && (await waitsForSignIn())) return refuse(t("cli.start.signInFirst"));
    if (!isAnswer(owner)) owner = await waitFor(system, OWNER_WAIT_MS, ownerSays, isAnswer);
    if (!isAnswer(owner)) return noAnswer(owner);
    t = owner.words;
    if (atLogin && up.written)
      await (hooks.recordService ?? (async (label) => await recordService(dataDirectory, label)))(labelOf("serve"));
  }
  if (!isAnswer(owner)) return noAnswer(owner);

  const page = await bringPageUp({ manager, system, hooks, owner, options, atLogin, how });
  if ("failed" in page) return refuse(couldNot(page.failed, t));
  if ("taken" in page) return refuse(t("cli.start.portTaken", { port: String(page.taken) }));
  if (page.origin === undefined) return refuse(t("cli.start.noPage"));
  if (owner.doorOn && (await partTaken(manager, system, "door")) === undefined) {
    const door = await bringUp(manager, system, { part: "door", atLogin }, how);
    if (door.failed !== undefined) io.stderr(`${couldNot(door.failed, t)}\n`);
  }
  // There once the home has a light or a plug for it.
  if (manager.kind !== "task" && hasMatterServer(dataDirectory) && (await partTaken(manager, system, "matter")) === undefined) {
    const matter = await bringUp(manager, system, { part: "matter", atLogin }, how);
    if (matter.failed !== undefined) io.stderr(`${couldNot(matter.failed, t)}\n`);
  }

  const now = byHand ? "runsByHand" : otherwise ? "runsOtherwise" : atLogin ? "runsAtLogin" : "runsNow";
  say(`${GLYPHS.done} ${t(`cli.start.${now}`)}`);
  if (kept !== undefined) say(t("cli.stop.kept", { path: kept }));
  const lingers = atLogin && !leaveOwner ? await manager.linger?.() : undefined;
  if (lingers !== undefined) say(t("cli.start.linger", { command: lingers }));
  if (page.takesLinks) await openPage(page.origin, options, io, hooks, t, say);
  else say(t("cli.start.signInThere", { origin: page.origin }));
  if (!leaveOwner) say(t(atLogin ? "cli.start.howToStop" : "cli.start.howToKeep"));
  return EXIT.ok;
}

/**
 * `tavi stop`: what `tavi start` started ends now, and with `--no-login` for good. With `uninstalling`, every service that runs the program in that folder is taken out too, whoever wrote
 * its file, since the program it starts is about to be gone; and only what went wrong is said.
 */
export async function stopCommand(
  options: ResolvedDataDirectory<StopCommandOptions>,
  io: CliIo,
  hooks: StartHooks = {},
  uninstalling?: string,
): Promise<number> {
  const { dataDirectory, forget } = options;
  const system = hooks.system ?? defaultStepSystem(dataDirectory, userScopeRunner);
  const elsewhere = await (hooks.remoteOwner ?? (async () => await remoteOwner(dataDirectory)))();
  if (elsewhere !== undefined) {
    io.stderr(`${pageIn(coreEnglish, coreEnglish("cli.stop.elsewhere", { target: terminalText(elsewhere) }), io.columns)}\n`);
    return EXIT.unavailable;
  }
  const ownerSays = hooks.ownerSays ?? (async () => await askOwner(dataDirectory));
  const before = await ownerSays();
  const t = isAnswer(before) ? before.words : coreEnglish;
  const say = (text: string): void => io.stdout(`${pageIn(t, text, io.columns)}\n`);
  const fail = (text: string): number => {
    io.stderr(`${pageIn(t, text, io.columns)}\n`);
    return EXIT.unavailable;
  };
  const record = startRecord(dataDirectory);
  const manager = serviceManager(system);
  let stopped = 0;
  let comesBack = false;
  const kept: string[] = [];
  // The owner last: what runs beside it is its client.
  for (const part of manager === undefined ? [] : [...PARTS].reverse()) {
    if (manager === undefined) break;
    const there = await partAt(manager, system, part);
    // One of its name that is another data directory's is not this one's to stop.
    if (there === undefined || (await partTaken(manager, system, part))?.ours === false) continue;
    const programGoes = uninstalling !== undefined && unitRunsFrom(there.text, uninstalling);
    // Another install's, on the same data: it goes on.
    if (uninstalling !== undefined && !programGoes) continue;
    // One that no login starts has nothing to wait there for.
    if (programGoes || ((forget || !there.atLogin) && isWritten(manager, system, part, there, record))) {
      const failed = await takeDown(manager, system, part, there);
      if (failed !== undefined) return fail(couldNot(failed, t));
    } else {
      await manager.stop(labelOf(part), there.atLogin);
      comesBack ||= there.atLogin;
      if (forget) kept.push(there.path);
    }
    stopped += 1;
  }
  if (forget && record.atLogin() !== undefined) record.keep({ atLogin: false });
  const after = await waitFor(system, before === undefined ? 0 : 15_000, ownerSays, (one) => one === undefined);
  if (after !== undefined) return fail(t("cli.stop.stillRuns"));
  if (uninstalling !== undefined) return EXIT.ok;
  if (stopped === 0 && before === undefined) say(t("cli.stop.notRunning"));
  else say(`${GLYPHS.done} ${t(comesBack ? (forget ? "cli.stop.nowOnly" : "cli.stop.untilLogin") : "cli.stop.stopped")}`);
  return kept.length === 0 ? EXIT.ok : fail(kept.map((path) => t("cli.stop.kept", { path })).join("\n"));
}

const couldNot = (ran: Ran, t: CoreT): string =>
  t("onboard.say.commandFailed", { command: ran.command, output: terminalText(ran.output.trim().slice(0, 300)) });

/** The first answer that will do, or the last one once `ms` have passed. */
async function waitFor<T>(
  system: Pick<StepSystem, "sleep">,
  ms: number,
  ask: () => Promise<T>,
  enough: (answer: T) => boolean,
): Promise<T> {
  for (let waited = 0; ; waited += LOOK_MS) {
    const answer = await ask();
    if (enough(answer) || waited >= ms) return answer;
    await system.sleep(LOOK_MS);
  }
}

/** Whether Tavi is to start at every login; undefined when the question was left. */
async function askLogin(open: StartHooks["prompter"], io: CliIo, t: CoreT): Promise<boolean | undefined> {
  const prompter = await (open?.() ?? createTerminalPrompter({ input: process.stdin, write: io.stdout }));
  prompter.useWords?.(t);
  try {
    return await prompter.confirm({ label: t("cli.start.askLogin"), default: true });
  } catch (error) {
    if (error instanceof OnboardCancelled) return undefined;
    throw error;
  } finally {
    prompter.close();
  }
}

/** Where the page is and whether it takes a link left for it; no origin where it was started and never answered. */
type Page =
  | { readonly origin: string | undefined; readonly takesLinks: boolean }
  | { readonly failed: Ran }
  /** Another program has the port that was asked for. */
  | { readonly taken: number };

async function bringPageUp({
  manager,
  system,
  hooks,
  owner,
  options,
  atLogin,
  how,
}: {
  readonly manager: ServiceManager;
  readonly system: StepSystem;
  readonly hooks: StartHooks;
  readonly owner: OwnerAnswer;
  readonly options: ResolvedDataDirectory<StartCommandOptions>;
  readonly atLogin: boolean;
  readonly how: { readonly record: StartRecord; readonly build: string; readonly again: boolean };
}): Promise<Page> {
  const answers = hooks.pageAnswers ?? (async (origin: string) => await isUiAt(options.dataDirectory, origin));
  const free = hooks.portFree ?? portFree;
  const { record } = how;
  const usual = owner.hubPort ?? DEFAULT_HUB_PORT;
  const taken = await partTaken(manager, system, "ui");
  const there = await partAt(manager, system, "ui");
  const named = there === undefined ? record.port() : portIn(there.text);
  let port = options.port ?? named ?? usual;
  /** Where it is now: one that ran before the hub was turned on is still where it was then. */
  const at = async (ms: number): Promise<string | undefined> => {
    const origins = [...new Set([port, ...(options.port === undefined ? [record.port() ?? usual, usual] : [])])].map(
      (one) => `http://127.0.0.1:${String(one)}`,
    );
    return await waitFor(
      system,
      ms,
      async () => {
        for (const origin of origins) if (await answers(origin)) return origin;
        return undefined;
      },
      (origin) => origin !== undefined,
    );
  };
  // Kept running by somebody else's service. An administrator's may not write here, so it can take no link.
  if (taken !== undefined) return { origin: await at(PAGE_LOOK_MS), takesLinks: false };

  const found = await at(there === undefined ? 0 : PAGE_LOOK_MS);
  if (found === undefined && !(await free(port))) {
    // Its port went to another program, as it may after a restart.
    if (options.port !== undefined || (there !== undefined && !isWritten(manager, system, "ui", there, record))) return { taken: port };
    let next = port;
    for (let tried = 0; tried < PORTS_TRIED && !(await free(next)); tried += 1) next += 1;
    port = next;
  }
  const wish = { part: "ui" as const, atLogin, ...(port === usual && named === undefined ? {} : { port }) };
  const up = await bringUp(manager, system, wish, { ...how, again: how.again || (there !== undefined && found === undefined) });
  if (up.failed !== undefined) return { failed: up.failed };
  const origin = await at(PAGE_WAIT_MS);
  if (origin !== undefined && up.written) record.keep({ port: Number(new URL(origin).port) });
  return { origin, takesLinks: true };
}

async function openPage(
  origin: string,
  options: ResolvedDataDirectory<StartCommandOptions>,
  io: CliIo,
  hooks: StartHooks,
  t: CoreT,
  say: (text: string) => void,
): Promise<void> {
  if (!options.printUrl && (await (hooks.openBrowser ?? openUrl)(leaveUiLink(options.dataDirectory, origin, OPENED_LINK_MS)))) {
    say(t("cli.start.opened", { origin }));
    if (openerShowsUrl()) io.stderr(sharedHostNote("tavi start"));
    return;
  }
  io.stdout(`${t("cli.start.openThis")}\n\n  ${leaveUiLink(options.dataDirectory, origin, PRINTED_LINK_MS)}\n\n`);
  if ((process.env["SSH_CONNECTION"] ?? "") !== "") {
    const { port } = new URL(origin);
    say(t("cli.start.overSsh", { command: `ssh -L ${port}:127.0.0.1:${port} …` }));
  }
}

/** Whether a program of this account could listen at `port` of this computer now. */
async function portFree(port: number): Promise<boolean> {
  const server = createServer();
  return await new Promise((resolve) => {
    server.once("error", () => resolve(false));
    server.listen({ host: "127.0.0.1", port, exclusive: true }, () => server.close(() => resolve(true)));
  });
}

export async function remoteOwner(dataDirectory: string): Promise<string | undefined> {
  const { readRemoteMirror } = await import("@tavi/runtime/owner-attach");
  return readRemoteMirror(dataDirectory)?.target;
}

/** What a running owner says; undefined where none is. */
export async function askOwner(dataDirectory: string): Promise<OwnerSays | undefined> {
  let client: Awaited<ReturnType<typeof connectLiveOwner>>;
  try {
    client = await connectLiveOwner(dataDirectory, []);
  } catch (error) {
    return isProtocolMismatch(error) ? "outdated" : { why: errorMessage(error) };
  }
  if (client === undefined) return undefined;
  try {
    const ask = async <T>(command: "onboarding" | "hub" | "door", payload: Record<string, unknown>): Promise<T | undefined> => {
      const answer = await client.request(command, payload as never, prefixedId("start"), { timeoutMs: 5_000 });
      return answer.ok ? (answer.result as T) : undefined;
    };
    const status = await ask<OnboardingStatus>("onboarding", { action: "status", workspaceId: DEFAULT_WORKSPACE_ID, surface: "cli" });
    // Its store is still opening.
    if (status === undefined) return { why: "it is still opening its data" };
    const [hub, door, words] = await Promise.all([
      ask<HubStatus>("hub", { action: "status" }),
      ask<DoorStatus>("door", { action: "status" }),
      ownerWords(client),
    ]);
    return {
      service: status.steps.find((step) => step.kind === "service")?.detail === "Running as a service",
      ...(hub?.mode === "hub" ? { hubPort: hub.port } : {}),
      doorOn: door?.on === true,
      words,
    };
  } catch (error) {
    return { why: errorMessage(error) };
  } finally {
    client.close();
  }
}

/** Setup then knows the service as this account's own, and offers to change it. */
async function recordService(dataDirectory: string, label: string): Promise<void> {
  const client = await connectLiveOwner(dataDirectory, ["onboarding"]);
  if (client === undefined) return;
  try {
    await client.request(
      "onboarding",
      { action: "created", workspaceId: DEFAULT_WORKSPACE_ID, step: "service", ref: label },
      prefixedId("start"),
      { timeoutMs: 5_000 },
    );
  } finally {
    client.close();
  }
}
