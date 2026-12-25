import { afterEach, describe, expect, it } from "vitest";

import { deviceName } from "../../../src/features/settings/device-name.js";
import { setLocale, translateNow } from "../../../src/lib/i18n.js";

afterEach(async () => await setLocale("en", { keep: false }));

describe("a device's name", () => {
  it("reads in the reader's language, whatever of it is known", async () => {
    const labels = ["Safari on iPhone", "Samsung Internet on Android", "Browser on Linux", "Browser", "Firefox"];
    expect(labels.map((label) => deviceName(translateNow, label))).toEqual(labels);
    await setLocale("bg", { keep: false });
    expect(labels.map((label) => deviceName(translateNow, label))).toEqual([
      "Safari на iPhone",
      "Samsung Internet на Android",
      "Браузър на Linux",
      "Браузър",
      "Firefox",
    ]);
  });
});
