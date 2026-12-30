import { TOOL_PROFILES, type ToolProfile } from "@tavi/contracts";

/**
 * The tool profile an owner runs every workspace under, over its `tools.profile`: `--tool-profile`, else
 * `TAVI_TOOL_PROFILE`, else `voice` under the device profile. Undefined leaves each workspace its own.
 */
export function toolProfileOverrideOf(options: {
  readonly toolProfile?: ToolProfile | undefined;
  readonly deviceProfile: boolean;
}): ToolProfile | undefined {
  const raw = process.env["TAVI_TOOL_PROFILE"]?.trim();
  return options.toolProfile ?? TOOL_PROFILES.find((profile) => profile === raw) ?? (options.deviceProfile ? "voice" : undefined);
}
