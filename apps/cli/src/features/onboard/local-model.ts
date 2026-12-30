import { setTimeout as delay } from "node:timers/promises";

import {
  LOCAL_MODEL_TABLE,
  LocalModelTableSchema,
  TaviError,
  pickLocalModel,
  type Computer,
  type LocalModelRow,
  type LocalModelStatus,
  type LocalModelTable,
  type OnboardingConnectAnswer,
} from "@tavi/contracts";
import { errorMessage } from "@tavi/contracts/util";
import { readJsonBody } from "../../shared/json-body.js";

import { readComputer } from "./computer.js";
import { ollamaAnswers, ollamaHas, ollamaProgram, pullModel, sizedCopy, type OllamaProgram, type PullProgress } from "./ollama.js";

/**
 * A model on this computer, from nothing: what the computer is, which model fits it, and the one job that installs
 * Ollama, downloads the model and gives it room for a chat. Each part starts only when the person asks for it. The job
 * outlives the page that asked, so a page opened again finds it where it is.
 */

/** The bundled list as the repository has it now: read when the offer is opened, so a row can change without a release. */
export const LOCAL_MODEL_LIST_URL = "https://raw.githubusercontent.com/atanasster/tavi/main/packages/contracts/src/local-models.json";
const LIST_MS = 4_000;
const LIST_KEPT_MS = 60 * 60_000;
/** A new Ollama takes this long to answer at most: it prepares its folders first. */
const START_MS = 60_000;
/** How long the download may stand still, over all its tries, before it is the person's to go on with. */
const PATIENCE_MS = 10 * 60_000;
/** How far back the speed is measured. */
const RATE_MS = 20_000;

export interface LocalModelSetupOptions {
  readonly fetch: typeof globalThis.fetch;
  readonly computer?: () => Promise<Computer>;
  readonly program?: OllamaProgram;
  readonly now?: () => number;
  /** Waits between two tries; a test waits less. */
  readonly pause?: (ms: number, signal: AbortSignal) => Promise<void>;
  readonly patienceMs?: number;
  readonly startMs?: number;
  readonly stallMs?: number;
}

/** Connects the workspace to the Ollama here, once its model is ready. */
type ConnectOllama = () => Promise<OnboardingConnectAnswer>;

export interface LocalModelSetup {
  /** `look`: read the computer again, as the offer is opened; the list is read again once it is an hour old. */
  status(options?: { readonly look?: boolean }): Promise<LocalModelStatus>;
  /** Runs Ollama's own installer, or starts an Ollama that is installed. */
  install(): Promise<LocalModelStatus>;
  /** Downloads `model`, which must be the one offered, and connects it. */
  download(model: string, connect: ConnectOllama): Promise<LocalModelStatus>;
  /** Stops the job; what was downloaded is kept, and a later download goes on from it. */
  stop(): Promise<LocalModelStatus>;
  /** The owner is closing: nothing goes on, and nothing more is asked of the network. */
  close(): void;
}

type Job = NonNullable<LocalModelStatus["job"]>;

