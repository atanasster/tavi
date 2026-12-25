import {
  type DeviceManifest,
  MANIFEST_MAX_BYTES,
  MANIFEST_MAX_DEPTH,
  MANIFEST_TEXT,
  type ManifestErrorCode,
  type ReadDeviceManifest,
  readDeviceManifest,
} from "@tavi/contracts";
import { sha256Hex } from "@tavi/node-kit";
import { manifestFlags, untrustedLine } from "@tavi/runtime";

/**
 * `tavi device check-manifest`: what a device would tell a server about itself, read as the server reads it: the bytes
 * as they would be sent, held to the canonical form, the size and the schema, with nothing of a household's in them. It
 * says what the manifest declares, its digest, and which of its texts a person would be shown marked.
 */
export interface ManifestReport {
  readonly path: string;
  readonly ok: boolean;
  readonly bytes: number;
  /** The SHA-256 of the bytes: what a server pins and a board is built with. Absent when they are refused. */
  readonly digest?: string;
  readonly manifest?: DeviceManifest;
  /** Its texts that read like an instruction or hide characters, as JSON pointers. They refuse nothing. */
  readonly flags: readonly string[];
  readonly error?: ManifestErrorCode;
  readonly at?: string;
  readonly why?: string;
}

export function checkManifest(path: string, bytes: Uint8Array): ManifestReport {
  const read: ReadDeviceManifest = readDeviceManifest(bytes);
  const report = { path, ok: read.ok, bytes: bytes.byteLength };
  if (!read.ok) {
    const { ok: _ok, ...refused } = read;
    return { ...report, flags: [], ...refused };
  }
  return { ...report, digest: sha256Hex(bytes), manifest: read.manifest, flags: manifestFlags(read.manifest) };
}

const counted = (count: number, one: string, many: string): string => `${String(count)} ${count === 1 ? one : many}`;

/** What a manifest, or one part of it, offers, in a few words. */
function offers({ capabilities, readings, events, tools }: Pick<DeviceManifest, "capabilities" | "readings" | "events" | "tools">): string {
  const kinds = Object.entries(capabilities ?? {}).flatMap(([kind, value]) => (value === undefined ? [] : [kind]));
  const lists = [
    ...(readings === undefined ? [] : [`${counted(readings.length, "reading", "readings")} (${readings.map((one) => one.id).join(", ")})`]),
    ...(events === undefined ? [] : [`${counted(events.length, "event", "events")} (${events.map((one) => one.id).join(", ")})`]),
    ...(tools === undefined ? [] : [`${counted(tools.length, "tool", "tools")} (${tools.map((one) => one.name).join(", ")})`]),
  ];
  return [...(kinds.length === 0 ? [] : [kinds.join(", ")]), ...lists].join("; ") || "nothing";
}

function refusalText({ error, at, why }: ManifestReport): string {
  // The place is a key of the file's own: cleaned, as any text from it is before a terminal shows it.
  const where = at === undefined || at === "" ? "" : ` at ${untrustedLine(at, 160)}`;
  switch (error) {
    case "too-large":
      return `It is longer than ${String(MANIFEST_MAX_BYTES)} bytes.`;
    case "not-canonical":
      return "It is not in its canonical form (RFC 8785: keys sorted, no spaces, no newline at the end). A digest is of the exact bytes, so nothing else is taken.";
    case "version":
      return "It is of a manifest version this Tavi does not read.";
    case "household":
      return `It holds something a household gives a device${where}. A manifest is the same on every unit, so a name, a place, a network, a server, a credential and a language are never in it.`;
    case "invalid":
      return `It does not fit the schema${where}: ${untrustedLine(why ?? "", 240)}`;
    default:
      return `It is not a JSON object in UTF-8, holds half of a character, or nests over ${String(MANIFEST_MAX_DEPTH)} levels.`;
  }
}

/** The report as `tavi device check-manifest` prints it. */
export function manifestReportText(report: ManifestReport): string {
  const lines = [`Manifest in ${report.path}`];
  const { manifest } = report;
  if (manifest === undefined) return [...lines, `  ${refusalText(report)}`, "It does not conform."].join("\n");
  const { device, about, parts } = manifest;
  // The schema has held each text to its length in characters; a line is cut in UTF-16 units, at most two a character.
  const said = (text: string): string => untrustedLine(text, 2 * MANIFEST_TEXT.about);
  lines.push(
    `  ${[device.title === undefined ? device.model : `${said(device.title)} (${device.model})`, ...(device.maker === undefined ? [] : [`by ${said(device.maker)}`]), ...(device.firmware === undefined ? [] : [`firmware ${device.firmware}`])].join(", ")}`,
    ...(about === undefined ? [] : [`  "${said(about)}"`]),
    `  declares ${offers(manifest)}`,
    ...(parts ?? []).map((part) => `  part ${part.id}: ${offers(part)}`),
    `  ${String(report.bytes)} of ${String(MANIFEST_MAX_BYTES)} bytes, digest ${report.digest ?? ""}`,
    ...report.flags.map((flag) => `  marked for the person who approves it, as it reads like an instruction or hides characters: ${flag}`),
    "It conforms.",
  );
  return lines.join("\n");
}
