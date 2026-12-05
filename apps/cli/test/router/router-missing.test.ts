import type { ModelRequest } from "@tavi/contracts";
import { capture as captureIo, temporaryDirectories } from "@tavi/test-support";
import { afterEach, describe, expect, it, vi } from "vitest";

import { buildDoctorDocument } from "../../src/features/doctor/reports.js";
import { EXIT, main } from "../../src/main.js";
import { compose, ROUTED, routerRows, run, scope, seeded as fixtureSeeded } from "./router-fixtures.js";

/**
 * An install without the `router` pack: the resolver is faked to "missing" for `@tavi/plugin-router` (it is really
 * there, so a provider the owner bound would show). `tavi plugins` lists `tavi.router` as not installed and refuses to
 * enable it with how to install it, `tavi router` refuses to select it the same way and reports it not installed, and
 * an owner composes no provider and runs every chat on its own model, with routing configured.
 */

vi.mock("../../src/shared/optional-import.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/shared/optional-import.js")>();
  return {
    ...actual,
    packInstalled: (packageName: string) => packageName !== "@tavi/plugin-router" && actual.packInstalled(packageName),
  };
});

const HINT = "tavi.router is not installed. Install it with: tavi plugins install tavi.router";

const directories = temporaryDirectories({ prefix: "tavi-router-missing-" });
const cleanup: (() => unknown)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
  directories.cleanup();
});

/** One command in this process, its output read once it ends. */
const tavi = async (argv: readonly string[]) => {
  const out = captureIo();
  return { code: await main([...argv], { io: out.io }), stdout: out.out(), stderr: out.err() };
};

describe("tavi.router without the router pack", () => {
  it("is listed as not installed, and enabling it is refused with how to install it", async () => {
    const at = ["--data-dir", directories.create()];
    const listed = await tavi(["plugins", "list", ...at]);
    expect(listed.code, listed.stderr).toBe(EXIT.ok);
    expect(listed.stdout).toContain("tavi.router\tbuiltin\tnot installed\tbuilt-in");

    const enabled = await tavi(["plugins", "enable", "tavi.router", ...at]);
    expect(enabled.code).toBe(EXIT.usage);
    expect(enabled.stderr).toContain(HINT);
  });

  it("is reported not installed by tavi router, and selecting it is refused with how to install it", async () => {
    const at = ["--data-dir", directories.create()];
    const status = await tavi(["router", "status", ...at]);
    expect(status.code, status.stderr).toBe(EXIT.ok);
    expect(JSON.parse(status.stdout)).toMatchObject({ provider: { id: "tavi.router", state: "not-installed" } });

    const selected = await tavi(["router", "set-provider", "tavi.router", "--revision", "0", ...at]);
    expect(selected.code).toBe(EXIT.usage);
    expect(selected.stderr).toContain(HINT);
  });

  it("composes no provider in an owner, which runs a routed chat on its own model", async () => {
    const { directory, store } = await fixtureSeeded(cleanup);
    const routerFetch = vi.fn<typeof fetch>(async () => {
      throw new Error("no provider is composed without the router pack");
    });
    const requests: ModelRequest[] = [];
    const runtime = await compose(directory, store, routerFetch, requests);
    cleanup.push(() => runtime.close());
    expect(runtime.plugins.status("tavi.router").phase).toBe("not_composed");
    expect(runtime.routerProviders.get("tavi.router")).toBeUndefined();
    await runtime.routerRepository.configure(scope, ROUTED, 0);

    expect((await run(runtime, "task"))?.outcome.status).toBe("completed");
    expect(routerFetch).not.toHaveBeenCalled();
    expect(requests.at(-1)?.connectionId).toBe("main");
    expect(routerRows(store)).toMatchObject({ decisions: 0, routes: 0 });
    // The routing settings stay saved for when the pack is added.
    expect((await runtime.routerRepository.configuration(scope)).settings.enabled).toBe(true);
  });

  it("is said by doctor, with how to install it, while routing is on", async () => {
    const { directory, store } = await fixtureSeeded(cleanup);
    const runtime = await compose(directory, store, vi.fn<typeof fetch>(), []);
    cleanup.push(() => runtime.close());
    await runtime.routerRepository.configure(scope, ROUTED, 0);

    const doctor = (await buildDoctorDocument(runtime, { integrity: "skip" })) as unknown as {
      readonly routerProviders: readonly Record<string, unknown>[];
    };
    expect(doctor.routerProviders).toEqual([
      expect.objectContaining({ provider: "tavi.router", state: "not-installed", warning: `routing is on but ${HINT}` }),
    ]);
  });
});
