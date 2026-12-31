import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import * as contracts from "@tavi/contracts";
import {
  ControllerMotionFrameSchema,
  decodeLinkHeader,
  decodeLinkLine,
  decodeMotionLine,
  DEVICE_DISCOVERY_FILE,
  DEVICE_TOKEN_FILE,
  DeviceDiscoverySchema,
  encodeLinkFrame,
  FrameReader,
  LinkClientWireSchema,
  linkPayloadProblem,
  LinkServerWireSchema,
  motionChecksum,
  motionLineReader,
  OwnerMotionFrameSchema,
  readDeviceManifest,
  readLinkMessage,
} from "@tavi/contracts";
import { contractJsonSchemas, SCHEMA_FILES, SCHEMA_RULES } from "@tavi/contracts/schema-rules";
import { Ajv2020 } from "ajv/dist/2020.js";
import { describe, expect, it } from "vitest";

import {
  linkHeaderVectors,
  linkLineVectors,
  linkMessageVectors,
  type LinkPayloadVector,
  type LinkSide,
} from "../packages/contracts/test/fixtures/link-vectors.mjs";
import { doorRecordVectors } from "../packages/contracts/test/fixtures/door-vectors.mjs";
import { joinSessionVectors } from "../packages/contracts/test/fixtures/join-vectors.mjs";
import { matchVectors } from "../packages/contracts/test/fixtures/match-vectors.mjs";
import { manifestByteVectors } from "../packages/contracts/test/fixtures/manifest-vectors.mjs";
import { LEAST } from "../packages/contracts/test/fixtures/sample-manifests.mjs";
import { LENIENT_RULES, SCHEMA_VECTORS } from "../packages/contracts/test/fixtures/schema-vectors.mjs";
import { deviceWireVectors, motionLineVectors } from "../packages/contracts/test/fixtures/wire-vectors.mjs";
import { exportedFilesIn, SCHEMAS_DIRECTORY, schemaFiles } from "../scripts/export-schemas.mjs";

/**
 * A validator that is not Zod: ajv's draft 2020-12 build, strict, knowing the files' own annotations. `strictRequired`
 * is off: a record over an enum of keys (a device's phrases) is `propertyNames` and `required` with no `properties`,
 * which the draft allows.
 */
function ajv(): Ajv2020 {
  const validator = new Ajv2020({ strict: true, strictRequired: false, allErrors: true });
  for (const keyword of [
    "x-tavi-rules",
    "x-tavi-answers",
    "x-tavi-kinds",
    "x-tavi-since",
    "x-tavi-household-fields",
    "x-tavi-household-words",
  ])
    validator.addKeyword(keyword);
  validator.addFormat("date-time", /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/);
  validator.addFormat("date", /^\d{4}-\d{2}-\d{2}$/);
  return validator;
}

/** Every `x-tavi-rules` id in a schema. */
function rulesIn(value: unknown, found: Set<string>): Set<string> {
  if (Array.isArray(value)) for (const item of value) rulesIn(item, found);
  else if (value !== null && typeof value === "object")
    for (const [key, child] of Object.entries(value)) {
      if (key === "x-tavi-rules") for (const { rule } of child as { rule: string }[]) found.add(rule);
      else rulesIn(child, found);
    }
  return found;
}

