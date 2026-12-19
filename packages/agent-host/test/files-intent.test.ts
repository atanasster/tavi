import { TRANSCRIPT_FILE_NAME_MAX, TRANSCRIPT_FILES_MAX, untrustedLabel, type AdmitInput } from "@tavi/contracts";
import { describe, expect, it } from "vitest";

import { filesIntentOf, inboundIntentOf } from "../src/workflow/admission-input.js";

const label = untrustedLabel("attachment", { principal: "operator" });
const input = (inbound: AdmitInput["inbound"]): AdmitInput =>
  ({ context: {}, operationKey: "op", kind: "reply", prompt: "what is this?", inbound }) as unknown as AdmitInput;

/** The names of a message's files, kept in its admission's intent beside the prompt (UI-36). */
describe("filesIntentOf", () => {
  it("keeps the attachment block's names in order, and nothing for a message without files", () => {
    const block = { text: "[Attachment mug.jpg …]", heading: "Attachments", label, files: ["mug.jpg", "notes.pdf"] };
    expect(filesIntentOf(input([block]))).toEqual({ files: ["mug.jpg", "notes.pdf"] });
    const { files: _named, ...unnamed } = block;
    expect(filesIntentOf(input([unnamed]))).toEqual({});
    expect(filesIntentOf(input(undefined))).toEqual({});
  });

  it("bounds them, one line each, and leaves the inbound digest as it was", () => {
    const many = Array.from({ length: TRANSCRIPT_FILES_MAX + 3 }, (_, index) => `f${index}.png`);
    const long = `${"x".repeat(TRANSCRIPT_FILE_NAME_MAX + 10)}.png`;
    const block = { text: "lines", heading: "Attachments", label, files: [` a\nb.png `, "  ", long, ...many] };
    const files = filesIntentOf(input([block])).files ?? [];
    expect(files).toHaveLength(TRANSCRIPT_FILES_MAX);
    expect(files[0]).toBe("a b.png");
    expect(files[1]).toHaveLength(TRANSCRIPT_FILE_NAME_MAX);
    // The names are not part of what the digest marks: a retry with the same blocks is the same admission.
    const { files: _names, ...unnamed } = block;
    expect(inboundIntentOf(input([block]))).toEqual(inboundIntentOf(input([unnamed])));
  });
});
