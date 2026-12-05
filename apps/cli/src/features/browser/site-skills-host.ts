import type { SiteSkillRegistryPort } from "@tavi/contracts";
import { SITE_SKILLS, SITE_SKILLS_PLUGIN_ID } from "@tavi/plugin-site-skills";

/**
 * Where the owner puts the built-in site skills (`tavi.siteskills`) in the
 * registry the browser tools read. This module alone names
 * `@tavi/plugin-site-skills`, and the plugin's start reaches it by `import()`;
 * the function returned takes them out again.
 */
export function addBuiltinSiteSkills(registry: SiteSkillRegistryPort): () => void {
  return registry.add(SITE_SKILLS_PLUGIN_ID, SITE_SKILLS);
}
