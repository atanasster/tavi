import type { ModelRequest } from "@tavi/contracts";
import { describe, expect, it, vi } from "vitest";

import { buildDoctorDocument } from "../../src/features/doctor/reports.js";
import { EXIT } from "../../src/main.js";
import { missingPackHarness, notInstalledHint } from "../support/missing-pack-harness.js";
import { compose, ROUTED, routerRows, run, scope, seeded as fixtureSeeded } from "./router-fixtures.js";

/**
 * An install without the `router` pack: the resolver and the importer are faked to "missing" for
 * `@tavi/plugin-router` (it is really there, so a provider the owner bound would show). `tavi plugins` lists
 * `tavi.router` as not installed and refuses to enable it with how to install it, `tavi router` refuses to select it
 * the same way and reports it not installed, and an owner composes no provider and runs every chat on its own model,
 * with routing configured.
 */

vi.mock("../../src/shared/optional-import.js", async (importOriginal) =>
  (await import("../support/missing-pack.js")).fakeOptionalImport(await importOriginal()),
);

const HINT = notInstalledHint("tavi.router");

const pack = missingPackHarness({ prefix: "tavi-router-missing-", missing: ["@tavi/plugin-router"] });
const { directories, cleanup, tavi } = pack;

describe("tavi.router without the router pack", () => {
  it("is listed as not installed, and enabling it is refused with how to install it", async () => {
    const at = ["--data-dir", directories.create()];
    await pack.expectNotInstalled("tavi.router", at);
  });

  it("is reported not installed by tavi router, and selecting it is refused with how to install it", async () => {
    const at = ["--data-dir", directories.create()];
    const status = await tavi(["router", "status", ...at]);
    expect(status.code, status.stderr).toBe(EXIT.ok);
    expect(JSON.parse(status.stdout)).toMatchObject({ provider: { id: "tavi.router", state: "not-installed" } });

    const selected = await tavi(["router", "set-provider", "tavi.router", "--revision", "0", ...at]);
    expect(selected.code).toBe(EXIT.unavailable);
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
