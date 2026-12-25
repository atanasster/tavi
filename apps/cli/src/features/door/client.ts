import type { DoorPayload, DoorRoot, DoorStatus } from "@tavi/contracts";
import type { CoreT } from "@tavi/contracts/locales/core";
import { definedOnly, errorMessage, nowTimestamp } from "@tavi/contracts/util";
import { prefixedId } from "@tavi/node-kit";

import { EXIT, refusalExit, reportCommandFailure, reportRefusal } from "../../cli/exit.js";
import type { CliIo } from "../../cli/io.js";
import { emit } from "../../cli/output.js";
import { runFamily } from "../../cli/owner.js";
import type { ResolvedDataDirectory } from "../../cli/store.js";
import { ownerWords, pageIn, storeWords } from "../../shared/terminal-words.js";
import { createDoorSecretStore } from "../credentials/store.js";
import { namedDeviceFolder } from "../device/named.js";
import { hostCaller } from "../people/caller.js";
import { openDoor } from "./owner.js";
import type { DoorCommandOptions } from "./parse.js";

/** `tavi door`: at the owner, or on its database when none is running; `serve` is the listener itself. */
export async function doorCliCommand(options: ResolvedDataDirectory<DoorCommandOptions>, io: CliIo): Promise<number> {
  const { action, dataDirectory } = options;
  if (action === "serve") {
    const { runDoor, runDoorWindowless } = await import("./serve.js");
    return options.windowless === true ? await runDoorWindowless(io) : await runDoor(dataDirectory, io);
  }
  if (action === "speech") {
    const { speechSetupCommand } = await import("./speech-setup.js");
    try {
      return await speechSetupCommand(options, io);
    } catch (error) {
      return reportRefusal(error, io, "setup speech", { usage: ["INVALID_INPUT"], unavailable: ["UNAVAILABLE", "NOT_AUTHORIZED"] });
    }
  }
  const print = (result: unknown, t: CoreT, atOwner: boolean): number => {
    if (action === "root") {
      const answer = result as DoorRoot;
      emit(io, options.format, answer, () => answer.root.trimEnd());
      return EXIT.ok;
    }
    const status = result as DoorStatus;
    emit(io, options.format, status, () => pageIn(t, statusText(status, t, atOwner), io.columns));
    return EXIT.ok;
  };
  const payload: DoorPayload = action === "on" ? { action, ...definedOnly({ listen: options.listen, port: options.port }) } : { action };
  return await runFamily(dataDirectory, "door", io, {
    label: `tavi door ${action}`,
    mutates: action !== "status" && action !== "root",
    build: () => payload,
    render: async (result, client) => print(result, await ownerWords(client), true),
    failed: (error) => reportCommandFailure(error, io, "door command failed"),
    offline: async (store) => {
      const door = await openDoor({
        settings: {
          get: async (key) => await store.getMeta(key),
          set: async (key, value) => await store.setMeta(key, value, nowTimestamp()),
        },
        secrets: createDoorSecretStore(dataDirectory),
        folderOf: (id) => namedDeviceFolder(dataDirectory, id),
        now: () => new Date(),
        newId: prefixedId,
        onError: (message, error) => io.stderr(`tavi door: ${message}: ${errorMessage(error)}\n`),
      });
      try {
        const answer = await door.command(payload, { caller: hostCaller(false) });
        return answer.ok ? print(answer.result, await storeWords(store), false) : refusalExit(io, answer.error);
      } finally {
        door.close();
      }
    },
  });
}

function statusText({ on, port, addresses, open, running }: DoorStatus, t: CoreT, atOwner: boolean): string {
  if (!on) return t("cli.door.off");
  if (addresses.length === 0) return `${t("cli.door.on")}\n${t("cli.door.noAddress")}`;
  const lines = addresses.map((address) => {
    const place = address.includes(":") ? `[${address}]:${String(port)}` : `${address}:${String(port)}`;
    return `  ${open.length === 0 || open.includes(address) ? place : t("cli.door.closed", { address: place })}`;
  });
  if (open.length === 0)
    lines.push(running ? t("cli.door.notOpened", { port: String(port) }) : t(atOwner ? "cli.door.notServed" : "cli.door.notRunning"));
  return [t("cli.door.on"), ...lines].join("\n");
}
