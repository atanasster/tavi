import { describe, expect, it } from "vitest";

import { refusalReader, refusalSuffix, type LoggedRefusal } from "../src/refusal-log.js";

const read = (text: string): LoggedRefusal[] => {
  const refusals: LoggedRefusal[] = [];
  text.split("\n").forEach(refusalReader((refusal) => refusals.push(refusal)));
  return refusals;
};
const logged = (what: string, command: string): string =>
  `2026-12-29 16:04:06.504 E  kernel[0:3a1] (Sandbox) Sandbox: ${what}\nCMD64_${command}_END__k3jd8s2la_SBX\n`;

describe("the system log's refusals", () => {
  it("keeps every one the log hands over at once, each with its own command", () => {
    const text =
      'Filtering the log data using "composedMessage ENDSWITH "_k3jd8s2la_SBX""\n' +
      logged("bash(12) deny(1) mach-lookup com.apple.diagnosticd", "YQ==") +
      logged("bash(12) deny(1) file-write-create /private/tmp/a b.txt", "YQ==") +
      logged("node(13) deny(1) file-read-data /private/etc/hosts", "Yg==");
    expect(read(text)).toEqual([
      { line: "bash(12) deny(1) file-write-create /private/tmp/a b.txt", encodedCommand: "YQ==" },
      { line: "node(13) deny(1) file-read-data /private/etc/hosts", encodedCommand: "Yg==" },
    ]);
  });

  it("gives a tag without a refusal to nobody", () => {
    expect(read("CMD64_YQ==_END__k3jd8s2la_SBX")).toEqual([]);
  });

  it("finds the tag's end in a wrapped command", () => {
    expect(refusalSuffix(["/usr/bin/sandbox-exec", "-p", '(deny default (with message "CMD64_aG9zdA==_END__k3jd8s2la_SBX"))'])).toBe(
      "_k3jd8s2la_SBX",
    );
    expect(refusalSuffix(["/bin/sh", "-c", "true"])).toBeUndefined();
  });
});
