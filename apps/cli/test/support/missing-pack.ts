import type * as OptionalImport from "../../src/shared/optional-import.js";

/**
 * A smaller install, faked: the packages in `missingPackages` are "not installed" to the resolver (`packInstalled`)
 * and the importer (`optionalImport`), though they are really there, so anything an owner composed from them would
 * show. A test mocks the module with it from a factory, which `vi.mock` hoists above the test's own imports:
 *
 *     vi.mock("../../src/shared/optional-import.js", async (importOriginal) =>
 *       (await import("../support/missing-pack.js")).fakeOptionalImport(await importOriginal()),
 *     );
 *
 * The factory's import and the test's static one are the same module, so the test changes what is missing through
 * `missingOnly`. This module imports nothing of the CLI's at run time, so the factory loads none of it early;
 * `missing-pack-harness.ts` holds the rest of a missing-pack test's setup.
 */

/** The packages faked as not installed. */
export const missingPackages = new Set<string>();

const resolutions = new Map<string, number>();

/** Makes exactly `packages` missing. */
export function missingOnly(packages: Iterable<string>): void {
  missingPackages.clear();
  for (const name of packages) missingPackages.add(name);
}

/** How often the resolver has been asked whether `packageName` is installed. */
export const resolvedCount = (packageName: string): number => resolutions.get(packageName) ?? 0;

/** The optional-import module with the missing packages faked away; the rest of it is `actual`. */
export function fakeOptionalImport(actual: typeof OptionalImport): typeof OptionalImport {
  return {
    ...actual,
    packInstalled: (packageName, resolve) => {
      resolutions.set(packageName, resolvedCount(packageName) + 1);
      return !missingPackages.has(packageName) && actual.packInstalled(packageName, resolve);
    },
    optionalImport: <T>(specifier: string, packageName: string | readonly string[], importer?: OptionalImport.Importer) =>
      [packageName].flat().some((name) => missingPackages.has(name))
        ? Promise.resolve<T | undefined>(undefined)
        : actual.optionalImport<T>(specifier, packageName, importer),
  };
}
