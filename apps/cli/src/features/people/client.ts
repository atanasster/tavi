import { readFileSync } from "node:fs";

import { EXIT, refusalExit, reportCommandFailure } from "../../cli/exit.js";
import type { CliIo } from "../../cli/io.js";
import { emit } from "../../cli/output.js";
import { runAskingFamily } from "../../cli/owner.js";
import type { ResolvedDataDirectory } from "../../cli/store.js";
import { ownerWords, pageIn, storeWords } from "../../shared/terminal-words.js";
import type { CoreT } from "@tavi/contracts/locales/core";
import { askingAt, passwordFromStdin, passwordNeedsTerminal, typedPassword, type TypedAt } from "./ask-password.js";
import { withAccounts } from "./offline.js";
import type { PeopleCommandOptions } from "./parse.js";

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
