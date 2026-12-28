import { TaviError, zodIssues } from "@tavi/contracts";
import type { ToolRegistry } from "@tavi/runtime";
import { z } from "zod";

import { type PageCommand, thingIn } from "./page-words.js";
import type { PagesOwner } from "./pages.js";

/** The tool that changes the pages on a device's screen, for what a person says in words of their own. */
const PAGES_TOOL_ID = "screen.pages";

const InputSchema = z.strictObject({
  do: z
    .enum(["remove", "put back", "keep", "clock"])
    .describe(
      '"remove": take a page off; "put back": bring back what was removed last; "keep": this page stays up when nobody uses the device; "clock": the clock does that again',
    ),
  name: z
    .string()
    .trim()
    .min(1)
    .max(40)
    .optional()
    .describe('What is on the page: "Bitcoin". Left out, it is the page that is on the screen now'),
});

export interface PageToolDependencies {
  readonly pages: Pick<PagesOwner, "has" | "saidIn">;
}

const commandOf = ({ do: what, name }: z.infer<typeof InputSchema>): PageCommand => {
  if (what === "put back") return { do: "back" };
  if (what === "clock") return { do: "clock" };
  // A model may write what a person said, "the price of Bitcoin", in either language.
  return { do: what, ...(name === undefined ? {} : { called: thingIn(thingIn(name, "en"), "bg") }) };
};

export function registerPageTool(registry: ToolRegistry, { pages }: PageToolDependencies): void {
  registry.register({
    id: PAGES_TOOL_ID,
    sink: "none",
    version: "1.0.0",
    description:
      "Changes the pages on this device's own screen, one for each thing that was asked for: removes one, puts back what was removed, or chooses which stays up. It adds none: asking for a price or the weather does.",
    effect: "read-only",
    // It changes the screen, and "remove" twice takes two pages.
    annotations: { readOnly: false, idempotent: false },
    requiredPermissions: ["tools.invoke"],
    inputSchema: InputSchema,
    offered: ({ deviceId, forDeviceId }) => pages.has(forDeviceId ?? deviceId),
    handler: async ({ input, context, signal }) => {
      if (signal.aborted) throw new TaviError("CANCELLED", `${PAGES_TOOL_ID} was cancelled`);
      const parsed = InputSchema.safeParse(input);
      if (!parsed.success) throw new TaviError("INVALID_INPUT", `${PAGES_TOOL_ID}: ${zodIssues(parsed.error, "input").join("; ")}`);
      const said = await pages.saidIn(context, commandOf(parsed.data));
      if (said === undefined) throw new TaviError("NOT_FOUND", "only the chat of a device whose screen has pages can change them");
      return said;
    },
  });
}
