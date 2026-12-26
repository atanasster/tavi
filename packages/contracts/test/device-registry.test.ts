import { describe, expect, it } from "vitest";

import { BoardCableSchema, gatewayOf } from "../src/device-registry.js";

describe("the port a board is on", () => {
  const takes = (port: string): boolean => BoardCableSchema.safeParse({ port, baud: 115_200 }).success;

  it("is a path under /dev, or a name behind a board of a device", () => {
    expect(gatewayOf("hall/pi/uno")).toEqual({ deviceId: "hall", part: "pi", client: "uno" });
    for (const port of ["/dev/ttyACM0", "/dev/serial/by-id/usb-Uno-if00", "hall/pi/uno"]) expect(takes(port), port).toBe(true);
    for (const port of ["/dev/ttyACM0", "/dev/a/b", "hall/pi", "hall/pi/uno/more", "hall//uno", "-hall/pi/uno"])
      expect(gatewayOf(port), port).toBeUndefined();
    for (const port of ["", "ttyACM0", "/dev/", "/etc/passwd", "/dev/../etc/passwd", "hall/../uno", "hall/pi/..", "hall/pi/uno/more"])
      expect(takes(port), port).toBe(false);
  });
});
