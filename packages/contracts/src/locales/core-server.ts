import { createTranslator, DEFAULT_LOCALE, type Locale } from "../i18n.js";
import type { CORE_BG } from "./core-bg.js";
import type { CoreT } from "./core.js";
import { CORE_EN } from "./core-en.js";

/**
 * The `core` words for the owner and the terminal, a language loaded only once
 * something in the process speaks it: English always; another language when a
 * workspace's settings name it, a device hears it, or the terminal is set to it
 * (`loadCoreLocale`). Until it is loaded a language reads as English, key by
 * key, as a missing word always does. The canvas never imports this; it loads
 * Bulgarian's catalogue only when Bulgarian is chosen.
 */

type CoreCatalogue = typeof CORE_EN | typeof CORE_BG;

const loaders: { readonly [L in Exclude<Locale, "en">]: () => Promise<CoreCatalogue> } = {
  bg: async () => (await import("./core-bg.js")).CORE_BG,
};

const loaded: { [L in Locale]?: CoreCatalogue } = { en: CORE_EN };
const loading = new Map<Locale, Promise<void>>();

/** Loads `locale`'s catalogue, once; later calls answer at once. */
export function loadCoreLocale(locale: Locale): Promise<void> {
  if (locale === "en" || loaded[locale] !== undefined) return Promise.resolve();
  const pending = loading.get(locale);
  if (pending !== undefined) return pending;
  const load = loaders[locale]().then(
    (catalogue) => {
      loaded[locale] = catalogue;
    },
    (error: unknown) => {
      // A later call tries again.
      loading.delete(locale);
      throw error;
    },
  );
  loading.set(locale, load);
  return load;
}

/** `loadCoreLocale` for each of `locales`. */
export async function loadCoreLocales(locales: Iterable<Locale>): Promise<void> {
  await Promise.all([...new Set(locales)].map(loadCoreLocale));
}

/** Whether `locale`'s catalogue is loaded. */
export function coreLocaleLoaded(locale: Locale): boolean {
  return loaded[locale] !== undefined;
}

/**
 * The `core` words in `locale`: English for a language not yet loaded, whose load this starts, so a language that
 * reached a speaker some other way than those `loadCoreLocale` is called for is said from its next words on.
 */
export function coreIn(locale: Locale = DEFAULT_LOCALE): CoreT {
  if (loaded[locale] === undefined) void loadCoreLocale(locale).catch(() => undefined);
  return createTranslator(loaded as { en: typeof CORE_EN; bg?: typeof CORE_BG }, locale);
}