describe("the contracts as JSON Schema", () => {
  it("are what the contracts give now (regenerate: pnpm --filter @tavi/contracts run build && node scripts/export-schemas.mjs)", () => {
    const files = schemaFiles();
    expect(exportedFilesIn(SCHEMAS_DIRECTORY)).toEqual(Object.keys(files).sort());
    for (const [name, text] of Object.entries(files)) expect(readFileSync(join(SCHEMAS_DIRECTORY, name), "utf8"), name).toBe(text);
  });

  it("name every refinement with a rule, and every rule is used", () => {
    const { files, unruled } = contractJsonSchemas();
    expect(unruled).toEqual([]);
    const used = rulesIn(files, new Set());
    expect(SCHEMA_RULES.map(({ rule }) => rule).filter((rule) => !used.has(rule))).toEqual([]);
  });

  it("mark what device protocol 10 added: the speech source on four payloads, the answers that say speech was ignored, and recognition hints", () => {
    const since: string[] = [];
    const visit = (node: unknown, path: string): void => {
      if (typeof node !== "object" || node === null) return;
      if ((node as Record<string, unknown>)["x-tavi-since"] === 10) since.push(path);
      for (const [key, child] of Object.entries(node)) visit(child, `${path}/${key}`);
    };
    visit(contractJsonSchemas().files["device.schema.json"], "");
    expect(since.filter((path) => path.endsWith("/properties/source"))).toHaveLength(4);
    expect(since.filter((path) => path.endsWith("/properties/ignored"))).toHaveLength(2);
    expect(since.filter((path) => path.endsWith("/properties/hints"))).toHaveLength(1);
    expect(since.filter((path) => path.startsWith("/$defs/DeviceEvent/"))).toHaveLength(1);
    expect(since).toHaveLength(9);
  });

  it("mark what device protocol 11 added: a reply's short form asked for", () => {
    expect(JSON.stringify(contractJsonSchemas().files["device.schema.json"]).match(/"x-tavi-since":11/g)).toHaveLength(1);
  });

  it("mark what device protocol 12 added: a notice on the watch, what came of it, and the numbers on the screen", () => {
    expect(JSON.stringify(contractJsonSchemas().files["device.schema.json"]).match(/"x-tavi-since":12/g)).toHaveLength(3);
  });

  it("mark what device protocol 13 added: a card on the watch, its answer, a screen for one, and an approval whose words come on it", () => {
    expect(JSON.stringify(contractJsonSchemas().files["device.schema.json"]).match(/"x-tavi-since":13/g)).toHaveLength(4);
  });

  it("mark what device protocol 15 added: what a chat has it say, show or do, one taken back, what became of it, what its lists hold, whose screen it is, which others it may reach, what it is set to, and that another heard it first", () => {
    expect(JSON.stringify(contractJsonSchemas().files["device.schema.json"]).match(/"x-tavi-since":15/g)).toHaveLength(14);
  });

  it("are valid draft 2020-12, and every definition compiles", () => {
    for (const [name, schema] of Object.entries(contractJsonSchemas().files)) {
      const validator = ajv();
      expect(validator.validateSchema(schema), `${name}: ${JSON.stringify(validator.errors)}`).toBe(true);
      validator.addSchema(schema);
      for (const id of Object.keys(schema["$defs"] as object))
        expect(validator.getSchema(`${String(schema["$id"])}#/$defs/${id}`), `${name} ${id}`).toBeTypeOf("function");
    }
  });
});

/**
 * Whether `issues`, Zod's refusal of a case, come from `rule`: one whose message matches the rule's, or, for a rule
 * named by its schema, custom issues only. A case with no rule must match no rule's message.
 */
function refusedFor(rule: string | undefined, issues: readonly { readonly code: string; readonly message: string }[]): boolean {
  const matches = (entry: (typeof SCHEMA_RULES)[number], message: string): boolean =>
    typeof entry.message === "string" ? entry.message === message : entry.message?.test(message) === true;
  if (rule === undefined) return !issues.some(({ message }) => SCHEMA_RULES.some((entry) => matches(entry, message)));
  const entry = SCHEMA_RULES.find((one) => one.rule === rule);
  if (entry === undefined) return false;
  return entry.message === undefined
    ? issues.length > 0 && issues.every(({ code }) => code === "custom")
    : issues.some(({ message }) => matches(entry, message));
}

/** The rules that alone refuse one of the link's vectors, which are in files of their own. */
const LINK_RULES = [
  "device.figures.some",
  "device.pages.halved",
  "device.fill.one",
  "device.arrange.names",
  "utf8-bytes",
  "link.hello.proof",
  "link.hello.unit",
  "link.live.moved",
  "link.home.piece",
  "link.home.kept",
  "link.home.comfortable",
  "device.home.others",
];

