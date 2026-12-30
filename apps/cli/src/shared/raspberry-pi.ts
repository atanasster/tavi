import { readFileSync } from "node:fs";

/** Whether this computer is a Raspberry Pi, by the name its firmware gives the board. `read` answers undefined for no such file. */
export const isRaspberryPi = (platform: NodeJS.Platform = process.platform, read: (path: string) => string | undefined = textAt): boolean =>
  platform === "linux" && /raspberry pi/iu.test(read("/proc/device-tree/model") ?? "");

function textAt(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8");
  } catch {
    // Any other computer has no such file.
    return undefined;
  }
}
