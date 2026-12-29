/**
 * What a server's door says of itself where it announces itself, and what a device that lists the servers makes of it
 * (`docs/schemas/vectors/door-record.json`), written by `scripts/export-schemas.mjs`. A record is a list of strings; each is
 * given as its bytes in hex, since a stranger's need not be text.
 */

const SERVER = "4f2a9c0711d3e8b6";
const UNNAMED = "Tavi 4F2A";
const hex = (bytes) => Buffer.from(bytes).toString("hex");

/** @type {readonly (readonly [name: string, strings: readonly (string | readonly number[])[], shown: string, asks: boolean, numbers?: true])[]} */
const RECORDS = [
  ["a server with a name, which takes devices that ask", ["txtvers=1", "n=Our home", "j=1"], "Our home", true],
  ["one whose devices may show a number", ["txtvers=1", "n=Our home", "j=1", "m=1"], "Our home", true, true],
  ["one that says it takes no number", ["txtvers=1", "n=Our home", "j=1", "m=0"], "Our home", true],
  ["a number at a server that takes none that ask", ["txtvers=1", "n=Our home", "m=1"], "Our home", false],
  ["a server nobody has named", ["txtvers=1", "n=Tavi 4F2A", "j=1"], UNNAMED, true],
  ["a name in Bulgarian", ["txtvers=1", "n=Нашият дом", "j=1"], "Нашият дом", true],
  ["the longest name, 32 bytes", ["txtvers=1", `n=${"x".repeat(32)}`, "j=1"], "x".repeat(32), true],
  ["an equals sign in the name", ["txtvers=1", "n=1+1=2", "j=1"], "1+1=2", true],
  ["a server that takes none that ask", ["txtvers=1", "n=Our home"], "Our home", false],
  ["one that says so", ["txtvers=1", "n=Our home", "j=0"], "Our home", false],
  ["a server from before there was a record", [], UNNAMED, false],
  ["the same, as some networks carry an empty record", [""], UNNAMED, false],
  ["a record of a version after this one", ["txtvers=2", "n=Our home", "j=1"], UNNAMED, false],
  ["a record that does not say its version", ["n=Our home", "j=1"], UNNAMED, false],
  ["words this version does not have", ["txtvers=1", "n=Our home", "j=1", "k=later", "flag"], "Our home", true],
  ["keys in capitals", ["TXTVERS=1", "N=Our home", "J=1"], "Our home", true],
  ["a second name, which counts for nothing", ["txtvers=1", "n=Our home", "n=Not our home", "j=1", "j=0"], "Our home", true],
  ["a string with no key", ["txtvers=1", "=Not our home", "n=Our home", "j=1"], "Our home", true],
  ["a name with nothing in it", ["txtvers=1", "n=", "j=1"], UNNAMED, true],
  ["a name that is only a key", ["txtvers=1", "n", "j=1"], UNNAMED, true],
  ["no name", ["txtvers=1", "j=1"], UNNAMED, true],
  ["a name of 33 bytes", ["txtvers=1", `n=${"x".repeat(33)}`, "j=1"], UNNAMED, true],
  ["a name of 17 letters in 34 bytes", ["txtvers=1", `n=${"щ".repeat(17)}`, "j=1"], UNNAMED, true],
  ["a name that begins with a space", ["txtvers=1", "n= Our home", "j=1"], UNNAMED, true],
  ["a name of two lines", ["txtvers=1", "n=Our\nhome", "j=1"], UNNAMED, true],
  ["a name with a sign nobody sees", ["txtvers=1", "n=Our\u200bhome", "j=1"], UNNAMED, true],
  ["a name that turns itself around", ["txtvers=1", "n=\u202eemoh ruO", "j=1"], UNNAMED, true],
  ["a name with a hidden tag", ["txtvers=1", "n=Our home\u{e0041}", "j=1"], UNNAMED, true],
  ["a name that is not text", ["txtvers=1", [0x6e, 0x3d, 0x4f, 0xff, 0x75], "j=1"], UNNAMED, true],
  ["a name cut in the middle of a letter", ["txtvers=1", [0x6e, 0x3d, 0x4f, 0xd1], "j=1"], UNNAMED, true],
  ["a name of half a character", ["txtvers=1", [0x6e, 0x3d, 0xed, 0xa0, 0xbd], "j=1"], UNNAMED, true],
  ["a name whose letter is written too long", ["txtvers=1", [0x6e, 0x3d, 0xc1, 0x81], "j=1"], UNNAMED, true],
];

/** Records as a door writes them, and as any reader takes them. */
export function doorRecordVectors({ DOOR_SERVICE, SERVER_NAME_MAX_BYTES, doorRecord }) {
  const written = [
    { name: "Our home", asks: true, numbers: true },
    { name: "Our home", asks: true, numbers: false },
    { name: "Нашият дом", asks: false, numbers: false },
  ];
  return {
    service: `_${DOOR_SERVICE}._tcp`,
    nameMaxBytes: SERVER_NAME_MAX_BYTES,
    written: written.map((said) => ({ said, record: Object.entries(doorRecord(said)).map(([key, value]) => `${key}=${value}`) })),
    read: RECORDS.map(([name, strings, shown, asks, numbers]) => ({
      name,
      server: SERVER,
      record: strings.map((string) => hex(typeof string === "string" ? Buffer.from(string) : string)),
      said: { name: shown, asks, numbers: numbers === true },
    })),
  };
}
