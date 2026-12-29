import { toolPatternMatches, type ConnectableApp, type NamedTools } from "@tavi/contracts";

/** What `apps` call the tools that `patterns` name: one tool by its title too, a whole app's (`mcp.calendar.*`) by the app. */
export function namedTools(apps: readonly ConnectableApp[], patterns: readonly string[]): NamedTools {
  const named: Record<string, NamedTools[string]> = {};
  for (const pattern of patterns) {
    // A rule for every app is no one app's, even while there is only one.
    if (pattern === "*" || pattern.startsWith("mcp.*")) continue;
    const among = apps.filter(({ tools }) => tools.some(({ toolId }) => toolPatternMatches(pattern, toolId)));
    const [app] = among;
    if (app === undefined || among.length > 1) continue;
    const title = app.tools.find(({ toolId }) => toolId === pattern)?.title;
    named[pattern] = title === undefined ? { app: app.name } : { app: app.name, title };
  }
  return named;
}
