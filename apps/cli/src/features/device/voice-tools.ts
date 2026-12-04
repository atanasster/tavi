import { DEFAULT_VOICE_CORE, type WorkspaceSettings } from "@tavi/contracts";

/**
 * What a device has attached to its owner adds to a spoken chat's tools:
 * `camera.look` while a sidecar watches the camera, `motion.stop` while an
 * actuator controller is configured, `display.show` and `display.ask` (each
 * offered only while a screen that can show it is attached). Kept by the owner's tool registry, which
 * the workflow and the device endpoint share; set once the endpoint opens.
 */
const attachedOf = new WeakMap<object, () => readonly string[]>();

/** Says which device tools are attached now, for the owner whose tools are `registry`. */
export function setAttachedDeviceTools(registry: object, attached: () => readonly string[]): void {
  attachedOf.set(registry, attached);
}

/**
 * `tools.voiceCore` as a spoken chat is offered it: the workspace's own list
 * when it has one, which is never widened; else the default, with the tools
 * of what is attached now.
 */
export function effectiveVoiceCore(settings: WorkspaceSettings, registry: object): readonly string[] {
  if (settings.voiceCore !== undefined) return settings.voiceCore;
  const attached = attachedOf.get(registry)?.() ?? [];
  return [...DEFAULT_VOICE_CORE, ...attached.filter((id) => !DEFAULT_VOICE_CORE.includes(id))];
}
