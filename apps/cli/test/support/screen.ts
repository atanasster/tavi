import type { DisplayCapabilities } from "@tavi/contracts";

/** What a wall screen shows, with nothing else of a home: the device tests read it where only Tavi's core is installed. */
export const SCREEN = {
  catalog: ["face", "caption", "card.message", "status"],
  face: "procedural",
  width: 1280,
  height: 720,
  shape: "rect",
  color: "rgb888",
  update: "fast",
  pointer: "coarse",
  buttons: 0,
  text: { scripts: ["latin"], lines: 3, columns: 60 },
} satisfies DisplayCapabilities;
