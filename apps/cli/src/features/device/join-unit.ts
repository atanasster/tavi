import {
  DEFAULT_CABLE_BAUD,
  readSetupCode,
  type AskingUnit,
  type HardwareAsking,
  type HardwareNearby,
  type HardwarePayload,
  type HardwareTicket,
  type HardwareUnit,
  type HardwareUnits,
  type JoinRefusal,
  type JoinUnit,
  type NearbyUnit,
  UNIT_SHOWN,
  unitLabel,
} from "@tavi/contracts";
import { clientNamed, openUnitJoin, type ProvedUnit, type UnitCarrier, type UnitJoin } from "@tavi/joining";
import { NODE_JOIN } from "@tavi/joining/node";
import { sleep } from "@tavi/node-kit";

import { EXIT } from "../../cli/exit.js";
import type { CliIo } from "../../cli/io.js";
import { openConsoleCarrier } from "../join/console-carrier.js";
import { openHttpCarrier } from "../join/http-carrier.js";
import { readUnitPlace } from "../join/owner.js";
import { createLinePrompter, OnboardCancelled, type Prompter } from "../onboard/prompter.js";
import { madeAs, manifestWords } from "./manifest-text.js";
import type { DeviceCliOptions } from "./parse.js";
import { openSerialLine, type SerialLine } from "./serial-line.js";

/** What `tavi device join` reaches beyond its options; a test passes its own. */
export interface JoiningHost {
  readonly input: NodeJS.ReadableStream;
  readonly line: (port: string, baud: number) => Promise<SerialLine>;
  /** How long a unit that has its ticket may take to come to the door, and how often it is looked for. */
  readonly comesMs: number;
  readonly lookMs: number;
  /** It has its ticket, and whoever gives this waits for it there: it is not looked for. */
  readonly handedOver?: () => void;
}
export const realJoiningHost = (): JoiningHost => ({
  input: process.stdin,
  line: async (port, baud) => await openSerialLine(port, { baud }),
  // It joins a network, sets its clock and looks the server up first.
  comesMs: 60_000,
  lookMs: 1_000,
});

/** One of the owner's answers to `hardware`; undefined once a refusal was said, with the code to end with. */
export type AskOwner = <T>(payload: HardwarePayload) => Promise<{ readonly result: T } | { readonly exit: number }>;

/** A ticket this old is asked for again: the unit still has to reach the door with it. */
const TICKET_FRESH_MS = 5 * 60_000;

/** Why a unit whose code was right kept no ticket, for whoever stands before it. */
const NOT_KEPT: Readonly<Record<JoinRefusal, string>> = {
  joined: "it is part of a home already: remove it there, or hold its button to reset it",
  proof: "it did not take the code as proved: begin again",
  ticket: "it could not read what it was given: update its firmware, or this Tavi",
  store: "it could not keep what it was given: its store is full or broken",
  later: "it takes nothing just now: try again in a while",
  server: "another Tavi was chosen on its screen: choose this one there, then Show a code, and type that",
};

const shortId = (unit: string): string => unit.slice(0, UNIT_SHOWN);

/** What a unit says it is, before anything is proved. */
function unitSays({ unit, device, kind, store }: JoinUnit, sameAs: readonly string[] = []): string {
  return [
    `${madeAs(device)}, unit ${shortId(unit)}`,
    `  ${kind === "bench" ? "built by hand: nobody signs for it" : "sealed by its maker"}`,
    ...(store === "open" ? ["  whoever holds it can read your Wi-Fi's password from it, and its own token"] : []),
    ...(sameAs.length === 0 ? [] : [`  it says it is what you approved for ${sameAs.join(", ")}`]),
  ].join("\n");
}

/**
 * `tavi device join`: brings a new unit into this home, over the network it is on, its own access point, or a cable to
 * this computer. It asks for the setup code, for a network when the unit has none, and hands over a ticket. The unit
 * then waits for `tavi device accept`. Answers the exit code.
 */
