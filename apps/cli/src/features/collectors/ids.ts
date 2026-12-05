/**
 * `@tavi/plugin-collectors`' id, spelled here so the catalog and composition can name the plugin without loading
 * it: `features/collectors/host.ts` alone imports the package, and it is reached by `import()` while the plugin is
 * enabled. `test/collectors/collectors-plugin.test.ts` holds it to the plugin's own.
 */
export const COLLECTORS_PLUGIN_ID = "tavi.collectors";
