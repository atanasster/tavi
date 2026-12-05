import { describe, expect, it } from "vitest";

import { optionalImport, packInstalled } from "../../src/shared/optional-import.js";

/** Node's error for a bare specifier it cannot find, as `import()` and `import.meta.resolve` throw it. */
function notFound(packageName: string): Error {
  return Object.assign(new Error(`Cannot find package '${packageName}' imported from /app/dist/main.mjs`), {
    code: "ERR_MODULE_NOT_FOUND",
  });
}

describe("optionalImport", () => {
  it("answers the module when the package is there", async () => {
    const module = { ocrAssets: () => "assets" };
    await expect(optionalImport("@tavi/pdf-ocr", "@tavi/pdf-ocr", async () => module)).resolves.toBe(module);
  });

  it("answers undefined when the package itself is not installed, for a subpath too", async () => {
    await expect(
      optionalImport("@tavi/plugin-pdf/host", "@tavi/plugin-pdf", () => Promise.reject(notFound("@tavi/plugin-pdf"))),
    ).resolves.toBe(undefined);
  });

  it("throws when a package inside the one asked for is missing: a broken install, not a missing one", async () => {
    const inner = notFound("zod");
    await expect(optionalImport("@tavi/plugin-pdf", "@tavi/plugin-pdf", () => Promise.reject(inner))).rejects.toBe(inner);
    // A name that merely starts with the asked-for one is another package.
    const longer = notFound("@tavi/plugin-pdf-extra");
    await expect(optionalImport("@tavi/plugin-pdf", "@tavi/plugin-pdf", () => Promise.reject(longer))).rejects.toBe(longer);
  });

  it("answers undefined for a chunk of Tavi's own when any package of the pack it imports is not installed", async () => {
    const chunk = "../tui/index.js";
    for (const missing of ["ink", "react"])
      await expect(optionalImport(chunk, ["ink", "react"], () => Promise.reject(notFound(missing)))).resolves.toBe(undefined);
    const inner = notFound("yoga-layout");
    await expect(optionalImport(chunk, ["ink", "react"], () => Promise.reject(inner))).rejects.toBe(inner);
  });

  it("throws any other failure", async () => {
    const syntax = new SyntaxError("Unexpected token");
    await expect(optionalImport("@tavi/plugin-pdf", "@tavi/plugin-pdf", () => Promise.reject(syntax))).rejects.toBe(syntax);
    const missingFile = Object.assign(new Error("Cannot find module '/app/node_modules/@tavi/plugin-pdf/dist/index.mjs'"), {
      code: "ERR_MODULE_NOT_FOUND",
    });
    await expect(optionalImport("@tavi/plugin-pdf", "@tavi/plugin-pdf", () => Promise.reject(missingFile))).rejects.toBe(missingFile);
  });

  it("imports for real without an importer: a missing package is undefined", async () => {
    await expect(optionalImport("@tavi/no-such-package-k1", "@tavi/no-such-package-k1")).resolves.toBe(undefined);
  });
});

describe("packInstalled", () => {
  it("is true when the package resolves, and when it resolves to no main entry of its own", () => {
    expect(packInstalled("@tavi/plugin-pdf", () => "file:///app/node_modules/@tavi/plugin-pdf/dist/index.mjs")).toBe(true);
    const noRoot = Object.assign(new Error('No "exports" main defined'), { code: "ERR_PACKAGE_PATH_NOT_EXPORTED" });
    expect(
      packInstalled("@tavi/plugin-gmail", () => {
        throw noRoot;
      }),
    ).toBe(true);
  });

  it("is false only for Node's cannot-find-package of that very name", () => {
    expect(
      packInstalled("@tavi/plugin-pdf", () => {
        throw notFound("@tavi/plugin-pdf");
      }),
    ).toBe(false);
    expect(
      packInstalled("@tavi/plugin-pdf", () => {
        throw notFound("zod");
      }),
    ).toBe(true);
  });

  it("resolves for real without a resolver", () => {
    expect(packInstalled("@tavi/contracts")).toBe(true);
    expect(packInstalled("@tavi/plugin-gmail")).toBe(true);
    expect(packInstalled("@tavi/no-such-package-k1")).toBe(false);
  });
});
