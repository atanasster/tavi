/**
 * `@tavi/plugin-site-skills`' id, spelled here so the catalog and composition can name the plugin without loading
 * it: `features/browser/site-skills-host.ts` alone imports the package, and it is reached by `import()` from the
 * plugin's start. `test/browser/site-notes.test.ts` holds it to the plugin's own.
 */
export const SITE_SKILLS_PLUGIN_ID = "tavi.siteskills";
