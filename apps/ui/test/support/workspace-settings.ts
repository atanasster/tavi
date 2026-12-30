import { DEFAULT_BROWSER_NO_THUMBNAIL_HOSTS, parseNoThumbnailHosts, type WorkspaceSettingsAnswer } from "@tavi/contracts";

import type { SettingsClient } from "../../src/lib/ipc.js";

type Settings = WorkspaceSettingsAnswer["settings"];

/** What the owner has in effect for `settings`. */
const effectiveOf = (settings: Settings): WorkspaceSettingsAnswer["effective"] => ({
  timezone: "UTC",
  activitySummaries: settings.activitySummaries !== false,
  skillSuggestions: settings.skillSuggestions !== false,
  toolDeferral: settings.toolDeferral ?? "auto",
  ollamaThinking: settings.ollamaThinking === true,
  tasksHome: settings.tasksHome ?? "tavi",
  browserNoThumbnailHosts: [...(settings.browserNoThumbnailHosts ?? DEFAULT_BROWSER_NO_THUMBNAIL_HOSTS)],
  travelFlightSearch: settings.travelFlightSearch !== false,
  travelGoogleFlights: settings.travelGoogleFlights !== false,
  videoEnabled: settings.videoEnabled !== false,
  ...(settings.videoKeepDays === undefined ? {} : { videoKeepDays: settings.videoKeepDays }),
});

/** A value as a page sends it, as the owner keeps it. */
function kept(key: string, value: string): unknown {
  if (key === "videoKeepDays") return Number(value);
  if (key === "toolDeferral" || key === "tasksHome") return value;
  if (key === "activitySummaryModel") {
    const [connectionId = "", ...model] = value.split("/");
    return { connectionId, model: model.join("/") };
  }
  if (key === "browserNoThumbnailHosts") {
    const parsed = parseNoThumbnailHosts(value);
    return "hosts" in parsed ? [...parsed.hosts] : undefined;
  }
  return value !== "off";
}

/**
 * An owner that keeps the workspace's settings and the references of stored keys, never a value. What it was asked to
 * change is in `writes`. `answer` answers anything else, by command and action; what it leaves is never answered.
 */
export function settingsOwner(
  initial: Settings = {},
  {
    older = false,
    disabledPlugins,
    refuse,
    answer: others = () => undefined,
  }: {
    /** It answers for the time zone alone. */
    readonly older?: boolean;
    readonly disabledPlugins?: string[];
    /** Refuses every change of a setting, with these words. */
    readonly refuse?: string;
    readonly answer?: (command: string, body: Record<string, unknown>) => unknown;
  } = {},
): { readonly client: SettingsClient; readonly writes: Record<string, unknown>[] } {
  const holding = (settings: Settings, revision: number): WorkspaceSettingsAnswer => ({
    workspaceId: "default",
    revision,
    settings,
    effective: older ? { timezone: "UTC" } : effectiveOf(settings),
    hostTimezone: "UTC",
    ...(disabledPlugins === undefined ? {} : { disabledPlugins }),
  });
  let now = holding(initial, 1);
  const writes: Record<string, unknown>[] = [];
  const stored = new Set<string>();
  const answered = (command: string, body: Record<string, unknown>): unknown => {
    const action = body["action"];
    if (command === "workspace-settings") {
      if (action === "get") return now;
      writes.push(body);
      const { [body["key"] as keyof Settings]: _before, ...rest } = now.settings;
      const key = String(body["key"]);
      now = holding({ ...rest, ...(action === "set" ? { [key]: kept(key, String(body["value"])) } : {}) } as Settings, now.revision + 1);
      return now;
    }
    if (command === "credentials") {
      if (action === "list") return { credentials: [...stored], unusable: [] };
      writes.push({ command, ...body });
      if (action === "set") stored.add(String(body["reference"]));
      else stored.delete(String(body["reference"]));
      return {};
    }
    return others(command, body);
  };
  const client: SettingsClient = {
    request: (command, payload) => {
      const body = payload as Record<string, unknown>;
      if (refuse !== undefined && command === "workspace-settings" && body["action"] !== "get")
        return Promise.resolve({ ok: false, error: { code: "CONFLICT", message: refuse } } as never);
      const result = answered(command, body);
      return result === undefined ? new Promise<never>(() => undefined) : Promise.resolve({ ok: true, result } as never);
    },
  };
  return { client, writes };
}
