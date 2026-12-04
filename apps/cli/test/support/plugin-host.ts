import type { PluginDefinition } from "@tavi/contracts";
import {
  FetchFactoriesService,
  LoggerService,
  ModelFactoriesService,
  ProviderFactoryRegistry,
  SearchFactoriesService,
  ToolRegistry,
} from "@tavi/runtime";

import { type ExternalDisplayHost, type ExternalPluginLog, loadExternalPlugins } from "../../src/features/plugins/external.js";

/** A plugin log that drops everything. */
export const silentLog: ExternalPluginLog = { info: () => undefined, warn: () => undefined, error: () => undefined };

/**
 * The `test.foundation` plugin a test's `PluginHost` starts external plugins on: `log` as the logger service and
 * the empty search, fetch and model factory registries the real composition provides. Pass it first, then the
 * loaded plugins' definitions.
 */
export function foundationPlugin(log: ExternalPluginLog = silentLog): PluginDefinition {
  return {
    id: "test.foundation",
    version: "1.0.0",
    provides: [LoggerService, SearchFactoriesService, FetchFactoriesService, ModelFactoriesService],
    requires: [],
    start: () => ({
      [LoggerService.id]: log,
      [SearchFactoriesService.id]: new ProviderFactoryRegistry(),
      [FetchFactoriesService.id]: new ProviderFactoryRegistry(),
      [ModelFactoriesService.id]: new ProviderFactoryRegistry(),
    }),
  };
}

/**
 * `loadExternalPlugins` for plugins that drive a screen: `entries` loaded on a fresh tool registry, with `display`
 * as the screen host and no other host.
 */
export async function loadScreenPlugins(
  entries: Parameters<typeof loadExternalPlugins>[0],
  log: ExternalPluginLog,
  display: ExternalDisplayHost,
): ReturnType<typeof loadExternalPlugins> {
  return await loadExternalPlugins(
    entries,
    new ToolRegistry(),
    log,
    async () => null,
    { bind: () => async () => {} },
    // activate, shutdown, channels, hooks, ui, heartbeat, memory, isolation, household, findings, ideas, onboarding, templates, language
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    display,
  );
}