describe("the accept and reject vectors", () => {
  const files = contractJsonSchemas().files;
  const cases = Object.entries(SCHEMA_VECTORS).flatMap(([contract, vectors]) => vectors.map((vector) => ({ contract, ...vector })));

  it("give the stated result under Zod, for the stated rule, and the schema-only result under ajv", () => {
    const validators = new Map<string, Ajv2020>();
    for (const { contract, name, schema, value, valid, rule, bounded } of cases) {
      const file = `${contract}.schema.json`;
      const zod = SCHEMA_FILES.find((one) => one.file === file)?.defs[schema];
      expect(zod, `${file} has ${schema}`).toBeDefined();
      const parsed = zod?.safeParse(value);
      expect(parsed?.success, `${contract}: ${name} (Zod)`).toBe(valid);
      if (parsed?.success === false)
        expect(
          refusedFor(rule, parsed.error.issues),
          `${contract}: ${name} refused for ${rule ?? "its shape"}: ${JSON.stringify(parsed.error.issues)}`,
        ).toBe(true);
      let validator = validators.get(file);
      if (validator === undefined) {
        validator = ajv();
        validator.addSchema(files[file] as object);
        validators.set(file, validator);
      }
      const check = validator.getSchema(`${String(files[file]?.["$id"])}#/$defs/${schema}`);
      // A case a rule decides passes the schema alone, unless it breaks a bound the rule gives.
      const expected = rule === undefined ? valid : bounded !== true;
      expect(check?.(value), `${contract}: ${name} (ajv) ${JSON.stringify(check?.errors)}`).toBe(expected);
    }
  });

  it("refuse something under every rule, but those a value breaking them is dropped under", () => {
    const refused = new Set([
      ...cases.flatMap(({ valid, rule }) => (valid || rule === undefined ? [] : [rule])),
      ...LINK_RULES,
      "text.whole",
    ]);
    const shown = new Set(cases.flatMap(({ rule }) => (rule === undefined ? [] : [rule])));
    for (const rule of shown)
      expect(
        SCHEMA_RULES.some((one) => one.rule === rule),
        `${rule} is a rule`,
      ).toBe(true);
    for (const { rule } of SCHEMA_RULES)
      expect(rule in LENIENT_RULES ? shown.has(rule) : refused.has(rule), `a case for ${rule}`).toBe(true);
  });

  it("accept something in every contract", () => {
    for (const [contract, vectors] of Object.entries(SCHEMA_VECTORS))
      expect(
        vectors.some(({ valid }) => valid),
        contract,
      ).toBe(true);
  });
});

