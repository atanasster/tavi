import type { DeviceInputResult, DisplayCapabilities, DisplayFrame, DisplayInput, DisplayTrust } from "@tavi/contracts";

import type { DisplayAttach, HeldSink } from "./display-hub.js";
import type { InputScreen } from "./display-input.js";

/**
 * Plugins' screens (`provides: ["display"]`): each installed while its plugin runs, and attached to the owner's
 * display hub as `plugin:<id>` once the owner holds one. A plugin's screen is away from the device: `readonly`, unless
 * its manifest asks for input, when it is trusted as a paired screen is (wake, stop, answer a question; never an
 * approval). Installed before the hub is bound, a screen waits; withdrawn, it is let go.
 */
export interface PluginScreen {
  readonly pluginId: string;
  readonly capabilities: DisplayCapabilities;
  /** The manifest asks for input, and the person approved the version that asks. */
  readonly input: boolean;
  /** Each frame it may show. A throw lets it go. */
  frame(frame: DisplayFrame): void;
  /** It was let go. */
  closed(): void;
}

/** Where plugins' screens go: the owner's display hub, and its one gate for what a person does on a screen. */
export interface PluginScreenHost {
  attach(sink: HeldSink): DisplayAttach;
  input(screen: InputScreen, input: DisplayInput): Promise<DeviceInputResult>;
  /** Told why a screen could not be attached. */
  onRefused?(pluginId: string, reason: string): void;
}

export interface PluginScreens {
  /** Installs a plugin's screen, attached now if the hub is bound; answers its input (refused while unattached) and its withdrawal. */
  install(screen: PluginScreen): {
    readonly id: string;
    readonly input?: (input: DisplayInput) => Promise<DeviceInputResult>;
    readonly withdraw: () => void;
  };
  /** The owner holds a hub: every screen installed is attached to it, and each installed after. Answers the unbind. */
  bind(host: PluginScreenHost): () => void;
}

export const pluginScreenId = (pluginId: string): string => `plugin:${pluginId}`;

/** A plugin's screen never shows an approval, whatever it declared. */
export function pluginScreenCapabilities(capabilities: DisplayCapabilities): DisplayCapabilities {
  return { ...capabilities, catalog: capabilities.catalog.filter((entry) => entry !== "card.approval") };
}

export function createPluginScreens(): PluginScreens {
  const installed = new Map<string, { readonly screen: PluginScreen; detach?: (() => void) | undefined }>();
  let host: PluginScreenHost | undefined;

  const trustOf = (screen: PluginScreen): DisplayTrust => (screen.input ? "paired" : "readonly");
  const attach = (entry: { readonly screen: PluginScreen; detach?: (() => void) | undefined }, to: PluginScreenHost) => {
    const { screen } = entry;
    const sink: HeldSink = {
      id: pluginScreenId(screen.pluginId),
      trust: trustOf(screen),
      capabilities: pluginScreenCapabilities(screen.capabilities),
      send: (frame) => screen.frame(frame),
      close: () => {
        entry.detach = undefined;
        screen.closed();
      },
    };
    const attached = to.attach(sink);
    if (attached.ok) entry.detach = attached.detach;
    else to.onRefused?.(screen.pluginId, attached.reason);
  };

  return {
    install(screen) {
      const id = pluginScreenId(screen.pluginId);
      installed.get(screen.pluginId)?.detach?.();
      const entry: { readonly screen: PluginScreen; detach?: (() => void) | undefined } = { screen };
      installed.set(screen.pluginId, entry);
      if (host !== undefined) attach(entry, host);
      return {
        id,
        ...(screen.input
          ? {
              input: async (input: DisplayInput): Promise<DeviceInputResult> => {
                // Nothing it shows is the owner's until it is attached: there is nothing yet to answer.
                if (host === undefined || entry.detach === undefined || installed.get(screen.pluginId) !== entry)
                  return { accepted: false, reason: "stale" };
                return await host.input({ id, trust: trustOf(screen) }, input);
              },
            }
          : {}),
        withdraw: () => {
          if (installed.get(screen.pluginId) !== entry) return;
          installed.delete(screen.pluginId);
          entry.detach?.();
        },
      };
    },
    bind(bound) {
      host = bound;
      for (const entry of installed.values()) if (entry.detach === undefined) attach(entry, bound);
      return () => {
        if (host !== bound) return;
        host = undefined;
        for (const entry of installed.values()) entry.detach?.();
      };
    },
  };
}
