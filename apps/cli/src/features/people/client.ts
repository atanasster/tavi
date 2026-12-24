import { readFileSync } from "node:fs";

import { nowTimestamp } from "@tavi/contracts/util";
import { prefixedId } from "@tavi/node-kit";
import type { DatabaseClient } from "@tavi/runtime";

import { EXIT, refusalExit, reportCommandFailure } from "../../cli/exit.js";
import type { CliIo } from "../../cli/io.js";
import { emit } from "../../cli/output.js";
import { runAskingFamily } from "../../cli/owner.js";
import type { ResolvedDataDirectory } from "../../cli/store.js";
import { ownerWords, pageIn, storeWords } from "../../shared/terminal-words.js";
import type { CoreT } from "@tavi/contracts/locales/core";
import { openAccounts, type Accounts } from "./accounts.js";
import { askingAt, passwordFromStdin, passwordNeedsTerminal, typedPassword, type TypedAt } from "./ask-password.js";
import type { PeopleCommandOptions } from "./parse.js";

/** The accounts of a data directory no owner is serving, for one command. */
export async function withAccounts<T>(store: DatabaseClient, body: (accounts: Accounts) => Promise<T>): Promise<T> {
  const accounts = await openAccounts(store, {
    now: nowTimestamp,
    newId: prefixedId,
    onError: () => undefined,
  });
  try {
    return await body(accounts);
  } finally {
    accounts.close();
  }
}

/** `tavi people password <name>`: at the owner, or on its database when none is running. */
export async function peopleCliCommand(
  options: ResolvedDataDirectory<PeopleCommandOptions>,
  io: CliIo,
  typed: TypedAt = {},
): Promise<number> {
  const { name } = options;
  const done = (t: CoreT): number => {
    emit(io, options.format, { name, changed: true }, () => pageIn(t, t("cli.people.changed", { name }), io.columns));
    return EXIT.ok;
  };
  return await runAskingFamily(options.dataDirectory, "people", io, {
    label: "tavi people password",
    mutates: true,
    ownerFacts: ownerWords,
    offlineFacts: storeWords,
    ask: async (t) => {
      if (options.passwordStdin)
        return { action: "set-password", name, next: passwordFromStdin((typed.readStdin ?? readStdin)()) } as const;
      if (!io.isTty) throw passwordNeedsTerminal("tavi people password");
      const next = await askingAt(io, typed, async (prompter) => await typedPassword(prompter, t, name));
      return typeof next === "number" ? next : ({ action: "set-password", name, next } as const);
    },
    render: async (_result, client) => done(await ownerWords(client)),
    offline: async (store, payload) => {
      const answer = await withAccounts(
        store,
        async ({ people }) => await people.people(payload, { caller: undefined, fromBridge: false }),
      );
      return answer.ok ? done(await storeWords(store)) : refusalExit(io, answer.error);
    },
    failed: (error) => reportCommandFailure(error, io, "people command failed"),
  });
}

export const readStdin = (): string => readFileSync(0, "utf8");
