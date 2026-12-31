import {
  comesAndGoes,
  TaviError,
  manifestState,
  readDeviceManifest,
  type DeviceDescription,
  type DeviceManifest,
  type DeviceManifestClaim,
  type DeviceManifestRecord,
  type DeviceNamed,
  type DevicePayload,
  type DeviceRecord,
  type DeviceSettingsResult,
  type HardwareManifest,
  type HardwareManifestReview,
  type WaitingUnit,
} from "@tavi/contracts";
import { isRecord } from "@tavi/contracts/util";
import { sha256Hex } from "@tavi/node-kit";
import { cleanUntrustedText, cleanUntrustedValue, manifestFlags, untrustedLine } from "@tavi/runtime";

import { definitionDiff } from "../../shared/definition-diff.js";
import { confirmsInForce } from "./declared.js";
import type { DeviceAnswer } from "./owner.js";
import type { DeviceRegistry } from "./registry.js";
import { buttonsOf, capabilityNames, confirmButtons } from "./manifest-text.js";

/**
 * The manifests of the devices served by name: taken from a device as it sends them, and shown to the person who
 * approves them. Nothing here is told to a model, and nothing of a manifest that waits is in force.
 */

/** Device protocol 14: a device names its manifests, and is told what it is called. */
export const MANIFESTS_SINCE = 14;

async function namedAs(registry: Pick<DeviceRegistry, "manifests">, device: DeviceRecord): Promise<DeviceNamed> {
  const { handle, name, area, buttons, language, voice } = device;
  const confirms = await confirmsInForce(registry, device);
  return { handle, name, area, buttons, language, voice, ...(confirms.length === 0 ? {} : { confirms }) };
}

const recordOf = (device: Pick<DeviceRecord, "manifests">, part: string | null): DeviceManifestRecord | undefined =>
  device.manifests.find((one) => one.part === part);

/** What `device settings` tells device `id`: its name here, and how each manifest it named stands. */
export async function standingOf(
  registry: Pick<DeviceRegistry, "claim" | "get" | "manifests">,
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
    ...(await namedAs(registry, device)),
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

/** Why `text` is no manifest, if it is none, in a line for whoever sent it. */
function manifestRefusal(text: string): string | undefined {
  const read = readDeviceManifest(bytesOf(text));
  return read.ok ? undefined : `the manifest is refused: ${refusedAt(read)}; tavi device check-manifest says why`;
}
/** Why a manifest is refused, and where in it. */
export const refusedAt = ({ error, at }: { readonly error: string; readonly at?: string | undefined }): string =>
  at === undefined || at === "" ? error : `${error} at ${untrustedLine(at, 160)}`;

/** Keeps what a unit that waits says it is. */
export async function takeUnitManifest(
  registry: Pick<DeviceRegistry, "describeUnit">,
  unitId: string,
  digest: string,
  text: string,
): Promise<void> {
  const refusal = manifestRefusal(text);
  if (refusal !== undefined) throw new TaviError("INVALID_INPUT", refusal);
  if (sha256Hex(text) !== digest) throw new TaviError("INVALID_INPUT", "the manifest is not the one of its digest");
  await registry.describeUnit(unitId, digest, text);
}

/** What a unit that waits says it is, as a person looks at it before they say what it is to be. */
export async function unitReview(
  registry: Pick<DeviceRegistry, "list" | "unitManifest">,
  { id, manifest }: WaitingUnit,
): Promise<HardwareManifestReview | undefined> {
  if (manifest === null) return undefined;
  const text = (await registry.unitManifest(id)) ?? null;
  const { digest, at } = manifest;
  // As the first description of a device that is none yet.
  const [review] = await manifestReviews(
    { list: registry.list, manifests: async () => [{ part: null, approved: null, waiting: text }] },
    { id: "", manifests: [{ part: null, approved: null, waiting: { digest, at } }] },
  );
  return review;
}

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
  const refusal = manifestRefusal(text);
  if (refusal !== undefined) return { ok: false, error: { code: "INVALID_INPUT", message: refusal } };
  const kept = recordOf(await registry.describe(id, part, text), part);
  return { ok: true, result: { state: kept === undefined ? "pending" : manifestState(kept) } };
}

/**
 * The manifest in `text`, which was one when it was kept: a later release may read it more strictly. It is the one of
 * `digest` or none: the device may send another between two reads.
 */
