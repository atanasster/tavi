import { readFileSync } from "node:fs";
import { join } from "node:path";

import * as contracts from "@tavi/contracts";
import {
  ControllerMotionFrameSchema,
  decodeMotionLine,
  DEVICE_DISCOVERY_FILE,
  DEVICE_TOKEN_FILE,
  DeviceDiscoverySchema,
  FrameReader,
  motionChecksum,
  motionLineReader,
  OwnerMotionFrameSchema,
} from "@tavi/contracts";
import { contractJsonSchemas, SCHEMA_FILES, SCHEMA_RULES } from "@tavi/contracts/schema-rules";
import { Ajv2020 } from "ajv/dist/2020.js";
import { describe, expect, it } from "vitest";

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
  for (const keyword of ["x-tavi-rules", "x-tavi-answers", "x-tavi-kinds", "x-tavi-since"]) validator.addKeyword(keyword);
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
    const refused = new Set(cases.flatMap(({ valid, rule }) => (valid || rule === undefined ? [] : [rule])));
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
    expect(newer.map((field) => field.field)).toEqual(["source", "capabilities.hints", "taskId", "noticeId", "cardId"]);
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
