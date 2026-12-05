/**
 * Packages that may be absent beside Tavi: an add-on, or a built-in plugin's own package left out of a smaller
 * install. Node gives a missing package and a package that is there but misses one of its own dependencies the same
 * code (`ERR_MODULE_NOT_FOUND`) and no `url`, so the message, which names the package it could not find, is the
 * only way to tell them apart. Only the first is "not installed"; the second is a broken install, the owner's to see.
 */

/** Imports a module by specifier; a test passes its own. */
export type Importer = (specifier: string) => Promise<unknown>;

/** Resolves a bare specifier to a URL, throwing as `import.meta.resolve` does; a test passes its own. */
export type Resolver = (specifier: string) => string;

const nativeImport: Importer = async (specifier) => await import(specifier);
const nativeResolve: Resolver = (specifier) => import.meta.resolve(specifier);

/** Whether `error` is Node's answer for `packageName` itself not being installed, not for something it imports. */
export function isMissingPackage(error: unknown, packageName: string): boolean {
  const failure = error as { readonly code?: unknown; readonly message?: unknown } | null;
  return (
    failure?.code === "ERR_MODULE_NOT_FOUND" &&
    typeof failure.message === "string" &&
    failure.message.includes(`Cannot find package '${packageName}'`)
  );
}

/**
 * The module `specifier` names (`packageName` or one of its subpaths), or `undefined` when `packageName` is not
 * installed. Any other failure, a package missing inside it included, is thrown. A caller that wants the bundler and
 * the type checker to see the specifier passes `() => import("<it>")` as `importer`. A module of Tavi's own that
 * imports a pack's packages statically (a CLI chunk) is imported the same way, naming every one of them: it is
 * `undefined` when any of them is not installed.
 */
export async function optionalImport<T>(
  specifier: string,
  packageName: string | readonly string[],
  importer: Importer = nativeImport,
): Promise<T | undefined> {
  try {
    return (await importer(specifier)) as T;
  } catch (error) {
    const names: readonly string[] = typeof packageName === "string" ? [packageName] : packageName;
    if (names.some((name) => isMissingPackage(error, name))) return undefined;
    throw error;
  }
}

/**
 * Whether `packageName` resolves from here, without importing it. A package whose `exports` has no `.` entry is
 * there all the same: only Node's "cannot find package" for this very name means it is not installed.
 */
export function packInstalled(packageName: string, resolve: Resolver = nativeResolve): boolean {
  try {
    resolve(packageName);
    return true;
  } catch (error) {
    return !isMissingPackage(error, packageName);
  }
}