describe("the wire vectors", () => {
  const encoder = new TextEncoder();
  /** The schema the side a line is not from reads it with. */
  const readerOf = (from: "owner" | "controller") => (from === "owner" ? OwnerMotionFrameSchema : ControllerMotionFrameSchema);

  it("check their checksum as CRC-16/CCITT-FALSE does", () => {
    expect(motionChecksum("123456789")).toBe("29B1");
  });

  /** The lines a reader passes on of `text`, as both ends cut the stream (`motionLineReader`). */
  const linesOf = (text: string): string[] => {
    const lines: string[] = [];
    motionLineReader((line) => lines.push(line))(text);
    return lines;
  };

  it("read every motion line as its frame, drop one too long, and refuse every other broken one with its error", () => {
    const { frames, refused } = motionLineVectors(contracts);
    for (const { name, from, seq, version, frame, line, checksum } of frames) {
      expect(line.endsWith(`*${checksum}`), name).toBe(true);
      expect(linesOf(`${line}\r\n`), name).toEqual([line]);
      expect(decodeMotionLine<unknown>(line, readerOf(from)), name).toEqual({ ok: true, seq, version, frame });
    }
    for (const { name, from, line, error, dropped } of refused) {
      if (dropped === true) {
        expect(linesOf(`${line}\n`), name).toEqual([]);
        continue;
      }
      expect(linesOf(`${line}\n`), name).toEqual([line]);
      expect(decodeMotionLine<unknown>(line, readerOf(from)), name).toMatchObject({ ok: false, error });
    }
  });

  it("say in a unit's session what a join's messages may be", () => {
    for (const { name, code, sealed } of joinSessionVectors(contracts).sessions) {
      expect(contracts.readSetupCode(code), name).toEqual({ code });
      const [who, unit] = sealed.map(({ text }) => JSON.parse(text) as unknown);
      expect(contracts.JoinWhoSchema.safeParse(who).success, name).toBe(true);
      expect(contracts.JoinUnitSchema.safeParse(unit).success, name).toBe(true);
    }
  });

  it("read every frame of a device session, as its definition says under Zod and under ajv alike, and refuse a frame too long", () => {
    const { files, session, oldestSession, screenSession, refusedHellos, tooLong } = deviceWireVectors(contracts);
    expect(DeviceDiscoverySchema.safeParse(files[DEVICE_DISCOVERY_FILE]).success).toBe(true);
    const wire = SCHEMA_FILES.find((one) => one.file === "device-wire.schema.json");
    const exported = contractJsonSchemas().files["device-wire.schema.json"] as object & { $id: string };
    const validator = ajv();
    validator.addSchema(exported);
    for (const { from, definition, valid, frame, line } of [...session, ...oldestSession, ...screenSession, ...refusedHellos]) {
      expect(new FrameReader().push(encoder.encode(`${line}\n`)), line).toEqual({ frames: [frame] });
      expect(wire?.defs[definition]?.safeParse(frame).success, `${from}: ${line}`).toBe(valid);
      const check = validator.getSchema(`${exported.$id}#/$defs/${definition}`);
      expect(check?.(frame), `${from}: ${line} (ajv) ${JSON.stringify(check?.errors)}`).toBe(valid);
    }
    const hello = session[0]?.frame;
    expect(hello?.["token"]).toBe(files[DEVICE_TOKEN_FILE]);
    expect(hello?.["protocolVersion"]).toBe(contracts.DEVICE_PROTOCOL_VERSION);
    expect(oldestSession[0]?.frame["protocolVersion"]).toBe(contracts.DEVICE_PROTOCOL_MIN_VERSION);
    expect(oldestSession[4]?.frame).toEqual(session[4]?.frame);
    // What later device protocols added is used at the newest, and refused at 9 as the owner refuses it.
    const payloads = (steps: typeof session) =>
      steps.flatMap(({ frame }) => (frame["type"] === "request" ? [frame["payload"] as { action: string }] : []));
    expect(payloads(session).some((payload) => contracts.newerDeviceFieldOf(payload, contracts.DEVICE_PROTOCOL_MIN_VERSION))).toBe(true);
    expect(session.some(({ frame }) => (frame["event"] as { kind?: string } | undefined)?.kind === "device.hints")).toBe(true);
    const refusals = oldestSession.flatMap(({ frame }) =>
      frame["type"] === "response" && frame["ok"] === false ? [frame["error"] as { code: string; message: string }] : [],
    );
    const newer = payloads(oldestSession).flatMap((payload) => {
      const field = contracts.newerDeviceFieldOf(payload, contracts.DEVICE_PROTOCOL_MIN_VERSION);
      return field === undefined ? [] : [field];
    });
    expect(newer.map((field) => field.field)).toEqual([
      "source",
      "capabilities.hints",
      "taskId",
      "noticeId",
      "cardId",
      "reading",
      "light",
      "id",
      "id",
      "id",
      "id",
      "list",
    ]);
    expect(refusals).toEqual(
      newer.map((field) => ({
        code: "INVALID_INPUT",
        message: contracts.newerDeviceFieldMessage(field, contracts.DEVICE_PROTOCOL_MIN_VERSION),
      })),
    );
    // A screen renderer says its role from device protocol 10, and anything but a screen's request is refused.
    expect(screenSession[0]?.frame["client"]).toBe("display");
    expect(screenSession[0]?.frame["protocolVersion"]).toBeGreaterThanOrEqual(contracts.DEVICE_DISPLAY_ROLE_SINCE);
    expect(screenSession.at(-1)?.frame["error"]).toEqual({ code: "NOT_AUTHORIZED", message: contracts.DEVICE_SCREEN_ONLY_MESSAGE });
    // Each refused hello names a version outside the range the owner takes.
    expect(refusedHellos.length).toBeGreaterThan(0);
    for (const { frame } of refusedHellos) {
      const version = frame["protocolVersion"] as number;
      expect(version < contracts.DEVICE_PROTOCOL_MIN_VERSION || version > contracts.DEVICE_PROTOCOL_VERSION, String(version)).toBe(true);
    }
    expect(new FrameReader().push(new Uint8Array(tooLong.bytes).fill(0x20)).error).toBe(tooLong.error);
  });
});