export async function joinUnitCommand(
  options: DeviceCliOptions,
  io: CliIo,
  owner: AskOwner,
  /** A unit that waits, with what a person looks at before they let it in. */
  shown: (unit: HardwareUnit) => readonly string[],
  { input, line, comesMs, lookMs, handedOver }: JoiningHost = realJoiningHost(),
): Promise<number> {
  const json = options.format === "json";
  const prompter = createLinePrompter({ input, write: json ? io.stderr : io.stdout });
  const stop = (why: string): number => {
    io.stderr(`${why}\n`);
    return EXIT.resumeNotApplicable;
  };
  let carrier: UnitCarrier | undefined;
  try {
    // First, so that nobody types a code for a home whose door is off.
    let ticket = await owner<HardwareTicket>({ action: "ticket" });
    if ("exit" in ticket) return ticket.exit;
    const ticketAt = Date.now();
    if (!ticket.result.running) return stop("no door listens for the unit: run `tavi door serve` first");

    let sameAs: readonly string[] = [];
    let asking: readonly AskingUnit[] | undefined;
    if (options.port !== undefined) carrier = openConsoleCarrier(await line(options.port, options.baud ?? DEFAULT_CABLE_BAUD));
    else if (options.unitAddress !== undefined) {
      const place = readUnitPlace(options.unitAddress);
      if (place === undefined) {
        io.stderr("give the unit's address, such as 192.168.1.40\n");
        return EXIT.usage;
      }
      carrier = openHttpCarrier(place.address, place.port);
    } else {
      prompter.say("looking for units on your network…");
      const picked = await owner<HardwareAsking>({ action: "asking" });
      if ("exit" in picked) return picked.exit;
      const askers = picked.result.units;
      asking = askers;
      const near = await owner<HardwareNearby>({ action: "nearby" });
      // One that asks is there, though nothing could be looked for.
      if ("exit" in near && askers.length === 0) return near.exit;
      const others = "exit" in near ? [] : near.result.units.filter(({ at }) => !askers.some((one) => one.at === at));
      const found = await chosen(askers, others, prompter);
      if (found === undefined)
        return stop(
          "no unit on your network says it can be joined. Give its address, or plug it into this computer and use --cable <port>",
        );
      ({ sameAs } = found);
      const place = readUnitPlace(found.at);
      if (place === undefined) return stop(`${manifestWords(found.at)} is no address`);
      carrier = openHttpCarrier(place.address, place.port);
    }

    const join = await openUnitJoin(carrier, NODE_JOIN);
    const { says } = join;
    prompter.say(unitSays(says, sameAs));
    if (asking === undefined) {
      const askers = await owner<HardwareAsking>({ action: "asking" });
      if ("exit" in askers) return askers.exit;
      asking = askers.result.units;
    }
    // Only a page has the others to pick its number from.
    if (asking.some((one) => one.says.unit === says.unit))
      prompter.say("if its screen shows a number of six digits, choose Show a code on the device");
    // One that lost its network is given another, and stays where it is.
    if (says.state === "joined" && says.network) return stop(NOT_KEPT.joined);
    // A sealed unit makes no code but its maker's.
    const proved = await prove(join, prompter, options.port !== undefined && says.kind === "bench");
    if (typeof proved === "string") return stop(proved);
    const { state, network: hasNetwork } = proved.says;
    // Its own network may have come back while the code was typed.
    if (state === "joined" && hasNetwork) return stop(NOT_KEPT.joined);
    const on = hasNetwork || (await network(proved, options.networkName, prompter));
    if (state === "joined") {
      if (!on) return stop("it is part of a home already: if it does not come back there in a few minutes, run this again");
      prompter.say("it is part of a home already, and goes back to it over the network you gave it");
      if (json) io.stdout(`${JSON.stringify({ unit: null, back: says.unit }, null, 2)}\n`);
      return EXIT.ok;
    }

    if (Date.now() - ticketAt > TICKET_FRESH_MS) {
      ticket = await owner<HardwareTicket>({ action: "ticket" });
      if ("exit" in ticket) return ticket.exit;
    }
    const why = await proved.give(clientNamed(ticket.result.ticket, proved.says));
    if (why !== undefined) return stop(`the unit was not joined: ${NOT_KEPT[why]}`);
    if (handedOver !== undefined) {
      handedOver();
      return EXIT.ok;
    }
    prompter.say("it has what it needs, and comes to this home's door by itself…");

    let come: HardwareUnit | undefined;
    for (const until = Date.now() + comesMs; Date.now() < until; await sleep(lookMs)) {
      const units = await owner<HardwareUnits>({ action: "units" });
      if ("exit" in units) return units.exit;
      come = units.result.units.find(({ id }) => id === says.unit);
      // What it says it is may take a moment more.
      if (come !== undefined && (come.manifest === null || come.manifest.held)) break;
    }
    if (come !== undefined) {
      io.stdout(json ? `${JSON.stringify({ unit: come }, null, 2)}\n` : `${shown(come).join("\n")}\n`);
      return EXIT.ok;
    }
    return stop(`unit ${shortId(says.unit)} has not come yet. Once it does, tavi device waiting shows it`);
  } catch (error) {
    if (!(error instanceof OnboardCancelled)) throw error;
    io.stderr("nothing was joined\n");
    return EXIT.detached;
  } finally {
    carrier?.close();
    prompter.close();
  }
}