function readKept(text: string | null | undefined, digest: string | undefined): KeptManifest | undefined {
  if (text == null || sha256Hex(text) !== digest) return undefined;
  const read = readDeviceManifest(bytesOf(text));
  return read.ok ? { manifest: read.manifest, description: read.description } : undefined;
}
interface KeptManifest {
  readonly manifest: DeviceManifest;
  readonly description: DeviceDescription;
}

/** What a manifest declares, by name alone. */
export function declared(description: DeviceDescription): NonNullable<HardwareManifest["declares"]> {
  const { device, readings, events, tools, settings, faults } = description;
  return {
    device: cleanUntrustedValue(device) as DeviceDescription["device"],
    capabilities: [...capabilityNames(description)],
    readings: readings.map(({ id }) => id),
    events: events.map(({ id }) => id),
    tools: tools.map(({ name }) => name),
    settings: settings.map(({ id }) => id),
    faults: faults.map(({ id }) => id),
    buttons: [...buttonsOf(description)],
    confirms: [...confirmButtons(description)],
    ...(comesAndGoes(description) ? { comes: true } : {}),
  };
}

/** How each of a device's manifests stands, for whoever looks after it: what waits, else what is in force. */
export async function manifestsOf(
  registry: Pick<DeviceRegistry, "manifests">,
  device: Pick<DeviceRecord, "id" | "manifests">,
): Promise<readonly HardwareManifest[]> {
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
        ...(manifest === undefined ? {} : { declares: declared(manifest.description) }),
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

/**
 * Every text of its maker's, and where it is, as the changes say it: `parts.pump.says`. A unit or a model's id is no
 * sentence to be read: it is among them only where it reads like an order.
 */
function textsOf({ manifest, description }: KeptManifest): HardwareManifestReview["texts"] {
  const flags = new Set(manifestFlags(description));
  const read = description.texts.filter(({ pointer, token }) => token === undefined || flags.has(pointer));
  return read.map(({ pointer, text }) => {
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
  device: Pick<DeviceRecord, "id" | "manifests">,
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
      ...(manifest === undefined ? {} : { manifest: cleanUntrustedValue(manifest.manifest) as Record<string, unknown> }),
      ...(one.state !== "changed" || approved === undefined || manifest === undefined
        ? {}
        : { changes: definitionDiff(byName(approved.manifest), byName(manifest.manifest)) }),
      alsoOn,
    };
  });
}

/**
 * Tells `send` what `read` answers, once and again when it is another, until it is stopped by what this answers. `hears`
 * is given what is to be called after each change that may matter. What could not be read is told with the next one.
 */
export function watchTold<Told>(
  read: () => Promise<Told | undefined>,
  hears: (changed: () => Promise<void>) => () => void,
  send: (told: Told) => void,
  failed: (error: unknown) => void,
): () => void {
  let last: string | undefined;
  let stopped = false;
  let told = Promise.resolve();
  let waiting = false;
  /** One after another, each as it then is: changes that come before the next one reads are told with it. */
  const tell = (): Promise<void> => {
    if (waiting) return told;
    waiting = true;
    told = told
      .then(async () => {
        waiting = false;
        if (stopped) return;
        const now = await read();
        if (now === undefined) return;
        const words = JSON.stringify(now);
        if (stopped || words === last) return;
        last = words;
        send(now);
      })
      .catch(failed);
    return told;
  };
  // After the watch's own answer, as what else it brings.
  const first = setImmediate(() => void tell());
  const stop = hears(tell);
  return () => {
    stopped = true;
    clearImmediate(first);
    stop();
  };
}

/**
 * Tells `send` what device `id` is called and where it stands, and again when either is another: what it was told before it
 * watched may be old. Also once what one of its boards is was approved, though it is called the same: what was refused of
 * that board until then may be taken now.
 */
export const watchName = (
  registry: Pick<DeviceRegistry, "get" | "manifests" | "onChange">,
  id: string,
  send: (named: DeviceNamed) => void,
  failed: (error: unknown) => void,
): (() => void) =>
  watchTold(
    async () => {
      const device = registry.get(id);
      if (device === undefined) return undefined;
      const approved = device.manifests.flatMap(({ part, approved: one }) => (one === null ? [] : [[part, one.digest]]));
      return { named: await namedAs(registry, device), approved };
    },
    (changed) =>
      registry.onChange(async ({ kind, device }) => {
        if (kind === "changed" && device.id === id) await changed();
      }),
    ({ named }) => send(named),
    failed,
  );
