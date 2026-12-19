import type { DisplayPayload, DisplayResult, PairedScreen } from "@tavi/contracts";
import { prefixedId } from "@tavi/node-kit";

import { EXIT, refusalExit } from "../../cli/exit.js";
import type { CliIo } from "../../cli/io.js";
import { connectOwnerOrReport } from "../../cli/owner-connection.js";
import type { ResolvedDataDirectory } from "../../cli/store.js";
import type { DisplayCliOptions } from "./parse.js";

const shows = (screen: PairedScreen): string =>
  ["the face and state", ...(screen.captions ? ["captions"] : []), ...(screen.cards ? ["cards"] : [])].join(", ");
const screenLine = (screen: PairedScreen): string =>
  `${screen.name}: ${screen.attached ? "attached" : "not attached"}; shows ${shows(screen)}\n`;

/** `tavi display pair|list|remove|set`, through the running owner, which holds the codes and the screens. */
export async function displayCliCommand(options: ResolvedDataDirectory<DisplayCliOptions>, io: CliIo): Promise<number> {
  const client = await connectOwnerOrReport(options.dataDirectory, ["display"], io, EXIT);
  if (typeof client === "number") return client;
  if (client === undefined) {
    io.stderr("display: no owner is running: start it with tavi serve --profile device\n");
    return EXIT.unavailable;
  }
  try {
    const name = options.name ?? "";
    const payload: DisplayPayload =
      options.action === "pair"
        ? { action: "pair", name }
        : options.action === "remove"
          ? { action: "remove", name }
          : options.action === "set"
            ? {
                action: "set",
                name,
                ...(options.captions === undefined ? {} : { captions: options.captions }),
                ...(options.cards === undefined ? {} : { cards: options.cards }),
              }
            : { action: "list" };
    const answer = await client.request("display", payload, prefixedId("display"));
    if (!answer.ok) return refusalExit(io, answer.error);
    const result = answer.result as DisplayResult;
    if (options.format === "json") {
      io.stdout(`${JSON.stringify(result, null, 2)}\n`);
      return EXIT.ok;
    }
    switch (result.action) {
      case "pair":
        io.stdout(
          `Pairing code for ${result.name}: ${result.code}\n` +
            `Type it on the screen within ${String(Math.round(result.expiresInMs / 60_000))} minutes; it works once. On a tablet, open\n` +
            `/display/ on the address tavi device ui --listen printed.\n`,
        );
        break;
      case "list": {
        const waiting = (result.waiting ?? []).map(
          (code) =>
            `${code.name}: a pairing code is waiting to be typed on the screen (${String(Math.max(1, Math.ceil(code.expiresInMs / 60_000)))} min left)\n`,
        );
        io.stdout(
          result.screens.length === 0 && waiting.length === 0
            ? "No screen is paired. Pair one with tavi display pair <name>.\n"
            : `${result.screens.map(screenLine).join("")}${waiting.join("")}`,
        );
        break;
      }
      case "remove":
        io.stdout(result.removed ? `${name} is no longer paired.\n` : `No screen is paired as ${name}.\n`);
        break;
      case "set":
        io.stdout(screenLine(result.screen));
        break;
      default:
        break;
    }
    return EXIT.ok;
  } finally {
    client.close();
  }
}
