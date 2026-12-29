import { TaviError } from "@tavi/contracts";

/** The plugin slug each preset is added under (`mcp.<slug>`); another account of it takes the next free one (`todoist2` …). */
export const PRESET_SLUGS: Readonly<Record<string, string>> = {
  "google-maps": "gmaps",
  homeassistant: "homeassistant",
  todoist: "todoist",
  "todoist-token": "todoist",
  linear: "linear",
  notion: "notion",
  sentry: "sentry",
  stripe: "stripe",
  figma: "figma",
};

export function nextSlug(base: string, taken: ReadonlySet<string>): string {
  const stem =
    base
      .replace(/[^a-z0-9]/g, "")
      .replace(/^[^a-z]+/, "")
      .slice(0, 16) || "app";
  if (!taken.has(`mcp.${stem}`)) return stem;
  for (let n = 2; n < 1000; n += 1) {
    const slug = `${stem}${String(n)}`;
    if (!taken.has(`mcp.${slug}`)) return slug;
  }
  throw new TaviError("CONFLICT", `no free server name for ${stem}`);
}
