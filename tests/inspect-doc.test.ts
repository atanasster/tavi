import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * docs/INSPECT.md names every field the inspector feed can carry, as the exported JSON Schema has it: each event's
 * fields under the event's own heading, a frame's and a snapshot's in their tables. A field added to the feed without
 * a line in the doc fails here.
 */

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

interface Node {
  readonly $ref?: string;
  readonly anyOf?: readonly Node[];
  readonly oneOf?: readonly Node[];
  readonly items?: Node;
  readonly properties?: Readonly<Record<string, Node>>;
  readonly const?: unknown;
}

const schema = JSON.parse(readFileSync(resolve(root, "docs/schemas/inspect.schema.json"), "utf8")) as {
  readonly $defs: Readonly<Record<string, Node>>;
};
const defs = schema.$defs;
const doc = readFileSync(resolve(root, "docs/INSPECT.md"), "utf8");

function deref(node: Node): Node {
  if (node.$ref === undefined) return node;
  const target = defs[node.$ref.split("/").pop() ?? ""];
  if (target === undefined) throw new Error(`no $def for ${node.$ref}`);
  return deref(target);
}

/** Each field's path: `a.b` for an object's, `a[].b` for an array's items'. */
function fieldPaths(node: Node, prefix = "", into = new Set<string>()): Set<string> {
  const at = deref(node);
  for (const branch of [...(at.anyOf ?? []), ...(at.oneOf ?? [])]) fieldPaths(branch, prefix, into);
  if (at.items !== undefined) fieldPaths(at.items, `${prefix}[]`, into);
  for (const [name, child] of Object.entries(at.properties ?? {})) {
    const path = prefix === "" ? name : `${prefix}.${name}`;
    into.add(path);
    fieldPaths(child, path, into);
  }
  return into;
}

/** The text under `### heading`, up to the next heading. */
function section(heading: string): string {
  const start = doc.indexOf(`\n### ${heading}\n`);
  if (start < 0) return "";
  const rest = doc.slice(start + heading.length + 6);
  const end = rest.search(/\n#{2,3} /);
  return end < 0 ? rest : rest.slice(0, end);
}

/** A path is named when the doc has it in code, or (for an object or array with fields of its own) its fields are. */
function missing(paths: ReadonlySet<string>, text: string): string[] {
  const named = (path: string) => text.includes(`\`${path}\``);
  const hasChildren = (path: string) => [...paths].some((other) => other.startsWith(`${path}.`) || other.startsWith(`${path}[]`));
  return [...paths].filter((path) => path !== "kind" && !named(path) && !hasChildren(path));
}

const events = (deref(defs["InspectEvent"] ?? {}).oneOf ?? []).map(deref);

describe("docs/INSPECT.md", () => {
  it("reads every event in the schema", () => {
    expect(events.length).toBeGreaterThan(0);
  });

  it.each(events.map((event) => [String(event.properties?.["kind"]?.const), event] as const))("names each field of %s", (kind, event) => {
    const text = section(`\`${kind}\``);
    expect(text, `no "### \`${kind}\`" section`).not.toBe("");
    expect(missing(fieldPaths(event), text)).toEqual([]);
  });

  it("names each field of a frame", () => {
    const frame = [...fieldPaths(defs["InspectFrame"] ?? {})].filter((path) => !path.startsWith("event."));
    const opening = doc.indexOf("\n## Each field\n");
    expect(missing(new Set(frame), doc.slice(opening, doc.indexOf("\n### ", opening)))).toEqual([]);
  });

  it("names each field of a snapshot, leaving the events it carries to their own sections", () => {
    const carried = ["modelCalls[]", "contexts[]", "heartbeat", "device", "tasks[].label"];
    const paths = [...fieldPaths(defs["InspectSnapshot"] ?? {})].filter((path) => !carried.some((prefix) => path.startsWith(`${prefix}.`)));
    const named = (path: string) => section("The snapshot's fields").includes(`\`${path}\``);
    expect(paths.filter((path) => !named(path) && !paths.some((other) => other.startsWith(`${path}[]`)))).toEqual([]);
  });
});
