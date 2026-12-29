import type { ChatsAnswer } from "@tavi/contracts";
import type { CoreT } from "@tavi/contracts/locales/core";
import { nowTimestamp } from "@tavi/contracts/util";

import { EXIT, refusalExit, reportRefusal } from "../../cli/exit.js";
import type { CliIo } from "../../cli/io.js";
import { emit } from "../../cli/output.js";
import { runFamily } from "../../cli/owner.js";
import type { ResolvedDataDirectory } from "../../cli/store.js";
import { terminalText } from "../../shared/terminal-text.js";
import { ownerWords, storeWords } from "../../shared/terminal-words.js";
import { holderOfDevice } from "../device/holder.js";
import { homeOnDisk } from "../hub/mode.js";
import { chatsCommand } from "./owner.js";
import type { ChatsCommandOptions } from "./parse.js";

/** `tavi chats`: at the owner, or on its database when none is running. */
export async function chatsCliCommand(options: ResolvedDataDirectory<ChatsCommandOptions>, io: CliIo): Promise<number> {
  const { asks, dataDirectory } = options;
  const print = (answer: ChatsAnswer, t: CoreT): number => {
    emit(io, options.format, answer, () => chatsText(answer, t));
    return EXIT.ok;
  };
  return await runFamily(dataDirectory, "chats", io, {
    label: `tavi chats ${asks.action}`,
    mutates: asks.action !== "list",
    build: () => asks,
    render: async (result, client) => print(result as ChatsAnswer, await ownerWords(client, asks.workspaceId)),
    failed: (error) => reportRefusal(error, io, "chats command failed", { usage: ["INVALID_INPUT"], unavailable: ["NOT_FOUND"] }),
    offline: async (store) => {
      const { repositories } = store.asPort();
      const viewer = { principalOf: () => "operator", ownOnly: false };
      const home = await homeOnDisk(store, repositories.people);
      const answer = await chatsCommand(
        { viewer, repositories, holderOf: (device) => holderOfDevice(device, home), now: nowTimestamp },
        asks,
      );
      return answer.ok ? print(answer.result, await storeWords(store, asks.workspaceId)) : refusalExit(io, answer.error);
    },
  });
}

/** Each chat and each device that can be reached on a line, then who may write to whom. */
function chatsText({ chats, devices, permits }: ChatsAnswer, t: CoreT): string {
  return [
    ...chats.map(({ handle, title, of, taskId }) =>
      [
        handle,
        title === undefined ? undefined : terminalText(title),
        of === undefined ? undefined : t("cli.chats.of", { name: of }),
        taskId,
      ]
        .filter((part) => part !== undefined)
        .join(" · "),
    ),
    ...(chats.length === 0 ? [t("cli.chats.none")] : []),
    ...devices.map(({ handle, name, id }) => [handle, terminalText(name), t("cli.chats.device"), id].join(" · ")),
    ...permits.map(({ fromName, toName, can, inForce }) =>
      t(inForce ? "cli.chats.may" : "cli.chats.notNow", { from: terminalText(fromName), to: terminalText(toName), can: can.join(", ") }),
    ),
  ].join("\n");
}
