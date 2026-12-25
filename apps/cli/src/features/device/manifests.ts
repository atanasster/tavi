import {
  manifestBodies,
  manifestState,
  readDeviceManifest,
  type DeviceManifest,
  type DeviceManifestClaim,
  type DeviceManifestRecord,
  type DeviceNamed,
  type DevicePayload,
  type DeviceRecord,
  type DeviceSettingsResult,
  type HardwareManifest,
  type HardwareManifestReview,
} from "@tavi/contracts";
import { isRecord } from "@tavi/contracts/util";
import { sha256Hex } from "@tavi/node-kit";
import { cleanUntrustedText, cleanUntrustedValue, manifestFlags, manifestTexts, untrustedLine } from "@tavi/runtime";

import { definitionDiff } from "../../shared/definition-diff.js";
import type { DeviceAnswer } from "./owner.js";
import type { DeviceRegistry } from "./registry.js";

/**
 * The manifests of the devices served by name: taken from a device as it sends them, and shown to the person who
 * approves them. Nothing here is told to a model, and nothing of a manifest that waits is in force.
 */

/** Device protocol 14: a device names its manifests, and is told what it is called. */
export const MANIFESTS_SINCE = 14;

const namedAs = ({ handle, name, area, buttons }: DeviceRecord): DeviceNamed => ({ handle, name, area, buttons });

const recordOf = (device: DeviceRecord, part: string | null): DeviceManifestRecord | undefined =>
  device.manifests.find((one) => one.part === part);

/** What `device settings` tells device `id`: its name here, and how each manifest it named stands. */
export async function standingOf(
  registry: Pick<DeviceRegistry, "claim" | "get">,
  id: string,
  named: readonly DeviceManifestClaim[] = [],
): Promise<Omit<NonNullable<DeviceSettingsResult["device"]>, "timezone"> | undefined> {
  // The door may name a board that was just taken out, and has not let go yet.
  const boards = registry.get(id)?.parts.map(({ part }) => part) ?? [];
  const claims = named.filter(({ part }) => part === undefined || boards.includes(part));
  const seen = await registry.claim(id, claims);
  const device = registry.get(id);
  if (device === undefined) return undefined;
  return {
    ...namedAs(device),
    manifests: claims.map(({ part, digest }, index) => {
      const kept = recordOf(device, part ?? null);
      return {
        ...(part === undefined ? {} : { part }),
        digest,
        state: seen[index] === true && kept !== undefined ? manifestState(kept) : "want",
      };
    }),
  };
}

const bytesOf = (text: string): Uint8Array => new TextEncoder().encode(text);

/** `device manifest`: keeps what device `id` sent, when it is a manifest. */
export async function takeManifest(
  registry: Pick<DeviceRegistry, "describe">,
  id: string,
  {
    part = null,
    text,
  }: Omit<Extract<DevicePayload, { readonly action: "manifest" }>, "action" | "part"> & {
    readonly part?: string | null | undefined;
  },
): Promise<DeviceAnswer> {
  const read = readDeviceManifest(bytesOf(text));
  if (!read.ok) {
    const at = read.at === undefined || read.at === "" ? "" : ` at ${untrustedLine(read.at, 160)}`;
    return {
      ok: false,
      error: { code: "INVALID_INPUT", message: `the manifest is refused: ${read.error}${at}; tavi device check-manifest says why` },
    };
  }
  const kept = recordOf(await registry.describe(id, part, text), part);
  return { ok: true, result: { state: kept === undefined ? "pending" : manifestState(kept) } };
}

/**
 * The manifest in `text`, which was one when it was kept: a later release may read it more strictly. It is the one of
 * `digest` or none: the device may send another between two reads.
 */
function readKept(text: string | null | undefined, digest: string | undefined): DeviceManifest | undefined {
  if (text == null || sha256Hex(text) !== digest) return undefined;
  const read = readDeviceManifest(bytesOf(text));
  return read.ok ? read.manifest : undefined;
}

/** What a manifest declares, its parts' included, by name alone. */
function declared(manifest: DeviceManifest): NonNullable<HardwareManifest["declares"]> {
  const bodies = manifestBodies(manifest);
  const kinds = bodies.flatMap(({ capabilities }) =>
    Object.entries(capabilities ?? {}).flatMap(([kind, value]) => (value === undefined ? [] : [kind])),
  );
  return {
    device: cleanUntrustedValue(manifest.device) as DeviceManifest["device"],
    capabilities: [...new Set(kinds)],
    readings: bodies.flatMap(({ readings }) => (readings ?? []).map(({ id }) => id)),
    events: bodies.flatMap(({ events }) => (events ?? []).map(({ id }) => id)),
    tools: bodies.flatMap(({ tools }) => (tools ?? []).map(({ name }) => name)),
  };
}