describe("the manifests as they are sent", () => {
  const sha256 = (data: string | Uint8Array) => createHash("sha256").update(data).digest("hex");
  const { accept, refuse } = manifestByteVectors({ ...contracts, sha256 });

  it("are taken in their canonical form alone, under the digest of their bytes", () => {
    for (const { name, text, digest } of accept) {
      const bytes = Buffer.from(text);
      expect(readDeviceManifest(bytes), name).toMatchObject({ ok: true });
      expect(sha256(bytes), name).toBe(digest);
    }
  });

  it("are refused for the first check they fail, a household's field by name", () => {
    for (const { name, text, hex, error, at } of refuse) {
      const read = readDeviceManifest(hex === undefined ? Buffer.from(text ?? "") : Buffer.from(hex, "hex"));
      expect(read, name).toMatchObject({ ok: false, error, ...(at === undefined ? {} : { at }) });
    }
    expect(new Set(refuse.map(({ error }) => error))).toEqual(new Set(contracts.MANIFEST_ERRORS));
  });

  it("are refused as the schema refuses them, and the place is said", () => {
    for (const { name, value, valid } of SCHEMA_VECTORS["device-manifest"] ?? []) {
      const read = readDeviceManifest(Buffer.from(contracts.canonicalJson(value)));
      // A field that is a household's is refused before the schema sees it.
      expect(read.ok, `${name}: ${JSON.stringify(read)}`).toBe(valid);
      if (!read.ok && read.error === "invalid") expect(read.why, name).not.toBe("");
    }
    const refusedAt = (part: object) => readDeviceManifest(Buffer.from(contracts.canonicalJson({ ...LEAST, ...part })));
    const light = { id: "light", types: ["LightSensor"] };
    expect(refusedAt({ parts: [light, light] })).toMatchObject({ at: "/parts/1/id", why: "no two parts have one id" });
    expect(refusedAt({ parts: [light, { ...light, id: "b", types: ["Tavi.Smell"] }] })).toMatchObject({ at: "/parts/1/types/0" });
    expect(refusedAt({ is: { "Board.Reach": "seldom" } })).toMatchObject({
      at: "/is/Board.Reach",
      why: "Board.Reach is one of always, sleeps, comes",
    });
    const command = { id: "Do", says: "It does.", does: "read", fields: [{ id: "A", type: "text", max: 900 }] };
    expect(refusedAt({ parts: [{ id: "a", types: ["Own.Thing"] }], clusters: [{ id: "Thing", commands: [command] }] })).toMatchObject({
      at: "/clusters/0/commands/0/fields/0/max",
    });
  });

  it("take no half of a character in a piece or in a call, which no vector can hold", () => {
    const half = "\ud83d";
    const piece = contracts.ManifestPieceMessageSchema.safeParse({ type: "manifest", n: 0, text: half, last: true });
    const call = contracts.CallMessageSchema.safeParse({ type: "call", id: "c", n: 1, tool: "show", input: { text: half }, ttlMs: 1 });
    for (const read of [piece, call]) expect(read.error?.issues.map(({ message }) => message)).toEqual(["no half of a surrogate pair"]);
  });
});

