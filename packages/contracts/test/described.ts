import { canonicalJson, readDeviceManifest, type DeviceDescription } from "../src/index.js";

/** What a server makes of `manifest`, read as it is sent. */
export function describedAs(manifest: object): DeviceDescription {
  const read = readDeviceManifest(new TextEncoder().encode(canonicalJson(manifest)));
  if (!read.ok) throw new Error([read.error, read.at, read.why].join(" "));
  return read.description;
}
