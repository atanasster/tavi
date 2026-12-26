import {
  DeviceRuleAskedSchema,
  type DeviceRuleAsked,
  type DeviceKind,
  type DeviceRuleEventKind,
  type DeviceRuleOffers,
  type ShownDeviceRule,
} from "@tavi/contracts";

import { UsageError } from "../../cli/argv.js";

/** A device's rule as it is said at a terminal, and as it is printed there. */

/** What each event is called: the word of `--when`, and the sentence it begins. */
const EVENTS = {
  "button.pressed": ["button:<button>", "is pressed"],
  "presence.entered": ["arrives", "somebody arrives"],
  "presence.left": ["leaves", "everybody left"],
  "motion.tap": ["tap", "it is tapped"],
  "motion.pickup": ["pickup", "it is picked up"],
  "motion.tilt": ["tilt", "it tips over"],
  "motion.fall": ["fall", "it falls"],
  "range.cliff": ["edge", "it stands at an edge"],
} as const satisfies Record<DeviceRuleEventKind, readonly [string, string]>;
export const RULE_EVENT_WORDS = Object.values(EVENTS).map(([word]) => word);

/** The flags of `device rule` that take a value. */
export const RULE_FLAGS = [
  "--when",
  "--ask",
  "--tell",
  "--say",
  "--show",
  "--words",
  "--call",
  "--input",
  "--stop",
  "--while",
  "--remove",
] as const;
const ACT_FLAGS = ["--ask", "--tell", "--say", "--show", "--call", "--stop"] as const;

const WHILE = /^([^\s/]+)(?:\/(\S+)\s+(above|below)\s+(-?\d+(?:\.\d+)?)|\s+(somebody|nobody))$/;

/** The rule that `device rule` was given, if any: with no flag it says which there are. */
export function ruleSaid(flags: ReadonlyMap<string, string>, usage: string): DeviceRuleAsked | undefined {
  const wrong = (message: string): UsageError => new UsageError(message, usage);
  const used = RULE_FLAGS.filter((flag) => flags.has(flag));
  if (flags.has("--remove")) {
    if (used.length > 1) throw wrong("--remove stands alone: it takes away the rule that is called so");
    return undefined;
  }
  if (used.length === 0) return undefined;
  const event = flags.get("--when");
  const button = event?.startsWith("button:") === true ? event.slice("button:".length) : undefined;
  const kind = (Object.entries(EVENTS) as [DeviceRuleEventKind, readonly [string, string]][]).find(([, [word]]) => word === event)?.[0];
  if (event === undefined || (button === undefined && kind === undefined))
    throw wrong(`device rule needs --when, one of ${RULE_EVENT_WORDS.join(", ")}`);
  const acts = ACT_FLAGS.filter((flag) => flags.has(flag));
  const [act] = acts;
  if (act === undefined || acts.length > 1) throw wrong(`device rule does one thing: ${ACT_FLAGS.join(", ")}`);
  const what = flags.get(act) ?? "";
  const words = flags.get("--words");
  const takesWords = act === "--tell" || act === "--say" || act === "--show";
  if (takesWords !== (words !== undefined)) throw wrong("--words goes with --tell, --say and --show, and each of them needs it");
  if (flags.has("--input") && act !== "--call") throw wrong("--input goes with --call");
  const does = (): unknown => {
    switch (act) {
      case "--ask":
        return { do: "ask", words: what };
      case "--stop":
        return { do: "stop", device: what };
      case "--tell":
        return { do: "tell", to: what, words };
      case "--say":
      case "--show":
        return { do: "call", device: what, tool: act.slice(2), input: { text: words } };
      case "--call": {
        const [device, tool, ...more] = what.split("/");
        if (tool === undefined || tool === "" || more.length > 0) throw wrong("--call takes <device>/<tool>, such as rover/wave");
        return { do: "call", device, tool, input: inputSaid(flags.get("--input"), wrong) };
      }
    }
  };
  const test = flags.get("--while");
  const [, device, reading, way, figure, there] = WHILE.exec(test ?? "") ?? [];
  if (test !== undefined && device === undefined)
    throw wrong('--while takes "<device>/<reading> above <n>", "<device>/<reading> below <n>", "<device> somebody" or "<device> nobody"');
  const parsed = DeviceRuleAskedSchema.safeParse({
    when: button === undefined ? { kind } : { kind: "button.pressed", button },
    does: does(),
    ...(device === undefined
      ? {}
      : {
          while: reading === undefined ? { device, somebody: there === "somebody" } : { device, reading, [way ?? "above"]: Number(figure) },
        }),
  });
  if (parsed.error?.issues.some(({ path }) => path.includes("input")) === true && act === "--call")
    throw wrong("--input takes an object of words, numbers, true or false, and lists of words");
  if (!parsed.success)
    throw wrong("a rule's words are one line of at most 500 characters, and its names are those that tavi device list prints");
  return parsed.data;
}

