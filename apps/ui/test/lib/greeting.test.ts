import { describe, expect, it } from "vitest";

import { greeting } from "../../src/lib/time.js";

describe("a new chat's greeting", () => {
  it("follows the workspace zone's clock, not the browser's", () => {
    // 10:30 UTC is morning in London and evening in Tokyo (19:30).
    const at = Date.parse("2026-01-15T10:30:00Z");
    expect(greeting("Europe/London", at)).toBe("Good morning");
    expect(greeting("Asia/Tokyo", at)).toBe("Good evening");
  });

  it("turns at 05:00, 12:00, 18:00 and midnight", () => {
    const utc = (time: string) => Date.parse(`2026-01-15T${time}:00Z`);
    // After midnight it is evening no more, and not morning yet.
    expect(greeting("UTC", utc("23:59"))).toBe("Good evening");
    expect(greeting("UTC", utc("00:00"))).toBe("Hello");
    expect(greeting("UTC", utc("01:30"))).toBe("Hello");
    expect(greeting("UTC", utc("04:59"))).toBe("Hello");
    expect(greeting("UTC", utc("05:00"))).toBe("Good morning");
    expect(greeting("UTC", utc("11:59"))).toBe("Good morning");
    expect(greeting("UTC", utc("12:00"))).toBe("Good afternoon");
    expect(greeting("UTC", utc("17:59"))).toBe("Good afternoon");
    expect(greeting("UTC", utc("18:00"))).toBe("Good evening");
  });
});
