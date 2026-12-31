import { errorMessage } from "@tavi/contracts/util";

/**
 * One snapshot of a Home Assistant camera the person listed (`tavi camera add home-assistant`), through Home
 * Assistant's camera proxy (`/api/camera_proxy/<entity>`) and the token of the home's sign-in. The proxy is asked for
 * `width` pixels across: Home Assistant scales the image when the camera's integration can, and otherwise sends it at
 * the camera's own size. Nothing here decodes the image: one larger than `maxBytes`, or not a JPEG or PNG, is refused.
 */

/** How long Home Assistant has to answer with a snapshot. */
export const SNAPSHOT_TIMEOUT_MS = 10_000;

export interface HomeAssistantSnapshotOptions {
  /** Home Assistant's address, such as `http://homeassistant.local:8123`. */
  readonly url: string;
  /** The camera entity, such as `camera.front_door`. */
  readonly entity: string;
  /** The width to ask the proxy for. */
  readonly width: number;
  readonly token: string;
  /** The largest snapshot taken, in bytes. */
  readonly maxBytes: number;
  readonly fetch?: typeof globalThis.fetch;
  readonly timeoutMs?: number;
}

export interface HomeAssistantSnapshot {
  readonly mediaType: "image/jpeg" | "image/png";
  readonly data: Uint8Array;
}

/** Why a snapshot was not taken: what the camera tool says. */
export class SnapshotRefused extends Error {}

/** The snapshot's own media type, by its first bytes: a JPEG's or a PNG's, else undefined. */
function mediaTypeOf(data: Uint8Array): HomeAssistantSnapshot["mediaType"] | undefined {
  if (data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return "image/jpeg";
  if (data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4e && data[3] === 0x47) return "image/png";
  return undefined;
}

/** One snapshot of `options.entity`, at most `options.maxBytes`; refused, saying why, when Home Assistant gives none. */
export async function fetchHomeAssistantSnapshot(options: HomeAssistantSnapshotOptions): Promise<HomeAssistantSnapshot> {
  const fetcher = options.fetch ?? globalThis.fetch;
  const address = `${options.url.replace(/\/+$/, "")}/api/camera_proxy/${encodeURIComponent(options.entity)}?width=${String(options.width)}`;
  let response: Response;
  try {
    response = await fetcher(address, {
      headers: { authorization: `Bearer ${options.token}` },
      // The token is for this address alone, and is taken to no other.
      redirect: "error",
      signal: AbortSignal.timeout(options.timeoutMs ?? SNAPSHOT_TIMEOUT_MS),
    });
  } catch (error) {
    throw new SnapshotRefused(`Home Assistant could not be reached: ${errorMessage(error)}`);
  }
  if (response.status === 401 || response.status === 403) throw new SnapshotRefused("Home Assistant refused the access token");
  if (response.status === 404) throw new SnapshotRefused(`Home Assistant has no camera ${options.entity}`);
  if (!response.ok) throw new SnapshotRefused(`Home Assistant answered ${String(response.status)}`);
  const declared = Number(response.headers.get("content-length") ?? "0");
  if (declared > options.maxBytes) {
    await response.body?.cancel();
    throw tooLarge(declared, options.maxBytes);
  }
  const data = await readAtMost(response, options.maxBytes);
  const mediaType = mediaTypeOf(data);
  if (mediaType === undefined) throw new SnapshotRefused("Home Assistant's snapshot is not a JPEG or PNG");
  return { mediaType, data };
}

/** The body, read a piece at a time and stopped at `maxBytes`: a body that says no length is never taken whole first. */
async function readAtMost(response: Response, maxBytes: number): Promise<Uint8Array> {
  const reader = response.body?.getReader();
  if (reader === undefined) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > maxBytes) {
      await reader.cancel();
      throw tooLarge(total, maxBytes, "at least ");
    }
    chunks.push(value);
  }
  const data = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) {
    data.set(chunk, at);
    at += chunk.length;
  }
  return data;
}

const tooLarge = (bytes: number, maxBytes: number, atLeast = ""): SnapshotRefused =>
  new SnapshotRefused(
    `the snapshot is ${atLeast}${String(bytes)} bytes, over the ${String(maxBytes)} a picture may be: this camera's integration does not shrink it, and Tavi does not decode images`,
  );
