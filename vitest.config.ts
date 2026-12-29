import { existsSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { configDefaults, defineConfig, type Plugin, type TestProjectInlineConfiguration, type ViteUserConfig } from "vitest/config";

/**
 * Vitest configuration for the whole repository: the shared settings, and one project per
 * workspace with a `test` script plus the repository-wide `tests/` project.
 *
 * A plain `vitest run` here runs only the repository-wide project; `--project <package name>`
 * (or a wildcard such as `'@tavi/*'`) picks workspaces. Each workspace's own `vitest.config.ts`
 * is `workspaceConfig(import.meta.dirname)`, so `vitest run` in its folder (what turbo's `test`
 * task does) runs that workspace's project alone.
 */

const repoRoot = fileURLToPath(new URL(".", import.meta.url));

/** The `pnpm-workspace.yaml` package folders. */
const WORKSPACE_PARENTS = ["apps", "packages", "packages/builtin", "packages/external"];

/**
 * Suites that drive a real browser, sandbox, worker process or remote site. They need host
 * setup the default run does not assume, so they run only with `TAVI_REAL_TESTS=1`
 * (`pnpm test:real`, and the sandbox matrix).
 */
const REAL_SUITES = ["**/*.real.test.ts", "**/*.live.test.ts", "**/*.soak.test.ts"];

/**
 * The how-to guides' walks (`tests/guides/`): each drives a real owner, canvas and model through a
 * guide's steps and retakes its pictures, so they run only on purpose, with `TAVI_GUIDE_TESTS=1`
 * (`pnpm test:guides`).
 */
const GUIDE_WALKS = ["**/*.guide.test.ts"];

/** The installed Tavi the tests' `@tavi/*` imports resolve from (`installedTavi`), when set. */
const installRoot = process.env["TAVI_TEST_INSTALL_ROOT"] || undefined;

/** The id a package the install lacks resolves to: a module that fails as Node's import of it would. */
const NOT_INSTALLED = "\0tavi-not-installed:";

/**
 * With `TAVI_TEST_INSTALL_ROOT` set to an installed Tavi's app folder (the one holding its `node_modules`), every
 * `@tavi/*` package a test reaches resolves from that install, its built `dist` as shipped, never the workspace's
 * copy. One the install lacks fails when it is imported as Node fails it (`ERR_MODULE_NOT_FOUND`, "Cannot find
 * package"), so code that imports a pack's package only when it is there works as in the install, and code that
 * needs it fails. The release test runs the device tests this way on a core-only install. Test support is the
 * exception: it ships in no pack. The module cache is off while it is set: a cached transform holds the paths its
 * imports resolved to, which another install, or this one after a pack is added or removed, does not have.
 */
function installedTavi(installRoot: string): Plugin {
  const importer = join(installRoot, "package.json");
  return {
    name: "tavi-installed-tree",
    enforce: "pre",
    async resolveId(id, _from, options) {
      if (!id.startsWith("@tavi/") || id.startsWith("@tavi/test-support")) return null;
      const resolved = await this.resolve(id, importer, { ...options, skipSelf: true });
      return resolved ?? `${NOT_INSTALLED}${id}`;
    },
    load(id) {
      if (!id.startsWith(NOT_INSTALLED)) return null;
      const specifier = id.slice(NOT_INSTALLED.length);
      const name = specifier.split("/").slice(0, 2).join("/");
      const message = `Cannot find package '${name}' imported from ${installRoot}`;
      return `const error = new Error(${JSON.stringify(message)}); error.code = "ERR_MODULE_NOT_FOUND"; throw error;`;
    },
  };
}

type ProjectTestOptions = NonNullable<TestProjectInlineConfiguration["test"]>;

/** What a workspace's project changes from the shared settings. */
const PROJECT_OVERRIDES: Record<string, ProjectTestOptions> = {
  // The hook timeout covers an owner's shutdown (a 5 s drain, then a 5 s disposal deadline) after a test.
  "@tavi/cli": { hookTimeout: 30_000 },
  // The hook timeout covers fetching every lazy page up front, which takes over 10 s on a loaded Windows runner.
  "@tavi/canvas": { include: ["test/**/*.test.ts", "test/**/*.test.tsx"], hookTimeout: 30_000 },
  // The plugin's source reads its skills dictionary from the package's own git-ignored `assets/`: copied from
  // jobs-kit's export before every run, however the tests are started.
  "@tavi/plugin-jobs": { globalSetup: [join(repoRoot, "packages/external/jobs/scripts/dictionary.mjs")] },
};

interface Workspace {
  readonly name: string;
  readonly dir: string;
}

function readWorkspace(dir: string): Workspace | undefined {
  const manifestPath = join(dir, "package.json");
  if (!existsSync(manifestPath)) return undefined;
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as { name?: string; scripts?: Record<string, string> };
  return manifest.name && manifest.scripts?.["test"] ? { name: manifest.name, dir } : undefined;
}

/** Every workspace with a `test` script. */
function workspaces(): Workspace[] {
  return WORKSPACE_PARENTS.flatMap((parent) =>
    readdirSync(join(repoRoot, parent), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => readWorkspace(join(repoRoot, parent, entry.name)))
      .filter((workspace): workspace is Workspace => workspace !== undefined),
  );
}

/**
 * A workspace's own module cache. Turbo runs every workspace's Vitest at once: a cache shared at the
 * repository root is cleared by one process while another fills it (`ENOTEMPTY ... .vitest-cache`
 * at startup).
 */
function moduleCachePath(dir: string): string {
  return join(dir, "node_modules", ".vitest-cache");
}

function workspaceProject({ name, dir }: Workspace): TestProjectInlineConfiguration {
  return {
    extends: true,
    test: {
      name,
      root: dir,
      fsModuleCache: installRoot === undefined,
      fsModuleCachePath: moduleCachePath(dir),
      ...PROJECT_OVERRIDES[name],
    },
  };
}

const REPOSITORY_PROJECT = (readWorkspace(repoRoot) as Workspace).name;

function sharedConfig(projects: TestProjectInlineConfiguration[], project?: string, cacheDir = repoRoot): ViteUserConfig {
  return defineConfig({
    test: {
      passWithNoTests: true,
      include: ["test/**/*.test.ts", "tests/**/*.test.ts"],
      exclude: [
        ...configDefaults.exclude,
        ...(process.env["TAVI_REAL_TESTS"] === "1" ? [] : REAL_SUITES),
        ...(process.env["TAVI_GUIDE_TESTS"] === "1" ? [] : GUIDE_WALKS),
      ],
      // A command run with no --data-dir resolves the per-user default: under test that is a
      // scratch directory, never the developer's own data (XDG_DATA_HOME wins on every platform).
      // A TAVI_DATA_DIR in the developer's shell is blanked too (an empty one falls through).
      // No test puts a key in the developer's OS keychain: a new data directory's credential key
      // stays out of it (tests that exercise the keychain inject an in-memory one).
      env: { TAVI_DATA_DIR: "", XDG_DATA_HOME: join(tmpdir(), "tavi-test-data-home"), TAVI_CREDENTIAL_KEYCHAIN: "off" },
      fsModuleCache: installRoot === undefined,
      fsModuleCachePath: moduleCachePath(cacheDir),
      // Every language's words loaded before each test file (the owner loads them only as they are spoken).
      setupFiles: [join(repoRoot, "packages/test-support/src/setup-locales.ts")],
      // Tests that take well under a second alone take several times that while turbo runs every
      // workspace's suite at once (CLI integration tests, FFmpeg, real Chromium, React views, the
      // database worker), and Vitest's 5 s default cut them off mid-run. One cut-off view test also
      // leaves its `act()` running into the next, failing the rest of its file.
      testTimeout: 30_000,
      // Native database handles and timing assertions prefer a single worker.
      pool: "forks",
      fileParallelism: false,
      // Measured only with --coverage (`pnpm test:coverage`, which runs each workspace's project and sums them).
      // Report-only for now; a child process a test starts (plugin workers, confined helpers) is not counted.
      coverage: {
        provider: "v8",
        include: ["src/**/*.{ts,tsx}"],
        exclude: ["src/**/*.d.ts"],
        reporter: ["text-summary", "json-summary", "html"],
      },
      projects,
      ...(project === undefined ? {} : { project }),
    },
    plugins: installRoot === undefined ? [] : [installedTavi(installRoot)],
    // Workspace packages resolve to their sources rather than to `dist/`.
    resolve: {
      conditions: ["development", "import", "node", "default"],
    },
  });
}

/** The configuration a workspace's own `vitest.config.ts` exports: its project alone. */
export function workspaceConfig(dir: string): ViteUserConfig {
  const workspace = readWorkspace(dir);
  if (!workspace) throw new Error(`${relative(repoRoot, dir)} is not a workspace with a test script`);
  return sharedConfig([workspaceProject(workspace)], undefined, dir);
}

export default sharedConfig(
  [{ extends: true, test: { name: REPOSITORY_PROJECT, root: repoRoot } }, ...workspaces().map(workspaceProject)],
  REPOSITORY_PROJECT,
);