function inputSaid(text: string | undefined, wrong: (message: string) => UsageError): unknown {
  if (text === undefined) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    throw wrong("--input must be JSON, such as '{\"speed\": 2}'");
  }
}

const TARGETS = {
  mover: "a device that moves",
  speaker: "a device that speaks",
  screen: "a device with a screen",
  camera: "a device with a camera",
  sensor: "a device that measures",
} as const satisfies Record<DeviceKind, string>;

/** What a device's maker suggests, as it would be said here. */
export function suggestionText({ when, do: act, to }: DeviceRuleOffers["suggested"][number]): string {
  const event = when.kind === "button.pressed" ? `button:${when.button}` : EVENTS[when.kind][0];
  const words = act === "ask" ? " <words>" : act === "stop" ? "" : " --words <words>";
  return `its maker suggests: --when ${event} --${act}${act === "ask" ? "" : ` <${to === undefined ? "a device" : TARGETS[to]}>`}${words}`;
}

const ENDS = {
  done: "done",
  "not-now": "not done: its test said no, or what it looks at is not known",
  "too-often": "not done: it ran too often, or had not ended yet",
  "could-not": "it could not be done",
} as const satisfies Record<NonNullable<ShownDeviceRule["last"]>["end"], string>;

/** A rule in a sentence, with what it is taken away by and what became of it last. */
export function ruleText({ id, when, does, while: test, names, inForce, last }: ShownDeviceRule): string {
  const called = (one: string): string => names[one] ?? one;
  const doing = (): string => {
    switch (does.do) {
      case "ask":
        return `ask its own chat "${does.words}"`;
      case "stop":
        return `stop ${called(does.device)}`;
      case "tell":
        return `tell ${names[does.to.id] ?? "a chat that has no short name now"} "${does.words}"`;
      case "tell-private":
        return "tell a chat of the main admin's";
      case "call": {
        const { text, ...input } = does.input ?? {};
        return does.tool === "say" || does.tool === "show"
          ? `have ${called(does.device)} ${does.tool} "${String(text)}"`
          : `have ${called(does.device)} do ${does.tool}${does.input === undefined ? "" : ` ${JSON.stringify({ ...input, ...(text === undefined ? {} : { text }) })}`}`;
      }
    }
  };
  const only =
    test === undefined
      ? ""
      : "somebody" in test
        ? `, only while ${test.somebody ? "somebody" : "nobody"} is at ${called(test.device)}`
        : `, only while ${test.reading} at ${called(test.device)} is ${"above" in test ? `above ${String(test.above)}` : `below ${String(test.below)}`}`;
  return [
    `${id}: when ${when.kind === "button.pressed" ? `button ${when.button} ` : ""}${EVENTS[when.kind][1]}, ${doing()}${only}`,
    ...(inForce ? [] : ["  it cannot act as things are approved now"]),
    ...(last === undefined ? [] : [`  last at ${last.at}: ${ENDS[last.end]}`]),
  ].join("\n");
}
