import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { contractJsonSchemas } from "@tavi/contracts/schema-rules";

/**
 * The device-facing contracts as JSON Schema (`docs/schemas/*.schema.json`), from `contractJsonSchemas()` in
 * `@tavi/contracts/schema-rules`. Refuses to write while a refinement has no rule (`SCHEMA_RULES`).
 *
 *     pnpm --filter @tavi/contracts run build && node scripts/export-schemas.mjs
 *
 * `tests/schemas.test.ts` fails when the files are not what the contracts give now.
 */

export const SCHEMAS_DIRECTORY = resolve(fileURLToPath(new URL("..", import.meta.url)), "docs", "schemas");

/** Each file's text, by name. */
export function schemaFiles() {
  const { files, unruled } = contractJsonSchemas();
  if (unruled.length > 0)
    throw new Error(
      `refinements with no rule in SCHEMA_RULES: ${unruled.map(({ file, message }) => `${file}: ${message ?? "(no message)"}`).join("; ")}`,
    );
  return Object.fromEntries(Object.entries(files).map(([name, schema]) => [name, `${JSON.stringify(schema, null, 2)}\n`]));
}

function main() {
  const files = schemaFiles();
  mkdirSync(SCHEMAS_DIRECTORY, { recursive: true });
  // A schema no longer exported goes too.
  for (const name of readdirSync(SCHEMAS_DIRECTORY))
    if (name.endsWith(".schema.json") && !(name in files)) rmSync(join(SCHEMAS_DIRECTORY, name));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(SCHEMAS_DIRECTORY, name), text);
  process.stdout.write(`wrote ${Object.keys(files).length} schemas to ${join("docs", "schemas")}\n`);
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
