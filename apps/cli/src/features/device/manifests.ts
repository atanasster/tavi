import {
  comesAndGoes,
  keyedError,
  manifestBodies,
  TaviError,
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
  type WaitingUnit,
  UNIT_SHOWN,
} from "@tavi/contracts";
import { isRecord } from "@tavi/contracts/util";
import { sha256Hex } from "@tavi/node-kit";
import { cleanUntrustedText, cleanUntrustedValue, manifestFlags, manifestTexts, untrustedLine } from "@tavi/runtime";

import { definitionDiff } from "../../shared/definition-diff.js";
import { confirmsInForce } from "./declared.js";
import { settingsIn } from "./declared-settings.js";
import type { DeviceAnswer } from "./owner.js";
import type { DeviceRegistry } from "./registry.js";
import { buttonIds, confirmButtons } from "./manifest-text.js";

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

function whyNoManifest(text: string): string | undefined {
  const read = readDeviceManifest(bytesOf(text));
  if (read.ok) return undefined;
  return `${read.error}${read.at === undefined || read.at === "" ? "" : ` at ${untrustedLine(read.at, 160)}`}`;
}

/** Why `text` is no manifest, if it is none, in a line for whoever sent it. */
function manifestRefusal(text: string): string | undefined {
  const why = whyNoManifest(text);
  return why === undefined ? undefined : `the manifest is refused: ${why}; tavi device check-manifest says why`;
}

/**
 * Takes the manifest of a board that cannot send its own, from the person who has it: the one the board names, when it
 * has said which that is.
 */
export async function takeHandedManifest(
  registry: Pick<DeviceRegistry, "describe" | "named">,
  id: string,
  board: string,
  text: string,
): Promise<DeviceRecord> {
  const refusal = manifestRefusal(text);
  if (refusal !== undefined) throw new TaviError("INVALID_INPUT", refusal);
  const names = registry.named(id).find(({ part }) => part === board)?.digest;
  if (names !== undefined) checkNamed(board, names, text);
  return await registry.describe(id, board, text);
}

/** As `takeHandedManifest`, of a unit that waits. */
export async function takeHandedUnitManifest(
  registry: Pick<DeviceRegistry, "describeUnit" | "units">,
  unitId: string,
  text: string,
): Promise<void> {
  const why = whyNoManifest(text);
  if (why !== undefined) throw keyedError("INVALID_INPUT", "error.hardware.notDescription", { why });
  const unit = (await registry.units()).find(({ id }) => id === unitId);
  const shown = unitId.slice(0, UNIT_SHOWN);
  if (unit === undefined) throw keyedError("NOT_FOUND", "error.hardware.noUnit", { unit: shown });
  if (unit.manifest === null) throw keyedError("CONFLICT", "error.hardware.namesNone", { unit: shown });
  checkNamed(unit.client, unit.manifest.digest, text);
  await registry.describeUnit(unitId, unit.manifest.digest, text);
}

/** Refuses a text that is not the manifest `board` names. */
function checkNamed(board: string, names: string, text: string): void {
  const given = sha256Hex(text);
  if (names !== given)
    throw keyedError("CONFLICT", "error.hardware.otherManifest", { board, names: names.slice(0, 12), given: given.slice(0, 12) });
}

/** Takes the manifest a unit that waits says it has, and its text once it sent that. False while nobody has the text. */
export async function takeUnitManifest(
  registry: Pick<DeviceRegistry, "describeUnit">,
  unitId: string,
  digest: string,
  text: string | undefined,
): Promise<boolean> {
  const refusal = text === undefined ? undefined : manifestRefusal(text);
  if (refusal !== undefined) throw new TaviError("INVALID_INPUT", refusal);
  if (text !== undefined && sha256Hex(text) !== digest) throw new TaviError("INVALID_INPUT", "the manifest is not the one of its digest");
  // One that waits no more is asked for nothing.
  return (await registry.describeUnit(unitId, digest, text)) ?? true;
}

/** What a unit that waits says it is, as a person looks at it before they say what it is to be. */
export async function unitReview(
  registry: Pick<DeviceRegistry, "list" | "unitManifest">,
  { id, manifest }: WaitingUnit,
): Promise<HardwareManifestReview | undefined> {
  if (manifest === null || !manifest.held) return undefined;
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
    settings: settingsIn(manifest).map(({ setting }) => setting.id),
    faults: (manifest.faults ?? []).map(({ id }) => id),
    buttons: bodies.flatMap(({ capabilities }) => buttonIds(capabilities)),
    confirms: bodies.flatMap(({ capabilities }) => confirmButtons(capabilities)),
    ...(comesAndGoes(manifest) ? { comes: true } : {}),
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
      ...(manifest === undefined ? {} : { manifest: cleanUntrustedValue(manifest) as Record<string, unknown> }),
      ...(one.state !== "changed" || approved === undefined || manifest === undefined
        ? {}
        : { changes: definitionDiff(byName(approved), byName(manifest)) }),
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