describe("the device messages", () => {
  const defs = contractJsonSchemas().files["device-messages.schema.json"]?.["$defs"] as Record<
    string,
    { readonly properties: Record<string, { readonly const?: unknown }> }
  >;

  it("are each listed once, have a case, and are named a draft exactly when they are one", () => {
    const cased = new Set(SCHEMA_VECTORS["device-messages"]?.flatMap(({ schema, valid }) => (valid ? [schema] : [])));
    for (const { schemaName, message, draft } of contracts.DEVICE_MESSAGES) {
      expect(cased.has(schemaName), `a case for ${schemaName}`).toBe(true);
      expect(schemaName.startsWith("Draft"), schemaName).toBe(draft);
      const shape = defs[schemaName]?.properties ?? {};
      expect(shape["type"]?.const, schemaName).toBe(message);
    }
    // One that a device on its owner's socket says by names goes by numbers on the link.
    const told = contracts.DEVICE_MESSAGES.flatMap(({ message, carriers }) => carriers.map((carrier) => `${message} on ${carrier}`));
    expect(new Set(told).size).toBe(told.length);
  });

  it("are the table the docs show", () => {
    const row = ({ message, from, carriers, draft, use, schemaName }: contracts.DeviceMessageEntry) => {
      const fields = Object.keys(defs[schemaName]?.properties ?? {}).filter((field) => field !== "type");
      const shown = fields.map((field) => `\`${field}\``).join(", ");
      return `| \`${message}\`${draft ? " (draft)" : ""} | ${from} | ${carriers.join(", ")} | ${shown || "none"} | ${use} |`;
    };
    const doc = readFileSync(join(import.meta.dirname, "..", "docs", "DEVICE-MANIFEST.md"), "utf8");
    const table = contracts.DEVICE_MESSAGES.map(row).join("\n");
    expect(doc.includes(table), `docs/DEVICE-MANIFEST.md holds:\n${table}`).toBe(true);
  });
});

describe("the link's page", () => {
  const doc = readFileSync(join(import.meta.dirname, "..", "docs", "LINK.md"), "utf8");
  /** The rows of `text`'s tables, by the name each opens with. */
  const rows = (text: string) => {
    const named = [...text.matchAll(/^\| `([a-z.]+)` \|(.*)$/gm)];
    return new Map(named.map(([, name = "", rest = ""]) => [name, rest]));
  };
  interface Shape {
    readonly oneOf?: readonly Shape[];
    readonly anyOf?: readonly Shape[];
    readonly properties?: Record<string, { readonly const?: string }>;
  }
  const defs = contractJsonSchemas().files["link.schema.json"]?.["$defs"] as Record<string, Shape>;
  /** Each message of a union, with every field its forms have. */
  const fieldsOf = (union: string) => {
    const fields = new Map<string, Set<string>>();
    const visit = (shape: Shape | undefined): void => {
      for (const one of [...(shape?.oneOf ?? []), ...(shape?.anyOf ?? [])]) visit(one);
      const name = shape?.properties?.["type"]?.const;
      if (name === undefined) return;
      const has = Object.keys(shape?.properties ?? {}).filter((field) => field !== "type");
      fields.set(name, new Set([...(fields.get(name) ?? []), ...has]));
    };
    visit(defs[union]);
    return fields;
  };

  it.each([
    ["2.1", "\n### 2.2 ", "LinkClientMessage"],
    ["2.2", "\n### 2.3 ", "LinkServerMessage"],
  ])("%s names each thing the contract has, with its fields", (from, to, union) => {
    const shown = rows(doc.slice(doc.indexOf(`\n### ${from} `), doc.indexOf(to)));
    const fields = fieldsOf(union);
    expect(fields.size).toBeGreaterThan(10);
    const errors = new Set<string>(contracts.LINK_ERRORS);
    expect([...shown.keys()].filter((name) => fields.has(name) || !errors.has(name)).sort()).toEqual([...fields.keys()].sort());
    // In the column of fields: the words beside it may speak of one that is not there.
    for (const [name, has] of fields)
      for (const field of has) expect(shown.get(name)?.split(" | ")[0], `${name}: ${field}`).toContain(`\`${field}\``);
  });

  it("names each error and refusal", () => {
    const errors = rows(doc.slice(doc.indexOf("\nThe error codes:"), doc.indexOf("\n### 2.3 ")));
    expect([...errors.keys()].sort()).toEqual([...contracts.LINK_ERRORS].sort());
    const refuse = rows(doc).get("refuse");
    for (const reason of contracts.LINK_REFUSALS) expect(refuse).toContain(`\`${reason}\``);
  });
});