export function createLocalModelSetup(options: LocalModelSetupOptions): LocalModelSetup {
  const now = options.now ?? Date.now;
  const program = options.program ?? ollamaProgram();
  const pause = options.pause ?? (async (ms, signal) => await delay(ms, undefined, { signal }));
  let computer: Promise<Computer> | undefined;
  let list: { readonly at: number; readonly table: LocalModelTable } | undefined;
  let job: Job | undefined;
  let running: AbortController | undefined;

  const table = async (): Promise<LocalModelTable> => {
    if (list !== undefined && now() - list.at < LIST_KEPT_MS) return list.table;
    try {
      const response = await options.fetch(LOCAL_MODEL_LIST_URL, { signal: AbortSignal.timeout(LIST_MS) });
      const parsed = response.ok ? LocalModelTableSchema.safeParse(await readJsonBody(response)) : undefined;
      if (parsed?.success === true) {
        list = { at: now(), table: parsed.data };
        return parsed.data;
      }
    } catch {
      // No network, or none to GitHub.
    }
    // The last one read, or the one this release came with; the next look asks again.
    return list?.table ?? LOCAL_MODEL_TABLE;
  };

  /** The model the job is of: the one offered until it is here, though its own download has taken the disk's free room. */
  let begun: LocalModelRow | undefined;
  const offer = async (): Promise<{
    readonly computer: Computer;
    readonly answers: boolean;
    readonly here: ReadonlySet<string>;
    readonly choice: ReturnType<typeof pickLocalModel>;
  }> => {
    computer ??= (options.computer ?? readComputer)();
    const [read, rows, answers] = await Promise.all([computer, table(), ollamaAnswers(options.fetch)]);
    const has = answers
      ? await Promise.all(rows.models.map(async ({ model }) => ((await ollamaHas(options.fetch, model)) ? [model] : [])))
      : [];
    const here = new Set(has.flat());
    return { computer: read, answers, here, choice: begun === undefined ? pickLocalModel(read, rows, here) : { row: begun } };
  };

  const status: LocalModelSetup["status"] = async ({ look = false } = {}) => {
    if (look) computer = undefined;
    const { computer: read, choice, answers, here } = await offer();
    const ollama = answers ? "running" : program.installedAt() === undefined ? "missing" : "stopped";
    return {
      computer: read,
      ollama,
      ...("row" in choice
        ? {
            offer: {
              model: choice.row.model,
              name: choice.row.name,
              licence: choice.row.licence,
              downloadBytes: choice.row.downloadBytes,
              context: choice.row.context,
              ...(choice.row.firstSeconds === undefined ? {} : { firstSeconds: choice.row.firstSeconds }),
              here: here.has(choice.row.model),
            },
          }
        : { none: { reason: choice.reason, ...(choice.needsGb === undefined ? {} : { needsGb: choice.needsGb }) } }),
      ...(program.command === undefined
        ? {}
        : { installer: { command: program.command, automatic: program.automatic, downloadBytes: program.downloadBytes } }),
      ...(job === undefined ? {} : { job }),
    };
  };

  /** One job at a time: a second ask, from another page, finds the first. */
  const begin = (phase: Job["phase"], work: (signal: AbortSignal) => Promise<Partial<Job>>): void => {
    if (running !== undefined) return;
    const controller = new AbortController();
    running = controller;
    job = { state: "running", phase };
    void work(controller.signal)
      .then((done) => {
        job = { state: "done", phase: job?.phase ?? phase, ...done };
      })
      .catch((error: unknown) => {
        const at = job?.phase ?? phase;
        const kept = {
          ...(job?.received === undefined ? {} : { received: job.received }),
          ...(job?.total === undefined ? {} : { total: job.total }),
        };
        job = controller.signal.aborted
          ? { state: "stopped", phase: at, ...kept }
          : { state: "failed", phase: at, ...kept, message: errorMessage(error).slice(0, 300) };
      })
      .finally(() => {
        running = undefined;
      });
  };

  const waitForOllama = async (signal: AbortSignal): Promise<boolean> => {
    const until = now() + (options.startMs ?? START_MS);
    while (now() < until) {
      if (await ollamaAnswers(options.fetch)) return true;
      await pause(1_000, signal);
      signal.throwIfAborted();
    }
    return false;
  };

  const start = async (signal: AbortSignal): Promise<void> => {
    job = { state: "running", phase: "start" };
    if (await ollamaAnswers(options.fetch)) return;
    if (!(await program.start()))
      throw new TaviError(
        "UNAVAILABLE",
        process.platform === "linux"
          ? "Ollama is installed and does not run: start it in a terminal (sudo systemctl start ollama), then try again"
          : "Ollama is installed and could not be started: open it, then try again",
      );
    if (!(await waitForOllama(signal)))
      throw new TaviError("UNAVAILABLE", "Ollama is installed and does not answer: open it, then try again");
  };

  /** How long the rest of a download takes, by its speed over the last seconds; nothing until there is a speed. */
  const pace = () => {
    let marks: { readonly at: number; readonly came: number }[] = [];
    return (came: number, rest: number): { readonly secondsLeft?: number } => {
      const at = now();
      marks = [...marks.filter((mark) => at - mark.at <= RATE_MS), { at, came }];
      const [first] = marks;
      const rate = first === undefined || at === first.at ? 0 : ((came - first.came) * 1_000) / (at - first.at);
      return rate > 0 ? { secondsLeft: Math.ceil(rest / rate) } : {};
    };
  };

  /** How far one try of the download is. */
  const progressOf = (row: LocalModelRow) => {
    const secondsLeft = pace();
    return ({ received, total, came }: PullProgress): void => {
      // The parts are named as they begin, so early on the list's own size says more than their sum.
      const whole = Math.max(total, received, total < row.downloadBytes / 2 ? row.downloadBytes : 0);
      job = {
        state: "running",
        phase: "download",
        received,
        total: whole,
        ...secondsLeft(came, whole - received),
      };
    };
  };

  /** The download, over as many tries as it takes while something comes: each goes on from what Ollama has. */
  const pull = async (row: LocalModelRow, signal: AbortSignal): Promise<void> => {
    let best = -1;
    let movedAt = now();
    for (let tries = 0; ; tries += 1) {
      const show = progressOf(row);
      try {
        await pullModel({
          fetch: options.fetch,
          model: row.model,
          signal,
          ...(options.stallMs === undefined ? {} : { stallMs: options.stallMs }),
          onProgress: (progress) => {
            if (progress.received > best) {
              best = progress.received;
              movedAt = now();
            }
            show(progress);
          },
        });
        return;
      } catch (error) {
        signal.throwIfAborted();
        if (TaviError.from(error).code === "UNSUPPORTED") throw error;
        if (now() - movedAt >= (options.patienceMs ?? PATIENCE_MS)) throw error;
        job = { state: "running", phase: "download", waiting: true, received: Math.max(best, 0), total: job?.total ?? row.downloadBytes };
        await pause(Math.min(30_000, 2_000 * 2 ** Math.min(tries, 4)), signal);
        signal.throwIfAborted();
      }
    }
  };

  return {
    status,
    install: async () => {
      if (!(await ollamaAnswers(options.fetch))) {
        const here = program.installedAt() !== undefined;
        if (!here && !program.automatic)
          throw new TaviError(
            "UNSUPPORTED",
            `Ollama's installer asks for this computer's password: run it in a terminal (${program.command ?? "ollama.com"})`,
          );
        begin(here ? "start" : "install", async (signal) => {
          if (!here) {
            const secondsLeft = pace();
            const { code, output } = await program.install(signal, (share) => {
              const total = program.downloadBytes;
              const received = Math.round(share * total);
              job = { state: "running", phase: "install", received, total, ...secondsLeft(received, total - received) };
            });
            signal.throwIfAborted();
            // Judged by what is there: on a Mac the app is in place even when the `ollama` command could not be linked.
            if (program.installedAt() === undefined)
              throw new TaviError(
                "UNAVAILABLE",
                `Ollama's installer did not finish (exit ${String(code)}): ${output.trim().split("\n").at(-1)?.slice(0, 200) ?? ""}`,
              );
          }
          await start(signal);
          return {};
        });
      }
      return await status();
    },
    download: async (model, connect) => {
      const { choice } = await offer();
      if (!("row" in choice) || choice.row.model !== model)
        throw new TaviError("INVALID_INPUT", `${model.slice(0, 100)} is not the model offered for this computer`);
      const { row } = choice;
      begin("download", async (signal) => {
        begun = row;
        await start(signal);
        job = { state: "running", phase: "download", received: 0, total: row.downloadBytes };
        await pull(row, signal);
        job = { state: "running", phase: "size" };
        const sized = await sizedCopy(options.fetch, row.model, row.context, { signal });
        signal.throwIfAborted();
        const connection = await connect();
        begun = undefined;
        return { connection: { ...connection, suggested: { main: sized } } };
      });
      return await status();
    },
    close: () => running?.abort(),
    stop: async () => {
      running?.abort();
      // Its last state is written as it ends: a stop that answered before would show it running.
      for (let tries = 0; running !== undefined && tries < 50; tries += 1) await delay(20);
      return await status();
    },
  };
}
