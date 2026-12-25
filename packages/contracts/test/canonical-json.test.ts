import { describe, expect, it } from "vitest";

import { canonicalJson } from "../src/index.js";

describe("canonicalJson", () => {
  it("writes RFC 8785's canonical form", () => {
    expect(canonicalJson({ b: 1, a: [true, null, -0, 1e21, "é"], "€": 1, "\r": 2 })).toBe(
      '{"\\r":2,"a":[true,null,0,1e+21,"é"],"b":1,"€":1}',
    );
    expect(() => canonicalJson({ n: Number.NaN })).toThrow();
  });

  it("sorts keys by their UTF-16 code units, where that is not the order of their code points", () => {
    expect(canonicalJson({ "\ufb33": 1, "😀": 2 })).toBe('{"😀":2,"\ufb33":1}');
  });
});
