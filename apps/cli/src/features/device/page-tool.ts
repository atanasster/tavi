import { TaviError, zodIssues } from "@tavi/contracts";
import type { ToolRegistry } from "@tavi/runtime";
import { z } from "zod";

import { type PageCommand, thingIn } from "./page-words.js";
import { OWN_DEVICE } from "./holder.js";
import type { PagesOwner } from "./pages.js";

/** The tool that changes the pages on a device's screen, for what a person says in words of their own. */
export const PAGES_TOOL_ID = "screen.pages";

const InputSchema = z.strictObject({
  do: z
    .enum(["remove", "put back", "keep", "clock", "new page", "call it"])
    .describe(
      '"remove": take a page off; "put back": bring back what was removed last; "keep": this page stays up when nobody uses the device; "clock": the clock does that again; "new page": what is asked for next has a page of its own; "call it": gives the page that is on the screen now a name',
    ),
  name: z
    .string()
    .trim()
    .min(1)
    .max(40)
    .optional()
    .describe(
      'What is on the page, or what the page is called: "Bitcoin". Left out, it is the page that is on the screen now. For "call it", the name to give',
    ),
});

export interface PageToolDependencies {
  readonly pages: Pick<PagesOwner, "has" | "saidIn">;
}

const commandOf = ({ do: what, name }: z.infer<typeof InputSchema>): PageCommand => {
  if (what === "new page") return { do: "new" };
  if (what === "call it") {
    if (name === undefined) throw new TaviError("INVALID_INPUT", `${PAGES_TOOL_ID}: a page is called by a name: say which`);
    return { do: "name", name };
  }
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
      "Changes the pages on this device's own screen, which show the prices and the weather that were asked for: removes one, puts back what was removed, names one, or chooses which stays up. It adds nothing to them: asking for a price or the weather does.",
    effect: "read-only",
    // It changes the screen, and "remove" twice takes two pages.
    annotations: { readOnly: false, idempotent: false },
    requiredPermissions: ["tools.invoke"],
    inputSchema: InputSchema,
    offered: ({ deviceId, forDeviceId, task }) =>
      pages.has(forDeviceId ?? deviceId ?? (task?.chatKind === "home" ? OWN_DEVICE : undefined)),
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
