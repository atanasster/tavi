import { readFileSync } from "node:fs";
import { join } from "node:path";

import { type Page, root } from "../../scripts/docs/browser.mjs";

const AXE = join(root, "apps/ui/node_modules/axe-core/axe.min.js");

interface AxeViolation {
  readonly id: string;
  readonly impact: string | null;
  readonly help: string;
  readonly nodes: readonly { readonly target: readonly string[] }[];
}

/** An axe-core scan: serious and critical violations only (`rules` narrows it, e.g. to colour contrast). */
export async function axe(page: Page, rules?: readonly string[]): Promise<string[]> {
  // The canvas's CSP refuses an injected <script>, rightly; evaluating the source runs outside it.
  if (!(await page.evaluate("'axe' in window"))) await page.evaluate(readFileSync(AXE, "utf8"));
  const options = { resultTypes: ["violations"], ...(rules === undefined ? {} : { runOnly: { type: "rule", values: rules } }) };
  const violations = (await page.evaluate(
    `axe.run(document, ${JSON.stringify(options)}).then((result) => result.violations)`,
  )) as readonly AxeViolation[];
  return violations
    .filter((violation) => violation.impact === "serious" || violation.impact === "critical")
    .map(
      (violation) =>
        `${violation.id} (${violation.impact}): ${violation.help} — ${violation.nodes.length} element(s), first ${violation.nodes[0]?.target.join(" ") ?? "?"}`,
    );
}