describe("the number a unit shows", () => {
  it("is made of what the messages may hold", () => {
    for (const { name, commit, unitNonce, serverNonce, number, secret, server, unit } of matchVectors().matches) {
      for (const value of [commit, unitNonce, serverNonce, secret])
        expect(contracts.MatchValueSchema.safeParse(value).success, name).toBe(true);
      expect(contracts.MatchNumberSchema.safeParse(number).success, name).toBe(true);
      expect(contracts.ServerIdSchema.safeParse(server).success && contracts.UnitIdSchema.safeParse(unit).success, name).toBe(true);
    }
  });
});

describe("the words a door is announced with", () => {
  const { written, read } = doorRecordVectors(contracts);
  const bytes = (hex: string) => Uint8Array.from(Buffer.from(hex, "hex"));

  it("are read as each vector says", () => {
    expect(read).toHaveLength(32);
    for (const { name, server, record, said } of read) expect(contracts.readDoorRecord(server, record.map(bytes)), name).toEqual(said);
  });

  it("are read back as they were written, and fit in a hundred bytes with the longest name", () => {
    const longest = { name: "x".repeat(contracts.SERVER_NAME_MAX_BYTES), asks: true, numbers: true };
    for (const { said, record } of [
      ...written,
      { said: longest, record: Object.entries(contracts.doorRecord(longest)).map((word) => word.join("=")) },
    ]) {
      expect(
        contracts.readDoorRecord(
          "4f2a9c0711d3e8b6",
          record.map((string) => Buffer.from(string)),
        ),
      ).toEqual(said);
      // Each string goes with its length before it.
      expect(record.reduce((sum, string) => sum + 1 + Buffer.byteLength(string), 0)).toBeLessThan(100);
    }
  });

  it("name every server that says none, by a name a server may have", () => {
    expect(contracts.ServerNameSchema.parse(contracts.serverNameOf("4f2a9c0711d3e8b6"))).toBe("Tavi 4F2A");
  });
});

