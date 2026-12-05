import { SUPPORTED_LOCALES } from "@tavi/contracts/i18n";
import { loadCoreLocales } from "@tavi/contracts/locales/core-server";

/**
 * Every test file starts with every language's `core` words loaded, as a test that says something in Bulgarian
 * expects. The owner loads a language only once something speaks it: that is held by the device owner's serve-path
 * acceptance test (a built owner, an English workspace, no Bulgarian catalogue loaded) and by
 * `apps/cli/test/server/locale-load.test.ts`, which starts from a fresh module.
 */
await loadCoreLocales(SUPPORTED_LOCALES);
