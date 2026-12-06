/**
 * Loaded with `--import` by `scripts/capability-ledger.mjs` (through the profiler's `--env NODE_OPTIONS=…`): makes the
 * packages named in `$TAVI_PROFILE_MISSING_PACKAGES` (comma-separated) unresolvable, with the error Node gives for a
 * package that is not installed (`ERR_MODULE_NOT_FOUND`, "Cannot find package '<name>'"). The owner then runs as an
 * install without that pack does, so a capability no plugin turns off (an add-on, the MCP client) can be measured on
 * and off without touching the installed tree. Registered on every thread, so a plugin worker sees the same.
 *
 * The hook is registered whenever the variable is set, even empty, so the ledger's "on" side pays the same hook as its
 * "off" side and the difference is the packages alone. Each name it refuses is appended, one a line, to
 * `$TAVI_PROFILE_MISSING_LOG` when that is set, so the ledger can tell a capability that costs nothing from one whose
 * packages were never asked for.
 */
import { appendFileSync } from "node:fs";
import { registerHooks } from "node:module";

const listed = process.env.TAVI_PROFILE_MISSING_PACKAGES;
const log = process.env.TAVI_PROFILE_MISSING_LOG;
const missing = new Set(
  (listed ?? "")
    .split(",")
    .map((name) => name.trim())
    .filter(Boolean),
);

/** The package a bare specifier names (`@scope/name` or `name`), or undefined for a relative, absolute or URL one. */
function packageOf(specifier) {
  if (/^(?:[./]|[a-z][a-z0-9+.-]*:)/i.test(specifier)) return undefined;
  const parts = specifier.split("/");
  return specifier.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
}

if (listed !== undefined) {
  registerHooks({
    resolve(specifier, context, next) {
      const name = packageOf(specifier);
      if (name !== undefined && missing.has(name)) {
        if (log !== undefined && log !== "") {
          try {
            appendFileSync(log, `${name}\n`);
          } catch {
            // The log is the ledger's check, not the owner's: a failure to write it never changes what the owner sees.
          }
        }
        const error = new Error(`Cannot find package '${name}' imported from ${context.parentURL ?? "the entry point"}`);
        error.code = "ERR_MODULE_NOT_FOUND";
        throw error;
      }
      return next(specifier, context);
    },
  });
}
