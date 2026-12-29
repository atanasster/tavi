import { TaviError, type HubPayload, type HubStatus, type IpcPayload } from "@tavi/contracts";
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
import { askingAt, passwordFromStdin, passwordNeedsTerminal, type TypedAt } from "../people/ask-password.js";
import { readStdin } from "../people/client.js";
import { hostCaller } from "../people/caller.js";
import { withAccounts } from "../people/offline.js";
import type { HubCommandOptions } from "./parse.js";
import { devicesText, askAccount, statusText, unanswered } from "./words.js";

/** `tavi hub`: at the owner, or on its database when none is running. */
export async function hubCliCommand(options: ResolvedDataDirectory<HubCommandOptions>, io: CliIo, typed: TypedAt = {}): Promise<number> {
  const print = (status: HubStatus, t: CoreT, atOwner: boolean): number => {
    if (options.action === "url") return printUrl(status, options.format, io, t);
    const { action } = options;
    emit(io, options.format, status, () =>
      pageIn(t, statusText(status, t, { justTurned: action === "on" || action === "off", atOwner }), io.columns),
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
      const answer = await hub.command(payload, hostCaller(false));
      return answer.ok ? print(answer.result, await storeWords(store), false) : refusalExit(io, answer.error);
    });
  if (options.action !== "on") {
    const payload: IpcPayload<"hub"> =
      options.tailscale === undefined
        ? { action: options.action === "off" ? "off" : "status" }
        : { action: "tailscale", on: options.tailscale };
    return await runFamily(options.dataDirectory, "hub", io, {
      ...common,
      mutates: payload.action !== "status",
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
      status: known(await withAccounts(store, async ({ hub }) => await hub.command({ action: "status" }, hostCaller(false)))),
      t: await storeWords(store),
    }),
    ask: async ({ status, t }) => await turnOnPayload(options, status, io, typed, t),
    offline,
  });
}

/** What turns the hub on: with the name and the password asked for when the main admin has none yet. */
async function turnOnPayload(
  options: HubCommandOptions,
  status: HubStatus,
  io: CliIo,
  typed: TypedAt,
  t: CoreT,
): Promise<Extract<HubPayload, { action: "on" }> | number> {
  const { admin } = status;
  // Before anything is asked: whoever turns it on may still think again.
  const devices = devicesText(status, t);
  if (devices !== undefined) io.stderr(`${terminalText(devices)}\n`);
  const given = definedOnly({
    name: options.name,
    home: options.home,
    listen: options.listen,
    port: options.port,
    publicUrl: options.publicUrl,
    trustedProxies: options.trustedProxies,
  });
  if (options.passwordStdin) return { action: "on", ...given, password: passwordFromStdin((typed.readStdin ?? readStdin)()) };
  if (admin.hasPassword) return { action: "on", ...given };
  if (!io.isTty) throw passwordNeedsTerminal("tavi hub on");
  const asked = await askingAt(io, typed, async (prompter) => await askAccount(prompter, t, admin.name, options.name));
  return typeof asked === "number" ? asked : { action: "on", ...given, ...asked };
}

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
