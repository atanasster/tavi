import type { RegisteredTool, ToolRegistryPort } from "@tavi/contracts";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { compactSchema, offeredForm } from "../src/tools/compact-form.js";

const input = z.strictObject({
  text: z.string().min(1).max(500).describe("What to say when it fires, addressed to the person"),
  when: z.discriminatedUnion("kind", [
    z.strictObject({
      kind: z.literal("in").describe("From now"),
      minutes: z.number().int().min(1).max(2_880).describe("Minutes from now"),
    }),
    z.strictObject({
      kind: z.literal("repeat"),
      times: z
        .array(
          z
            .string()
            .regex(/^\d{2}:\d{2}$/)
            .describe("24-hour local time, HH:MM"),
        )
        .min(1)
        .max(6),
      nth: z
        .union([z.literal(1), z.literal(2), z.literal(-1)])
        .optional()
        .describe("-1: the last"),
    }),
  ]),
  timezone: z.string().max(64).optional().describe("IANA time zone"),
});

const compact = {
  description: "Remind of something.",
  fields: { text: "What to say", minutes: "", times: "HH:MM, 24-hour" },
  omit: ["timezone", "text"],
};

/** A single value as a list of one, as the registry writes it. */
const constAsEnum = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(constAsEnum)
    : value === null || typeof value !== "object"
      ? value
      : Object.fromEntries(Object.entries(value).map(([key, held]) => (key === "const" ? ["enum", [held]] : [key, constAsEnum(held)])));

const registered = (builtIn = true) => {
  const inputJsonSchema = constAsEnum(z.toJSONSchema(input, { io: "input" })) as Record<string, unknown>;
  const tool: RegisteredTool = {
    id: "remind.create",
    version: "1.0.0",
    description: "Create a reminder, at length.",
    effect: "mutating",
    sink: "persist",
    requiredPermissions: ["tools.invoke"],
    compact,
    inputSchema: input,
    inputJsonSchema,
    modelName: "remind_create",
    ...(builtIn ? { builtIn: true as const } : {}),
    handler: () => Promise.resolve({}),
  };
  const tools: ToolRegistryPort = {
    register: () => {
      throw new Error("not used");
    },
    get: () => tool,
    list: () => [tool],
    listOffered: () => Promise.resolve([tool]),
    inputSchemaOf: () => input,
    inputJsonSchemaOf: () => inputJsonSchema,
    modelNameOf: () => tool.modelName,
    resolveModelName: () => tool.id,
  };
  return { tools, tool };
};

describe("a tool offered to a chat with the compact tool set", () => {
  it("is said in its own fewer words, without the bounds of its values", () => {
    const { tools, tool } = registered();
    const { description, inputJsonSchema } = offeredForm(tools, tool, true);
    expect(description).toBe("Remind of something.");
    expect(inputJsonSchema).toEqual({
      type: "object",
      properties: {
        // Named in `omit`, and kept: it must be given.
        text: { type: "string", description: "What to say" },
        when: {
          oneOf: [
            {
              type: "object",
              properties: { kind: { type: "string", enum: ["in"], description: "From now" }, minutes: { type: "integer" } },
              required: ["kind", "minutes"],
            },
            {
              type: "object",
              properties: {
                kind: { type: "string", enum: ["repeat"] },
                times: { type: "array", items: { type: "string" }, description: "HH:MM, 24-hour" },
                nth: { type: "number", enum: [1, 2, -1], description: "-1: the last" },
              },
              required: ["kind", "times"],
            },
          ],
        },
      },
      required: ["text", "when"],
    });
  });

  it("is offered whole to any other chat, and its schema is left as it was", () => {
    const { tools, tool } = registered();
    const before = JSON.stringify(offeredForm(tools, tool, false));
    offeredForm(tools, tool, true);
    const whole = offeredForm(tools, tool, false);
    expect(JSON.stringify(whole)).toBe(before);
    expect(whole.description).toBe("Create a reminder, at length.");
    expect(before).toContain("IANA time zone");
  });

  it("is one object a registration, so a request is the same bytes from call to call", () => {
    const { tools, tool } = registered();
    expect(offeredForm(tools, tool, true).inputJsonSchema).toBe(offeredForm(tools, tool, true).inputJsonSchema);
  });

  it("is offered as it is when it is a server's or a plugin's", () => {
    const { tools, tool } = registered(false);
    expect(offeredForm(tools, tool, true)).toEqual(offeredForm(tools, tool, false));
  });

  it("keeps a property whose name is a bound's, and says nothing of one described as nothing", () => {
    const schema = compactSchema(
      {
        type: "object",
        properties: { pattern: { type: "string", pattern: "^a$", description: "A pattern" }, note: { type: "string", description: "x" } },
      },
      { fields: { note: "" } },
    );
    expect(schema).toEqual({
      type: "object",
      properties: { pattern: { type: "string", description: "A pattern" }, note: { type: "string" } },
    });
  });
});
