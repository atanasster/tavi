import {
  LINK_VERSION,
  linkDevice,
  plainOfClient,
  type LinkCapability,
  type LinkClientMessage,
  type LinkClientWire,
  type LinkDevice,
  type LinkServerMessage,
  type LinkServerWire,
  type ManifestClaim,
} from "@tavi/contracts";
import { sha256Hex } from "@tavi/node-kit";
import { describedBy, manifestText, type MadeDevice } from "@tavi/test-support";

/** A board on the link, as a test has one: what it is, and both ways between the names and the wire. */

type Part = NonNullable<MadeDevice["parts"]>[number];

/** A board that has these things, by the names the door has for them, and is `made` for the rest. */
export function boardWith(capabilities: readonly LinkCapability[], made: MadeDevice = {}): MadeDevice {
  const has = (cap: LinkCapability["cap"]): boolean => capabilities.some((one) => one.cap === cap);
  const word = capabilities.find((one) => one.cap === "wake")?.word;
  const gateway = capabilities.find((one) => one.cap === "gateway");
  const home = capabilities.find((one) => one.cap === "home");
  const holds = capabilities.find((one) => one.cap === "pages")?.holds;
  const mic = capabilities.find((one) => one.cap === "audio.in");
  const mute = capabilities.find((one) => one.cap === "input" && one.control === "mute");
  const parts: Part[] = capabilities.flatMap((one): Part[] => {
    switch (one.cap) {
      case "camera":
        return [{ id: one.id, types: ["Tavi.Camera"], is: { "Look.Width": one.width, "Look.Height": one.height, "Look.Fps": one.fps } }];
      case "audio.in":
        return [ear(one.id, one.echo)];
      case "audio.out":
        return [{ id: one.id, types: ["Tavi.Speech"], is: { "Speech.Duplex": "half" } }];
      case "sensor": {
        const { id, family, rateHz, bearingDeg, pitchDeg, fieldDeg } = one;
        const angles = { "Sensing.BearingDeg": bearingDeg, "Sensing.PitchDeg": pitchDeg, "Sensing.FieldDeg": fieldDeg };
        const said = Object.fromEntries(Object.entries(angles).flatMap(([name, value]) => (value === undefined ? [] : [[name, value]])));
        return [{ id, types: ["Tavi.Sensing"], is: { "Sensing.Family": family, "Sensing.RateHz": rateHz, ...said } }];
      }
      case "input":
        if (one.control === "button") return [{ id: one.id, types: ["GenericSwitch"] }];
        if (one.control === "talk") return [{ id: one.id, types: ["Tavi.Button"], is: { "Button.Talks": true } }];
        return mic === undefined ? [ear(one.id, "none")] : [];
      case "cue":
        return [{ id: "led", types: ["Tavi.Cue"], is: { "Cue.Confirms": one.confirm } }];
      case "display":
        return [
          {
            ...{ id: one.id, types: ["Tavi.Screen"] },
            is: {
              ...{ "Screen.Width": 128, "Screen.Height": 128, "Screen.Colour": "mono", "Screen.Draws": true, "Screen.Buttons": 0 },
              ...{ "Screen.Lines": 4, "Screen.Columns": 20, "Screen.Scripts": ["latin"], "Screen.Shows": ["caption"] },
            },
          },
        ];
      case "motion":
        return [{ id: one.id, types: ["Tavi.Mover"], is: { "Move.Kind": "base", "Move.Lines": true } }];
      default:
        return [];
    }
  });
  function ear(id: string, echo: "board" | "none"): Part {
    return {
      ...{ id, types: ["Tavi.Hearing"], ...(mute === undefined ? {} : { has: ["Hearing.Muted"] }) },
      is: {
        "Hearing.Trigger": word === undefined ? "push" : "wake",
        "Hearing.Echo": echo,
        ...(word === undefined ? {} : { "Hearing.Word": word }),
      },
    };
  }
  if (word !== undefined && mic === undefined && mute === undefined) parts.push(ear("mic", "none"));
  const fills = [
    ...(has("brief") ? ["brief"] : []),
    ...(has("live") ? ["live"] : []),
    ...(home === undefined ? [] : ["home"]),
    ...(home?.things === true ? ["things"] : []),
    ...(home?.any === true ? ["any"] : []),
    ...(has("text") ? ["replies"] : []),
  ];
  if (fills.length > 0 || holds !== undefined)
    parts.push({
      ...{ id: "pages", types: ["Tavi.Pages"], has: PAGES },
      is: { ...(fills.length === 0 ? {} : { "Pages.Fills": fills }), ...(holds === undefined ? {} : { "Pages.Holds": holds }) },
    });
  return {
    ...made,
    types: [
      ...(has("clock") ? ["Tavi.Clock"] : []),
      ...(has("card") || has("remind") ? ["Tavi.Cards"] : []),
      ...(has("battery") ? ["PowerSource"] : []),
      ...(made.types ?? []),
    ],
    has: [...(has("battery") ? ["PowerSource.BatPercentRemaining"] : []), ...(made.has ?? [])],
    is: { ...(gateway === undefined ? {} : { "Board.Carries": gateway.max }), ...made.is },
    parts: [...parts, ...(made.parts ?? [])],
  };
}
/** What a page says of itself, all of which a board may have. */
const PAGES = ["Pages.Typed", "Pages.Opened", "Pages.Seen", "Pages.Arranged", "Pages.Switched"];

export const claimOf = (text: string): ManifestClaim => ({ digest: sha256Hex(text), bytes: Buffer.byteLength(text) });
export const deviceOf = (text: string): LinkDevice => linkDevice(claimOf(text), describedBy(text));

/** A board's own side of the wire. */
export function boardSide(text: string = manifestText()) {
  // What is no manifest may be sent as one, too, and a board that did has no more to say.
  let known: LinkDevice | undefined;
  const device = (): LinkDevice => (known ??= deviceOf(text));
  return {
    slotOf: (cap: LinkCapability["cap"]): number => device().slots.find(({ capability }) => capability.cap === cap)?.slot ?? 0,
    /** Its first two messages. */
    opening: (hello: object): readonly object[] => [
      { type: "hello", link: LINK_VERSION, client: "ear", class: "W", board: "test", ...hello },
      { type: "has", ...claimOf(text) },
    ],
    /** Its manifest, in pieces that fit its line. */
    pieces: (most = 1_024): readonly object[] => {
      const all = [""];
      for (const one of text) {
        const piece = `${all.at(-1) ?? ""}${one}`;
        if (Buffer.byteLength(piece) > most) all.push(one);
        else all[all.length - 1] = piece;
      }
      return all.map((piece, n) => ({ type: "manifest", n, text: piece, last: n === all.length - 1 }));
    },
    /** What it is no part of goes as it is, for a door to refuse. */
    toWire: (message: object): object => {
      const plain = plainOfClient(message as LinkClientWire);
      const wire = plain ?? device().client.send(message as LinkClientMessage);
      return wire === "nowhere" ? message : wire;
    },
    fromWire: (wire: LinkServerWire): readonly LinkServerMessage[] => {
      const read = device().server.read(wire);
      if (read === "malformed") throw new Error(`the door sent what is malformed: ${JSON.stringify(wire)}`);
      return read;
    },
  };
}
