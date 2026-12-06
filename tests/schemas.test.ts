import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { contractJsonSchemas, SCHEMA_RULES } from "@tavi/contracts/schema-rules";
import { Ajv2020 } from "ajv/dist/2020.js";
import { describe, expect, it } from "vitest";

import { SCHEMAS_DIRECTORY, schemaFiles } from "../scripts/export-schemas.mjs";

/**
 * A validator that is not Zod: ajv's draft 2020-12 build, strict, knowing the files' own annotations. `strictRequired`
 * is off: a record over an enum of keys (a device's phrases) is `propertyNames` and `required` with no `properties`,
 * which the draft allows.
 */
function ajv(): Ajv2020 {
  const validator = new Ajv2020({ strict: true, strictRequired: false, allErrors: true });
  for (const keyword of ["x-tavi-rules", "x-tavi-answers", "x-tavi-kinds"]) validator.addKeyword(keyword);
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
    expect(
      readdirSync(SCHEMAS_DIRECTORY)
        .filter((name) => name.endsWith(".schema.json"))
        .sort(),
    ).toEqual(Object.keys(files).sort());
    for (const [name, text] of Object.entries(files)) expect(readFileSync(join(SCHEMAS_DIRECTORY, name), "utf8"), name).toBe(text);
  });

  it("name every refinement with a rule, and every rule is used", () => {
    const { files, unruled } = contractJsonSchemas();
    expect(unruled).toEqual([]);
    const used = rulesIn(files, new Set());
    expect(SCHEMA_RULES.map(({ rule }) => rule).filter((rule) => !used.has(rule))).toEqual([]);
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
