import { PersonNameSchema, TaviError, type HubPayload, type HubStatus, type IpcPayload } from "@tavi/contracts";
import type { CoreT } from "@tavi/contracts/locales/core";
import { definedOnly } from "@tavi/contracts/util";
import { prefixedId } from "@tavi/node-kit";
import type { DatabaseClient, IpcClient } from "@tavi/runtime";

import { EXIT, refusalExit, reportCommandFailure } from "../../cli/exit.js";
import type { CliIo } from "../../cli/io.js";
import { emit } from "../../cli/output.js";
import { runAskingFamily, runFamily } from "../../cli/owner.js";
import type { ResolvedDataDirectory } from "../../cli/store.js";
import { terminalText } from "../../shared/terminal-text.js";
import { ownerWords, pageIn, storeWords } from "../../shared/terminal-words.js";
import { askingAt, passwordFromStdin, passwordNeedsTerminal, typedPassword, type TypedAt } from "../people/ask-password.js";
import { readStdin, withAccounts } from "../people/client.js";
import type { HubCommandOptions } from "./parse.js";

/** `tavi hub`: at the owner, or on its database when none is running. */
export async function hubCliCommand(options: ResolvedDataDirectory<HubCommandOptions>, io: CliIo, typed: TypedAt = {}): Promise<number> {
  const print = (status: HubStatus, t: CoreT, atOwner: boolean): number => {
    if (options.action === "url") return printUrl(status, options.format, io, t);
    emit(io, options.format, status, () =>
      pageIn(t, statusText(status, t, { justTurned: options.action !== "status", atOwner }), io.columns),
    );
    return EXIT.ok;
  };
  const common = {
    label: `tavi hub ${options.action}`,
    render: async (result: unknown, client: IpcClient) => print(result as HubStatus, await ownerWords(client), true),
    failed: (error: unknown) => reportCommandFailure(error, io, "hub command failed"),
  };
  const offline = async (store: DatabaseClient, payload: IpcPayload<"hub">): Promise<number> =>
    await withAccounts(store, async ({ hub }) => {
      const answer = await hub.command(payload, AT_THE_DATABASE);
      return answer.ok ? print(answer.result, await storeWords(store), false) : refusalExit(io, answer.error);
    });
  if (options.action !== "on") {
    const payload: IpcPayload<"hub"> = { action: options.action === "off" ? "off" : "status" };
    return await runFamily(options.dataDirectory, "hub", io, {
      ...common,
      mutates: options.action === "off",
      build: () => payload,
      offline: async (store) => await offline(store, payload),
    });
  }
  const known = (answer: { readonly ok: boolean; readonly result?: unknown; readonly error?: { readonly message: string } }): HubStatus => {
    if (!answer.ok)
      throw new TaviError("UNAVAILABLE", terminalText(answer.error?.message ?? "the owner did not say whether the hub is on"));
    return answer.result as HubStatus;
  };
  return await runAskingFamily(options.dataDirectory, "hub", io, {
    ...common,
    mutates: true,
    ownerFacts: async (client) => ({
      status: known(await client.request("hub", { action: "status" }, prefixedId("hub"))),
      t: await ownerWords(client),
    }),
    offlineFacts: async (store) => ({
      status: known(await withAccounts(store, async ({ hub }) => await hub.command({ action: "status" }, AT_THE_DATABASE))),
      t: await storeWords(store),
    }),
    ask: async ({ status, t }) => await turnOnPayload(options, status, io, typed, t),
    offline,
  });
}

/** A command on the database itself: nobody signed in is behind it, and no page. */
const AT_THE_DATABASE = { caller: undefined, fromBridge: false } as const;

/** What turns the hub on: with the name and the password asked for when the main admin has none yet. */
async function turnOnPayload(
  options: HubCommandOptions,
  { admin }: HubStatus,
  io: CliIo,
  typed: TypedAt,
  t: CoreT,
): Promise<Extract<HubPayload, { action: "on" }> | number> {
  const given = definedOnly({ name: options.name, listen: options.listen, port: options.port });
  if (options.passwordStdin) return { action: "on", ...given, password: passwordFromStdin((typed.readStdin ?? readStdin)()) };
  if (admin.hasPassword) return { action: "on", ...given };
  if (!io.isTty) throw passwordNeedsTerminal("tavi hub on");
  const asked = await askingAt(io, typed, async (prompter) => {
    prompter.say(t("cli.hub.asks"));
    const name =
      options.name ??
      (await prompter.text({
        label: t("cli.hub.yourName"),
        default: admin.name,
        check: (value) => (PersonNameSchema.safeParse(value).success ? undefined : t("cli.hub.badName")),
      }));
    return { name, password: await typedPassword(prompter, t, name) };
  });
  return typeof asked === "number" ? asked : { action: "on", ...given, ...asked };
}

/** Why none of the addresses answers, at an owner. */
const unanswered = ({ followed, port }: HubStatus, t: CoreT): string =>
  followed ? t("cli.hub.notOpened", { port: String(port) }) : t("cli.hub.notServed");

function printUrl(status: HubStatus, format: "text" | "json", io: CliIo, t: CoreT): number {
  const { urls, open } = status;
  const url = open[0] ?? urls[0];
  if (url === undefined) {
    io.stderr(`${t("cli.hub.noUrl")}\n`);
    return EXIT.unavailable;
  }
  emit(io, format, { url, open: open.length > 0 }, () => url);
  if (open.length === 0) io.stderr(`${unanswered(status, t)}\n`);
  return EXIT.ok;
}

function statusText(status: HubStatus, t: CoreT, { justTurned, atOwner }: { justTurned: boolean; atOwner: boolean }): string {
  if (status.mode === "solo") {
    if (!justTurned) return t("cli.hub.off");
    // No owner told a `tavi ui` that is still running: it closes them once it has missed the owner for a while.
    return atOwner ? t("cli.hub.turnedOff") : `${t("cli.hub.turnedOff")}\n${t("cli.hub.closesSoon")}`;
  }
  if (status.urls.length === 0) return `${t("cli.hub.on", { name: status.admin.name })}\n${t("cli.hub.noAddress")}`;
  const lines = [
    t("cli.hub.on", { name: status.admin.name }),
    ...status.urls.map((url) => (status.open.includes(url) || status.open.length === 0 ? `  ${url}` : `  ${t("cli.hub.closed", { url })}`)),
  ];
  if (status.open.length === 0) lines.push(atOwner ? unanswered(status, t) : t("cli.hub.notRunning"));
  if (justTurned) lines.push(t("cli.hub.plainHttp"));
  return lines.join("\n");
}
