import type { Server } from "node:http";
import type { IpcClient } from "@tavi/runtime";

import {
  englishOf,
  homeNameOf,
  textRef,
  type ThingsConnecting,
  type ThingsList,
  type ThingsPayload,
  type ThingsSystems,
} from "@tavi/contracts";
import { openUrl, prefixedId, sleep } from "@tavi/node-kit";

import { EXIT } from "../../cli/exit.js";
import type { CliIo } from "../../cli/io.js";
import { terminalText } from "../../shared/terminal-text.js";
import { oauthSharedHostNote, pastedCallback, type OAuthCallbackInput } from "../oauth/core.js";
import { relayOAuthCallbacks } from "../oauth/loopback.js";

/** `tavi home connect`: a person signs in at the home's Home Assistant, in a browser, and its lights and plugs come from there. */

export type AskOwner = (command: "things" | "channels", payload: unknown) => Promise<unknown>;
export interface ConnectOptions {
  /** Where it is. Absent: the one that says on the network where it is. */
  readonly url?: string | undefined;
  /** The browser is on another computer: the address that it lands on is typed in here. */
  readonly paste?: (() => Promise<string>) | undefined;
  readonly open?: (url: string) => Promise<boolean>;
  /** Waits for whoever sits here to go on: what answered on the network may be somebody else's. */
  readonly goesOn?: (() => Promise<unknown>) | undefined;
}

const LOOK_MS = 1_000;
/** Its things are there some moments after it let Tavi in. */
const THINGS_WITHIN_MS = 10_000;

const words = (key: Parameters<typeof textRef>[0]): string => englishOf(textRef(key));

/** The one Home Assistant of the network, or undefined with why somebody has to say which. */
async function found(things: (payload: ThingsPayload) => Promise<unknown>, io: CliIo): Promise<string | undefined> {
  const { found: all } = (await things({ action: "systems" })) as ThingsSystems;
  const [one, another] = all;
  if (one !== undefined && another === undefined) return one.url;
  io.stderr(
    one === undefined
      ? "No Home Assistant was found on this network. Say where it is: tavi home connect http://homeassistant.local:8123\n"
      : `There are several. Say which one:\n${all.map(({ url, name }) => `  tavi home connect ${terminalText(url)}${name === undefined ? "" : `  (${terminalText(name)})`}\n`).join("")}`,
  );
  return undefined;
}

export async function connectHomeAssistant(ask: AskOwner, io: CliIo, options: ConnectOptions): Promise<number> {
  const things = async (payload: ThingsPayload): Promise<unknown> => await ask("things", payload);
  const url = options.url ?? (await found(things, io));
  if (url === undefined) return EXIT.usage;
  if (options.url === undefined) {
    io.stdout(`Found Home Assistant at ${terminalText(url)}\n`);
    if (options.paste === undefined) await options.goesOn?.();
  }
  const relay = async (input: OAuthCallbackInput) =>
    (await ask("channels", { action: "oauth-callback", ...input })) as { readonly ok: boolean; readonly message: string };
  let server: Server | undefined;
  try {
    const loopback = await relayOAuthCallbacks(0, relay, "Tavi did not answer. Begin again.");
    server = loopback.server;
    const { page = "" } = (await things({ action: "connect", url, origin: loopback.origin })) as ThingsConnecting;
    const isOpen = options.paste === undefined && (await (options.open ?? openUrl)(page));
    io.stdout(
      isOpen
        ? "Your browser opened Home Assistant: sign in there, and come back here.\n"
        : `Open this address in a browser, and sign in to Home Assistant there:\n  ${page}\n`,
    );
    const note = isOpen && options.open === undefined ? oauthSharedHostNote("use --paste, and open it by hand.") : undefined;
    if (note !== undefined) io.stdout(note);
    if (options.paste !== undefined) {
      const state = new URL(page).searchParams.get("state") ?? "";
      const pasted = pastedCallback(await options.paste(), { redirect: `${loopback.origin}/oauth/callback`, state });
      if (!pasted.ok) {
        io.stderr(`tavi home connect: ${pasted.message}\n`);
        return EXIT.usage;
      }
      const took = await relay(pasted.input);
      if (!took.ok) {
        io.stderr(`tavi home connect: ${terminalText(took.message)}\n`);
        return EXIT.taskFailed;
      }
    }
    const look = async (): Promise<ThingsConnecting> => (await things({ action: "connecting" })) as ThingsConnecting;
    let now = await look();
    while (now.how === "waiting") {
      await sleep(LOOK_MS);
      now = await look();
    }
    if (now.how !== "done") {
      io.stderr(`tavi home connect: ${words(`things.connect.${now.why ?? "failed"}`)}\n`);
      return EXIT.taskFailed;
    }
  } finally {
    server?.close();
    server?.closeAllConnections();
  }
  io.stdout("Home Assistant lets Tavi in.\n");
  const until = Date.now() + THINGS_WITHIN_MS;
  let list: ThingsList;
  do {
    list = (await things({ action: "list" })) as ThingsList;
    if (list.homeAssistant?.how === "there") break;
    await sleep(LOOK_MS);
  } while (Date.now() < until);
  const waiting = list.things.filter(({ isNew }) => isNew === true);
  const placed = waiting.filter(({ area }) => area !== undefined);
  io.stdout(
    waiting.length === 0
      ? "Nothing of it waits for a room now: tavi home\n"
      : `${String(waiting.length)} things wait for a room, and Home Assistant has ${String(placed.length)} of them in one. See them with tavi home, then take those as they are there with tavi home bring, or place one with tavi home place\n`,
  );
  return EXIT.ok;
}

/** What waits and has a room where it came from, each into the room here that is called so, or a new one. */
export const broughtBy = ({ things }: ThingsList, from: string | undefined): Extract<ThingsPayload, { action: "change-all" }> => ({
  action: "change-all",
  things: things.flatMap(({ id, isNew, area }) => {
    if (isNew !== true || area === undefined || (from !== undefined && area.toLowerCase() !== from.toLowerCase())) return [];
    const room = homeNameOf(area);
    return room === undefined ? [] : [{ id, room }];
  }),
});

export const ownerAsker =
  (client: Pick<IpcClient, "request">, timeoutMs: number): AskOwner =>
  async (command, payload) => {
    const answer = await client.request(command, payload, prefixedId(command), { timeoutMs });
    if (!answer.ok) throw new Error(answer.error?.message ?? "the owner did not answer");
    return answer.result;
  };
