import { readFileSync } from "node:fs";

import {
  keyedError,
  linkPath,
  personNameKey,
  TaviError,
  type InviteForPerson,
  type PeopleLinkResult,
  type PeopleListResult,
  type PeoplePayload,
  type Person,
  type PersonRole,
} from "@tavi/contracts";
import type { CoreT } from "@tavi/contracts/locales/core";
import { prefixedId } from "@tavi/node-kit";

import { EXIT, refusalExit, reportRefusal } from "../../cli/exit.js";
import type { CliIo } from "../../cli/io.js";
import { emit } from "../../cli/output.js";
import { runAskingFamily } from "../../cli/owner.js";
import type { ResolvedDataDirectory } from "../../cli/store.js";
import type { IpcAnswer } from "../../shared/ipc-decisions.js";
import { terminalText } from "../../shared/terminal-text.js";
import { ownerWords, pageIn, storeWords } from "../../shared/terminal-words.js";
import { askingAt, passwordFromStdin, passwordNeedsTerminal, typedPassword, type TypedAt } from "./ask-password.js";
import { hostCaller } from "./caller.js";
import { withAccounts } from "./offline.js";
import type { PeopleCommandOptions } from "./parse.js";
import { linkText, listText } from "./words.js";

interface Facts {
  readonly t: CoreT;
  readonly known: PeopleListResult;
}

/** `tavi people`: at the owner, or on its database when none is running. */
export async function peopleCliCommand(
  options: ResolvedDataDirectory<PeopleCommandOptions>,
  io: CliIo,
  typed: TypedAt = {},
): Promise<number> {
  /** Their name as it is written here, once they were found by the one typed. */
  let name = options.name;
  const said = (result: unknown, t: CoreT): number => {
    const [value, text] = outcome({ ...options, name }, result, t, (words) => pageIn(t, words, io.columns));
    emit(io, options.format, value, () => text);
    return EXIT.ok;
  };
  const listed = (answer: { readonly ok: boolean; readonly result?: unknown; readonly error?: { readonly message: string } }) => {
    if (!answer.ok) throw new TaviError("UNAVAILABLE", terminalText(answer.error?.message ?? "the owner did not say who is here"));
    return answer.result as PeopleListResult;
  };
  return await runAskingFamily<"people", Facts>(options.dataDirectory, "people", io, {
    label: `tavi people ${options.action}`,
    mutates: options.action !== "list",
    ownerFacts: async (client) => ({
      t: await ownerWords(client),
      known: listed(await client.request("people", { action: "list" }, prefixedId("people"))),
    }),
    offlineFacts: async (store) => ({
      t: await storeWords(store),
      known: listed(await withAccounts(store, async ({ people }) => await people.people({ action: "list" }, hostCaller(false)))),
    }),
    ask: async (facts) => {
      name = nameHere(facts.known, name);
      return await payloadOf(options, facts, io, typed);
    },
    render: async (result, client) => said(result, await ownerWords(client)),
    offline: async (store, payload) => {
      const answer: IpcAnswer<unknown> = await withAccounts(store, async ({ people }) => await people.people(payload, hostCaller(false)));
      return answer.ok ? said(answer.result, await storeWords(store)) : refusalExit(io, answer.error);
    },
    failed: (error) =>
      reportRefusal(error, io, "people command failed", { usage: ["INVALID_INPUT"], unavailable: ["NOT_FOUND", "UNAVAILABLE"] }),
  });
}

/** What to ask the owner, once a name is somebody here and what has to be asked was. */
async function payloadOf(options: PeopleCommandOptions, { t, known }: Facts, io: CliIo, typed: TypedAt): Promise<PeoplePayload | number> {
  const { action, name } = options;
  switch (action) {
    case "list":
      return { action };
    case "invite":
      return { action, name, role: roleOf(options) };
    case "cancel-invite":
      return { action, inviteId: inviteFor(known, name).id };
    case "role":
      return { action, personId: personCalled(known, name).principalId, role: roleOf(options) };
    case "reset-link":
      return { action, personId: personCalled(known, name).principalId };
    case "remove": {
      const person = personCalled(known, name);
      // The owner refuses to remove anybody else, and says why: nothing to be sure of first.
      const removable = !person.primary && person.state === "active";
      if (options.yes !== true && removable) {
        if (!io.isTty) throw new TaviError("INVALID_INPUT", "tavi people remove asks first in a terminal; elsewhere say --yes");
        const sure = await askingAt(
          io,
          typed,
          async (prompter) => await prompter.confirm({ label: t("cli.people.removeAsk", { name: person.name }), default: false }),
        );
        if (typeof sure === "number") return sure;
        if (!sure) return EXIT.ok;
      }
      return { action, personId: person.principalId };
    }
    case "password": {
      if (options.passwordStdin === true)
        return { action: "set-password", name, next: passwordFromStdin((typed.readStdin ?? readStdin)()) };
      if (!io.isTty) throw passwordNeedsTerminal("tavi people password");
      const next = await askingAt(io, typed, async (prompter) => await typedPassword(prompter, t, name));
      return typeof next === "number" ? next : { action: "set-password", name, next };
    }
  }
}

/** The role `invite` and `role` were given: the parser never lets either go without one. */
function roleOf({ action, role }: PeopleCommandOptions): PersonRole {
  if (role === undefined) throw new TaviError("INVALID_INPUT", `tavi people ${action} needs a role`);
  return role;
}

/** A name as the home writes it; one it does not have, as it was typed. */
const nameHere = ({ people, invites }: PeopleListResult, typed: string): string =>
  [...people.map(({ person }) => person.name), ...invites.map((invite) => invite.name)].find(
    (name) => personNameKey(name) === personNameKey(typed),
  ) ?? typed;

function personCalled({ people }: PeopleListResult, name: string): Person {
  const found = people.find(({ person }) => personNameKey(person.name) === personNameKey(name));
  if (found === undefined) throw keyedError("NOT_FOUND", "error.people.personNotFound", { name });
  return found.person;
}

function inviteFor({ invites }: PeopleListResult, name: string): InviteForPerson {
  const found = invites.find((invite) => personNameKey(invite.name) === personNameKey(name));
  if (found === undefined) throw keyedError("NOT_FOUND", "error.people.noInviteFor", { name });
  return found;
}

/** What was done, as `--format json` says it and as a person reads it, its sentences fitted to the terminal by `page`. */
function outcome(
  { action, name, role }: PeopleCommandOptions,
  result: unknown,
  t: CoreT,
  page: (words: string) => string,
): readonly [value: unknown, text: string] {
  switch (action) {
    case "list":
      return [result, page(listText(result as PeopleListResult, t))];
    case "invite":
    case "reset-link": {
      const link = result as PeopleLinkResult;
      const [url] = link.urls;
      return [{ ...link, ...(url === undefined ? {} : { url: `${url}${linkPath(link)}` }) }, linkText(link, t, page)];
    }
    case "cancel-invite":
      return [{ name, cancelled: true }, page(t("cli.people.inviteCancelled", { name }))];
    case "role":
      return [{ name, role }, page(t(role === "admin" ? "cli.people.nowAdmin" : "cli.people.nowMember", { name }))];
    case "remove":
      return [{ name, removed: true }, page(t("cli.people.removed", { name }))];
    case "password":
      return [{ name, changed: true }, page(t("cli.people.changed", { name }))];
  }
}

export const readStdin = (): string => readFileSync(0, "utf8");