/** The one to join: first those whose person picked this Tavi on their screen. */
async function chosen(asking: readonly AskingUnit[], others: readonly NearbyUnit[], prompter: Prompter): Promise<NearbyUnit | undefined> {
  const units = [...asking, ...others];
  if (units.length < 2) return units[0];
  const at = await prompter.choose({
    label: "Which one",
    options: units.map(({ at: value, says }, index) => ({
      value,
      label: `${madeAs(says.device)}, unit ${shortId(says.unit)}`,
      hint: index < asking.length ? `${value}, asks to be added` : says.state === "joined" ? `${value}, part of a home already` : value,
    })),
  });
  return units.find((unit) => unit.at === at);
}

/** Typed in the place of a code, over a cable: whoever holds that could write the unit anew, so it needs no proof. */
const NEW_CODE = "new";

/** Asks for the code until it is the unit's; or says why it is over. */
async function prove(join: UnitJoin, prompter: Prompter, makesCode: boolean): Promise<ProvedUnit | string> {
  const { says } = join;
  for (;;) {
    let by: Parameters<UnitJoin["prove"]>[0];
    if (says.proof === "button") {
      prompter.say("it has no setup code, so anybody near it could join it while you do: press its button, then go on within two minutes");
      if (!(await prompter.confirm({ label: "Did you press its button?", default: true }))) return "nothing was joined";
      by = { button: true };
    } else {
      const typed = await prompter.text({
        label: `Its setup code, eight digits on its label or its screen${makesCode ? ", or new for another in its place" : ""}`,
        check: (value) => {
          if (makesCode && value.trim() === NEW_CODE) return undefined;
          const given = readSetupCode(value);
          if (given === undefined) return "a setup code is eight digits";
          return given.unit === undefined || given.unit === says.unit ? undefined : "that is the label of another unit";
        },
      });
      if (makesCode && typed.trim() === NEW_CODE) {
        const code = await join.newCode();
        if (code === undefined) {
          prompter.say("it makes no other code: type the one it has");
          continue;
        }
        prompter.say(`its new label, which it says this once. Write it down: ${unitLabel(says.unit, code)}`);
        by = { code };
      } else by = { code: readSetupCode(typed)?.code ?? "" };
    }
    prompter.say("proving it, which takes a small board some seconds…");
    const proof = await join.prove(by);
    if (proof.state === "proved") return proof.unit;
    if (proof.state === "later") {
      if (says.proof === "button") prompter.say("its button was not pressed, or too long ago");
      else return "the unit takes no code just now: it was given too many wrong ones. Wait ten minutes; after twenty, hold its button";
    } else if (proof.left === 0) return "that was the fifth wrong code: the join is over. The unit takes the next in ten minutes";
    else prompter.say(`that is not its code: ${String(proof.left)} more ${proof.left === 1 ? "try" : "tries"}`);
  }
}

const ANOTHER = "";

/** Gives the unit a network until it says it is on one; false when it says no more, and may be on its way. */
async function network(unit: ProvedUnit, wanted: string | undefined, prompter: Prompter): Promise<boolean> {
  let name = wanted;
  let known: Awaited<ReturnType<ProvedUnit["networks"]>> = [];
  for (;;) {
    if (name === undefined) {
      prompter.say("it has no network yet. These it hears:");
      known = await unit.networks();
      name = await prompter.choose({
        label: "Which one",
        options: [
          ...known.map((one) => ({
            value: one.name,
            label: manifestWords(one.name),
            hint: `${String(one.strength)} dBm${one.open ? ", no password" : ""}`,
          })),
          { value: ANOTHER, label: "another, by its name" },
        ],
      });
      if (name === ANOTHER) name = await prompter.text({ label: "The network's name", exact: true });
    }
    const open = known.some((one) => one.name === name && one.open);
    const password = open
      ? ""
      : await prompter.text({ label: `The password of ${manifestWords(name)}, for the unit alone`, secret: true, exact: true });
    prompter.say("it joins the network…");
    const outcome = await unit.giveNetwork({ name, password });
    if (outcome.state === "connected") return true;
    if (outcome.state === "unknown") {
      prompter.say("it did not say whether it got on");
      return false;
    }
    prompter.say(outcome.why === "password" ? "the network did not take that password" : "it does not hear that network");
    if (outcome.why === "not-found") name = undefined;
  }
}
