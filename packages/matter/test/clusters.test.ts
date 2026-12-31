import { Matter } from "@matter/main";
import {
  STANDARD_CLUSTERS,
  STANDARD_TYPES,
  SUPPLIED_CLUSTERS,
  PART_TAGS,
  TAVI_FIELD_FIRST,
  type Cluster,
  type PartType,
} from "@tavi/contracts";
import { describe, expect, it } from "vitest";

/** Tavi's table of the standard's clusters and types, held to the model that matter.js has of them. */

const TAGS = { attributes: "attribute", commands: "command", events: "event" } as const;
/** Of a list that every cluster has, and of what a board says it has by its manifest alone. */
const EVERY_CLUSTER = new Set(["ClusterRevision", "FeatureMap"]);
const FORMS: Readonly<Record<string, RegExp>> = {
  boolean: /^bool$/,
  integer: /int|percent|temperature|elapsed|epoch|map|power|energy|voltage|amperage/i,
  number: /single|double/i,
  enum: /enum/i,
};

const model = (name: string) => {
  const cluster = Matter.clusters.find((one) => one.name === name);
  if (cluster === undefined) throw new Error(`the standard has no cluster ${name}`);
  return cluster;
};
/** The elements of a cluster of one sort, those of the one it is made from included. */
const elementsOf = (name: string, tag: string) => {
  const found = new Map<string, ReturnType<typeof model>["children"][number]>();
  for (let from: ReturnType<typeof model> | undefined = model(name); from !== undefined; from = from.base as typeof from | undefined)
    for (const one of from.children) if (one.tag === tag && !found.has(one.name)) found.set(one.name, one);
  return found;
};
const isMandatory = (element: { readonly conformance?: unknown }): boolean => /^(M\b|Rev >= v\d+$)/.test(String(element.conformance ?? ""));

describe.each(Object.entries(STANDARD_CLUSTERS) as [string, Cluster][])("%s", (name, cluster) => {
  it("has the standard's numbers, and its forms", () => {
    expect(model(name).id).toBe(cluster.id);
    for (const [sort, tag] of Object.entries(TAGS) as [keyof typeof TAGS, string][]) {
      const known = elementsOf(name, tag);
      for (const [element, said] of Object.entries(cluster[sort] ?? {})) {
        const theirs = known.get(element);
        expect(theirs?.id, `${name}.${element}`).toBe(said.id);
        if ("type" in said && said.type in FORMS)
          expect((theirs as { readonly effectiveMetatype?: string; readonly type?: string }).type, `${name}.${element}`).toMatch(
            FORMS[said.type] ?? /./,
          );
        for (const [field, { id }] of Object.entries<{ readonly id: number }>("fields" in said ? (said.fields ?? {}) : {})) {
          if (id >= TAVI_FIELD_FIRST) continue;
          expect(theirs?.children.find((one) => one.name === field)?.id, `${name}.${element}.${field}`).toBe(id);
        }
      }
    }
  });

  it("leaves nothing out that the standard must have, but what the server supplies", () => {
    const said = new Set<string>([
      ...(cluster.supplied ?? []),
      ...Object.values(TAGS).flatMap((_tag, index) => Object.keys(cluster[Object.keys(TAGS)[index] as keyof typeof TAGS] ?? {})),
    ]);
    const missing = Object.values(TAGS).flatMap((tag) =>
      [...elementsOf(name, tag).values()].flatMap((one) =>
        isMandatory(one) && !EVERY_CLUSTER.has(one.name) && !said.has(one.name) ? [one.name] : [],
      ),
    );
    expect(missing).toEqual([]);
    // And nothing is said to be supplied that the standard does not know.
    const all = new Set(Object.values(TAGS).flatMap((tag) => [...elementsOf(name, tag).keys()]));
    expect((cluster.supplied ?? []).filter((one) => !all.has(one))).toEqual([]);
  });
});

it.each(Object.entries(STANDARD_TYPES) as [string, PartType][])("the type %s has the clusters the standard wants of it", (name, type) => {
  const theirs = Matter.deviceTypes.find((one) => one.name === name);
  expect(theirs?.id).toBe(type.id);
  const wanted = (theirs?.children ?? []).flatMap((one) =>
    one.tag === "requirement" && (one as { readonly element?: string }).element === "serverCluster" && isMandatory(one) ? [one.name] : [],
  );
  const supplied: readonly string[] = [...SUPPLIED_CLUSTERS, ...(type.supplied ?? [])];
  expect(wanted.filter((one) => !supplied.includes(one)).sort()).toEqual([...type.clusters].sort());
});

it("has the standard's tags", () => {
  const closure = Matter.children.find((one) => String(one.tag) === "semanticNamespace" && one.name === "Closure");
  expect(Object.fromEntries((closure?.children ?? []).map(({ name, id }) => [name, { namespace: closure?.id, tag: id }]))).toMatchObject(
    PART_TAGS,
  );
});
