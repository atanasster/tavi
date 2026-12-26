import { randomBytes, randomInt } from "node:crypto";
import type { Readable } from "node:stream";

import {
  DEFAULT_CABLE_BAUD,
  DEFAULT_DOOR_PORT,
  doorLink,
  hostAndPort,
  JOIN_TICKET_MS,
  type HardwareAsking,
  type HardwareNearby,
  type HardwarePayload,
  type HardwareTicket,
  type JoinTicket,
} from "@tavi/contracts";

import { EXIT } from "../../cli/exit.js";
import type { CliIo } from "../../cli/io.js";
import { makeRoot, rootDer } from "../door/certificates.js";
import { checkLinkOnCable, checkLinkOnNetwork, type CheckLinkOptions } from "../door/check-link.js";
import type { LinkCheck } from "../door/link-check.js";
import { homeAddresses, HOST_ADDRESSES } from "../hub/addresses.js";
import { createUnitJoiner } from "../join/owner.js";
import { createLinePrompter, OnboardCancelled } from "../onboard/prompter.js";
import { joinUnitCommand, realJoiningHost, type AskOwner, type JoiningHost } from "./join-unit.js";
import { checkLines } from "./line-check.js";
import type { DeviceCliOptions } from "./parse.js";

/** How long a person has to set a board up with what this prints: as long as a pairing code is good for. */
const SET_UP_MS = 10 * 60_000;

/** What a test shortens. */
export type LinkCheckTimes = Pick<CheckLinkOptions, "dialMs" | "setUpMs" | "refusedMs" | "pingMs" | "streamMs" | "soundMs" | "personMs">;

/**
 * `tavi device check-link`: a client on the link, held to what the link asks of it. It listens where the door would, under
 * a root of its own made for this check: the board is set up with that root and a code, or joined with a ticket, and is
 * nobody's once the check is over. With a serial port it reads the board there instead. Answers the exit code.
 */
export async function checkLinkCommand(
  options: DeviceCliOptions,
  io: CliIo,
  joining: JoiningHost = realJoiningHost(),
  times: LinkCheckTimes = {},
): Promise<number> {
  const say = (text: string): void => io.stderr(`${text}\n`);
  /** Made once there is something to ask: a unit's setup code is asked for by another. */
  let prompter: ReturnType<typeof createLinePrompter> | undefined;
  const checking: CheckLinkOptions = {
    ...times,
    log: say,
    person:
      options.unattended === true
        ? undefined
        : {
            say,
            confirm: async (label) => {
              if (prompter === undefined && hasEnded(joining.input)) return undefined;
              prompter ??= createLinePrompter({ input: joining.input, write: io.stderr });
              try {
                // An Enter from the minutes before is no answer to this.
                return await prompter.confirm({ label, default: false });
              } catch (error) {
                if (error instanceof OnboardCancelled) return undefined;
                throw error;
              }
            },
          },
  };
  try {
    const checks =
      options.port !== undefined && options.joins !== true
        ? await onCable(options.port, options.baud ?? DEFAULT_CABLE_BAUD, joining, checking)
        : await onNetwork(options, io, joining, checking);
    if (typeof checks === "number") return checks;
    const ok = checks.every(({ result }) => result !== "fail");
    io.stdout(options.format === "json" ? `${JSON.stringify({ ok, checks }, null, 2)}\n` : `${checkLines(checks).join("\n")}\n`);
    return ok ? EXIT.ok : EXIT.unavailable;
  } finally {
    prompter?.close();
  }
}

/** Whether nothing more is typed: a prompter made now would never hear of that. */
const hasEnded = (input: NodeJS.ReadableStream): boolean => {
  const { readableEnded, destroyed } = input as Partial<Readable>;
  return readableEnded === true || destroyed === true;
};

const onCable = async (port: string, baud: number, { line }: JoiningHost, checking: CheckLinkOptions): Promise<readonly LinkCheck[]> =>
  await checkLinkOnCable(await line(port, baud), { port, baud }, checking);

const RESET_IT = "reset the unit by its button before it joins a home";

async function onNetwork(
  options: DeviceCliOptions,
  io: CliIo,
  joining: JoiningHost,
  checking: CheckLinkOptions,
): Promise<readonly LinkCheck[] | number> {
  const addresses = options.listen === undefined ? homeAddresses(HOST_ADDRESSES) : [options.listen];
  if (addresses.length === 0) {
    io.stderr("this computer is on no home network now: say where to listen with --listen <address>\n");
    return EXIT.unavailable;
  }
  const port = options.linkPort ?? DEFAULT_DOOR_PORT;
  const root = makeRoot(new Date());
  const code = String(randomInt(1_000_000)).padStart(6, "0");
  const token = randomBytes(32).toString("hex");
  const setUpMs = checking.setUpMs ?? SET_UP_MS;
  /** Why the unit was not joined, by the code the join ended with. */
  let notJoined: number | undefined;
  /** The unit has the ticket, and holds what it gives until it is told to erase that. */
  let isHolding = false;
  const checks = await checkLinkOnNetwork({
    ...checking,
    setUpMs: options.joins === true ? undefined : setUpMs,
    addresses,
    port,
    root,
    takes: (proof) => proof === (options.joins === true ? token : code),
    onReady: async (opened) => {
      if (options.joins !== true) {
        io.stderr(
          `set the board up to dial ${opened.map((one) => doorLink(one, port)).join(" or ")} with the code ${code}, trusting this certificate and no other. This waits ${String(Math.round(setUpMs / 60_000))} minutes for it. Both are for this check alone: set it up again for your home after it\n${root.certificate}`,
        );
        return true;
      }
      const ticket: JoinTicket = {
        type: "ticket",
        server: randomBytes(8).toString("hex"),
        root: rootDer(root).toString("base64"),
        client: "checked",
        token,
        hint: hostAndPort(opened[0] ?? "", port),
      };
      const joined = await joinUnitCommand(
        { ...options, format: "text" },
        { ...io, stdout: io.stderr },
        standsInFor(ticket, addresses, checking.log),
        () => [],
        {
          ...joining,
          handedOver: () => {
            isHolding = true;
            io.stderr(`it has what it needs for this check, and comes by itself… If you stop this before its end, ${RESET_IT}\n`);
          },
        },
      );
      if (isHolding) return true;
      if (joined === EXIT.ok) io.stderr("it is part of a home, so it was not checked: reset it first, or check it without --join\n");
      notJoined = joined === EXIT.ok ? EXIT.resumeNotApplicable : joined;
      return false;
    },
  });
  // Told that it is let go, it erases what it was given: that comes with the refusal of its token.
  if (isHolding && !checks.some(({ name }) => name === "token refused")) io.stderr(`the check ended early: ${RESET_IT}\n`);
  return notJoined ?? checks;
}

/** What the owner answers whoever joins a unit, for a unit that joins this check and no home. */
function standsInFor(ticket: JoinTicket, addresses: readonly string[], log: (line: string) => void): AskOwner {
  const answer = async (payload: HardwarePayload): Promise<HardwareTicket | HardwareNearby | HardwareAsking> => {
    if (payload.action === "ticket") return { ticket, expiresAt: new Date(Date.now() + JOIN_TICKET_MS).toISOString(), running: true };
    if (payload.action === "asking") return { units: [] };
    const joiner = createUnitJoiner({ addresses: () => addresses, own: () => addresses, now: Date.now, warn: (what) => log(what) });
    return { units: (await joiner.nearby()).map((unit) => ({ ...unit, sameAs: [] })) };
  };
  return async <T>(payload: HardwarePayload) => ({ result: (await answer(payload)) as T });
}
