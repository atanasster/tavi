import { TaviError } from "@tavi/contracts";
import type { CoreT } from "@tavi/contracts/locales/core";

import type { CliIo } from "../../cli/io.js";
import { createLinePrompter, OnboardCancelled, type Prompter } from "../onboard/prompter.js";
import { PASSWORD_PROBLEM_WORDS, passwordProblem } from "./passwords.js";

/** Where a command's answers are typed: this process's standard input. */
export interface TypedAt {
  readonly input?: NodeJS.ReadableStream;
  readonly readStdin?: () => string;
}

/** The exit of a command stopped with Ctrl-C at a question. */
const CANCELLED_EXIT = 130;

/** `ask` with a terminal to ask at, or `CANCELLED_EXIT` once Ctrl-C is pressed there. */
export async function askingAt<T>(io: CliIo, { input }: TypedAt, ask: (prompter: Prompter) => Promise<T>): Promise<T | number> {
  const prompter = createLinePrompter({ input: input ?? process.stdin, write: io.stdout });
  try {
    return await ask(prompter);
  } catch (error) {
    if (!(error instanceof OnboardCancelled)) throw error;
    io.stderr("\n");
    return CANCELLED_EXIT;
  } finally {
    prompter.close();
  }
}

/** A new password for the person of this name, typed twice and never echoed. */
export async function typedPassword(prompter: Prompter, t: CoreT, name: string): Promise<string> {
  for (;;) {
    const password = await prompter.text({
      label: t("cli.people.newPassword", { name }),
      secret: true,
      exact: true,
      check: (typed) => {
        const problem = passwordProblem(typed, [name]);
        if (problem === undefined) return undefined;
        const [key, said] = PASSWORD_PROBLEM_WORDS[problem];
        return t(key, said);
      },
    });
    if ((await prompter.text({ label: t("cli.people.again"), secret: true, exact: true })) === password) return password;
    prompter.say(t("cli.people.different"));
  }
}

/** The first line of standard input, as it is but for its end. */
export function passwordFromStdin(typed: string): string {
  const [line = ""] = typed.split(/\r?\n/u);
  if (line === "") throw new TaviError("INVALID_INPUT", "--password-stdin read no password: give it on one line");
  return line;
}

/** Said in place of asking, where nobody can answer. */
export const passwordNeedsTerminal = (command: string): TaviError =>
  new TaviError("INVALID_INPUT", `${command} asks for a password in a terminal; elsewhere give it with --password-stdin`);