describe("the link's vectors", () => {
  /** The schema the side a message is not from reads it with, and its name in the exported file. */
  const readerOf = (from: LinkSide) => (from === "client" ? LinkClientWireSchema : LinkServerWireSchema);
  const definitionOf = (from: LinkSide) => (from === "client" ? "LinkClientMessage" : "LinkServerMessage");
  const bytes = (hex: string) => Uint8Array.from(hex.match(/../g) ?? [], (pair) => Number.parseInt(pair, 16));

  it("accept and refuse every message as it says, and by the schema alone but where a rule decides", () => {
    const { accept, pass, refuse } = linkMessageVectors(contracts);
    const exported = contractJsonSchemas().files["link.schema.json"] as object & { $id: string };
    const validator = ajv();
    validator.addSchema(exported);
    const passes = (from: LinkSide, message: unknown): boolean | undefined =>
      validator.getSchema(`${exported.$id}#/$defs/${definitionOf(from)}`)?.(message) as boolean | undefined;
    // Whether an element is there and what it may be is the manifest's to say: the form of the message is right.
    const isRight = [...accept, ...pass, ...refuse.filter(({ by }) => by === "manifest")];
    const isWrong = refuse.filter(({ by }) => by === undefined);
    expect([accept.length, pass.length, isRight.length - accept.length - pass.length, isWrong.length]).toEqual([179, 6, 11, 141]);
    for (const { name, from, message } of isRight) {
      expect(readLinkMessage<unknown>(JSON.stringify(message), readerOf(from)), name).toEqual({ ok: true, message });
      expect(passes(from, message), `${name} (ajv)`).toBe(true);
    }
    const byRule = new Set<string>();
    for (const { name, from, message, error } of isWrong) {
      expect(readLinkMessage<unknown>(JSON.stringify(message), readerOf(from)), name).toEqual({ ok: false, error });
      if (passes(from, message) !== true) continue;
      const said =
        readerOf(from)
          .safeParse(message)
          .error?.issues.map((issue) => issue.message) ?? [];
      const rule = LINK_RULES.find((one) => refusedFor(one, [{ code: "custom", message: said.join("") }]));
      expect(rule, `${name} passes the schema: a rule refuses it`).toBeDefined();
      byRule.add(rule ?? "");
    }
    // What a person did with the pages goes by numbers on the link: who may say what of it is told by names alone.
    expect([...byRule].sort()).toEqual(LINK_RULES.filter((rule) => rule !== "device.arrange.names").sort());
  });

  it("refuse text with half a character, which no vector can hold: a strict JSON parser could not load the file", () => {
    for (const [from, message] of [
      ["client", { type: "event", p: "1/2/0", v: { 1: "\ud83d" }, ageMs: 0 }],
      ["client", { type: "sub", client: "uno", line: "\ude00" }],
      ["hub", { type: "call", p: "1/2/0", v: { 5: "Tea \ud83d" } }],
      ["hub", { type: "line", id: "face", text: "\ud83d" }],
    ] as const)
      expect(readLinkMessage<unknown>(JSON.stringify(message), readerOf(from)), message.type).toEqual({ ok: false, error: "malformed" });
    const smile = { type: "event", p: "1/2/0", v: { 1: "😀" }, ageMs: 0 };
    expect(readLinkMessage<unknown>(JSON.stringify(smile), readerOf("client"))).toMatchObject({ ok: true });
  });

  it("read and write every serial line, drop one too long, and refuse every other with its error and its number", () => {
    const { frames, refused, dropped } = linkLineVectors(contracts);
    expect(frames.length + refused.length + dropped.length).toBe(24);
    for (const { name, from, seq, message, line } of frames)
      expect(decodeLinkLine<unknown>(line, readerOf(from)), name).toEqual({ ok: true, seq, message });
    for (const { name, line, error, seq } of refused)
      expect(decodeLinkLine(line, LinkClientWireSchema), name).toEqual({ ok: false, error, ...(seq === null ? {} : { seq }) });
    for (const { name, maxLine, line } of dropped) {
      const lines: string[] = [];
      motionLineReader((one) => lines.push(one), maxLine)(`${line}\nnext\n`);
      expect(lines, name).toEqual(["next"]);
      expect(decodeLinkLine(line, LinkClientWireSchema, maxLine), name).toEqual({ ok: false, error: "malformed" });
    }
  });

  it("read and write every binary header, and say why a header or a payload is refused", () => {
    const { headerBytes, accept, refuse, payloads } = linkHeaderVectors(contracts);
    expect(accept.length + refuse.length + payloads.refused.length + payloads.accepted.length).toBe(16);
    for (const { name, header, fields } of accept) {
      const { version: _version, flags, ...rest } = fields;
      const read = decodeLinkHeader(bytes(header));
      expect(read, name).toEqual({ ok: true, header: { ...rest, last: flags === 1 }, payload: new Uint8Array() });
      // Its place in the buffer it came in, as a socket's frames share one, changes nothing.
      const framed = read.ok ? encodeLinkFrame(read.header, Uint8Array.of(1, 2)) : undefined;
      const shared = Uint8Array.of(9, 9, 9, ...(framed ?? []));
      expect(decodeLinkHeader(shared.subarray(3)), name).toEqual({ ...read, payload: Uint8Array.of(1, 2) });
      expect(framed?.byteLength, name).toBe(headerBytes + 2);
    }
    for (const { name, header, error } of refuse) expect(decodeLinkHeader(bytes(header)), name).toEqual({ ok: false, error });
    const payloadOf = ({ channel, payload, bytes: length }: LinkPayloadVector): Uint8Array => {
      if (payload !== undefined) return bytes(payload);
      const made = new Uint8Array(length ?? 0);
      if (channel === "still" || channel === "stream") made.set([0xff, 0xd8]);
      return made;
    };
    for (const vector of payloads.refused) expect(linkPayloadProblem(vector.channel, payloadOf(vector)), vector.name).toBe(vector.error);
    for (const vector of payloads.accepted) expect(linkPayloadProblem(vector.channel, payloadOf(vector)), vector.name).toBeUndefined();
  });
});
