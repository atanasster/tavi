import type { CompactToolForm, ModelToolDescriptor, ToolDefinition, ToolRegistryPort } from "@tavi/contracts";

import { jsonSchemaOf } from "../workflow/dispatch.js";

/**
 * What bounds a value rather than names it. A model sent an over-long title is told so when it calls; until then each of
 * these is read on every request, and a date's pattern alone is a hundred tokens.
 */
const BOUNDS: ReadonlySet<string> = new Set([
  "$schema",
  "additionalProperties",
  "pattern",
  "format",
  "minLength",
  "maxLength",
  "minItems",
  "maxItems",
  "minimum",
  "maximum",
  "exclusiveMinimum",
  "exclusiveMaximum",
]);

type Schema = Readonly<Record<string, unknown>>;
const isSchema = (value: unknown): value is Schema => value !== null && typeof value === "object" && !Array.isArray(value);

/** `anyOf` of single values of one type, as one list of them. */
function asOneEnum(branches: readonly unknown[]): Schema | undefined {
  const only = branches.map((branch) =>
    // The registry writes a single value as a list of one.
    isSchema(branch) && Array.isArray(branch["enum"]) && Object.keys(branch).every((key) => key === "enum" || key === "type")
      ? { type: branch["type"], values: branch["enum"] as readonly unknown[] }
      : undefined,
  );
  const type = only[0]?.type;
  if (only.length === 0 || only.some((entry) => entry === undefined || entry.type !== type)) return undefined;
  return { ...(type === undefined ? {} : { type }), enum: only.flatMap((entry) => entry?.values ?? []) };
}

/**
 * `schema` in fewer words: without its bounds, with the field descriptions and without the fields `form` says. A field
 * that must be given is always kept.
 */
export function compactSchema(schema: unknown, form: CompactToolForm = {}): Schema {
  const omitted = new Set(form.omit ?? []);
  const walk = (value: unknown, silent: boolean): unknown => {
    if (Array.isArray(value)) return value.map((entry) => walk(entry, silent));
    if (!isSchema(value)) return value;
    const required = new Set(Array.isArray(value["required"]) ? (value["required"] as string[]) : []);
    const out: Record<string, unknown> = {};
    for (const [key, held] of Object.entries(value)) {
      if (BOUNDS.has(key) || (key === "description" && silent)) continue;
      if (key === "enum" || key === "default" || key === "required") out[key] = held;
      else if (key === "properties" && isSchema(held)) {
        out[key] = Object.fromEntries(
          Object.entries(held)
            .filter(([name]) => required.has(name) || !omitted.has(name))
            .map(([name, property]) => {
              const said = form.fields?.[name];
              const { description: _own, ...rest } = isSchema(property) ? property : {};
              // Its own words are replaced whole: those of a list's entries too.
              return [
                name,
                said === undefined
                  ? walk(property, false)
                  : { ...(walk(rest, true) as Schema), ...(said === "" ? {} : { description: said }) },
              ];
            }),
        );
      } else out[key] = walk(held, silent);
    }
    const merged = Array.isArray(out["anyOf"]) ? asOneEnum(out["anyOf"] as unknown[]) : undefined;
    if (merged === undefined) return out;
    const { anyOf: _branches, ...rest } = out;
    return { ...rest, ...merged };
  };
  const { description: _whole, ...root } = walk(schema, false) as Schema;
  return root;
}

/** Each registration's compact schema, made once. */
const compacted = new WeakMap<object, Schema>();

/** What the model is told of `tool`: as registered, or in its compact form for a chat with the compact tool set. */
export function offeredForm(
  registry: ToolRegistryPort,
  tool: ToolDefinition,
  compact: boolean,
): Pick<ModelToolDescriptor, "description" | "inputJsonSchema"> {
  const schema = jsonSchemaOf(registry, tool.id) as object;
  // A server's own schema is sent as the server wrote it.
  if (!compact || registry.get(tool.id)?.builtIn !== true) return { description: tool.description, inputJsonSchema: schema };
  let short = compacted.get(schema);
  if (short === undefined) {
    short = compactSchema(schema, tool.compact);
    compacted.set(schema, short);
  }
  return { description: tool.compact?.description ?? tool.description, inputJsonSchema: short };
}