/** How each of a device's manifests stands, for whoever looks after it: what waits, else what is in force. */
export async function manifestsOf(registry: Pick<DeviceRegistry, "manifests">, device: DeviceRecord): Promise<readonly HardwareManifest[]> {
  if (device.manifests.length === 0) return [];
  const texts = await registry.manifests(device.id);
  return device.manifests.flatMap((kept) => {
    const shown = kept.waiting ?? kept.approved;
    if (shown === null) return [];
    const text = texts.find(({ part }) => part === kept.part);
    const manifest = readKept(kept.waiting === null ? text?.approved : text?.waiting, shown.digest);
    return [
      {
        board: kept.part,
        state: manifestState(kept),
        digest: shown.digest,
        sentAt: shown.at,
        approvedAt: kept.approved?.at ?? null,
        ...(manifest === undefined ? {} : { declares: declared(manifest) }),
      },
    ];
  });
}

/** `value` with each list of things that have an id or a name as an object of them, so that a change says which one and what of it. */
function byName(value: unknown): unknown {
  if (Array.isArray(value)) {
    const names = value.map(nameIn);
    return value.length > 0 && names.every((name) => name !== undefined) && new Set(names).size === names.length
      ? Object.fromEntries(value.map((item, index) => [names[index], byName(item)]))
      : value.map(byName);
  }
  return isRecord(value) ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, byName(item)])) : value;
}
function nameIn(item: unknown): string | undefined {
  if (!isRecord(item)) return undefined;
  const name = item["id"] ?? item["name"];
  return typeof name === "string" ? name : undefined;
}

/** Every text of its maker's, and where it is, as the changes say it: `tools.pose.description`. */
function textsOf(manifest: DeviceManifest): HardwareManifestReview["texts"] {
  const flags = new Set(manifestFlags(manifest));
  return manifestTexts(manifest).map(({ pointer, text }) => {
    let within: unknown = manifest;
    const at = pointer
      .split("/")
      .slice(1)
      .map((step) => {
        within = (within as Readonly<Record<string, unknown>> | undefined)?.[step];
        return /^\d+$/.test(step) ? (nameIn(within) ?? step) : step;
      });
    return { at: cleanUntrustedText(at.join(".")), text: cleanUntrustedText(text), marked: flags.has(pointer) };
  });
}

/** `manifestsOf`, with all that a person looks at before they approve one. */
export async function manifestReviews(
  registry: Pick<DeviceRegistry, "manifests" | "list">,
  device: DeviceRecord,
): Promise<readonly HardwareManifestReview[]> {
  const texts = await registry.manifests(device.id);
  return (await manifestsOf(registry, device)).map((one) => {
    const text = texts.find(({ part }) => part === one.board);
    const approved = readKept(text?.approved, recordOf(device, one.board)?.approved?.digest);
    const manifest = one.state === "approved" ? approved : readKept(text?.waiting, one.digest);
    const alsoOn = registry
      .list()
      .filter(({ id, manifests }) => id !== device.id && manifests.some((other) => other.approved?.digest === one.digest))
      .map(({ id }) => id);
    return {
      ...one,
      texts: manifest === undefined ? [] : textsOf(manifest),
      ...(manifest === undefined ? {} : { manifest: cleanUntrustedValue(manifest) as Record<string, unknown> }),
      ...(one.state !== "changed" || approved === undefined || manifest === undefined
        ? {}
        : { changes: definitionDiff(byName(approved), byName(manifest)) }),
      alsoOn,
    };
  });
}

/**
 * Tells `send` what device `id` is called and where it stands, and again when either is another: what it was told before
 * it watched may be old. Answers how to stop.
 */
export function watchName(registry: Pick<DeviceRegistry, "get" | "onChange">, id: string, send: (named: DeviceNamed) => void): () => void {
  const words = (device: DeviceRecord): string => JSON.stringify(namedAs(device));
  let last: string | undefined;
  const tell = (device: DeviceRecord | undefined): void => {
    if (device === undefined || words(device) === last) return;
    last = words(device);
    send(namedAs(device));
  };
  // After the watch's own answer, as what else it brings.
  const first = setImmediate(() => tell(registry.get(id)));
  const stop = registry.onChange(({ kind, device }) => {
    if (kind === "changed" && device.id === id) tell(device);
  });
  return () => {
    clearImmediate(first);
    stop();
  };
}
