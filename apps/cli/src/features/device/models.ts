import { createHash, randomBytes } from "node:crypto";
import {
  accessSync,
  closeSync,
  constants,
  createReadStream,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";

import { TaviError } from "@tavi/contracts";
import { errorMessage } from "@tavi/contracts/util";
import { z } from "zod";

/**
 * The speech models a spoken device's sidecar loads (wake word, voice
 * detection, speech to text, text to speech), as a manifest lists them: each
 * fetched once, and kept only when its SHA-256 is the one the manifest names.
 * The manifest is the person's, or a release's: Tavi ships no URLs of its own.
 */

export const DEFAULT_MODELS_DIRECTORY = "/var/lib/tavi-device/models";

/** The largest model file `setup` takes: a speech model for a small board is far smaller. */
export const MAX_MODEL_BYTES = 2 * 1024 ** 3;

export const ModelManifestSchema = z.strictObject({
  models: z
    .array(
      z.strictObject({
        name: z.string().min(1).max(120),
        url: z
          .string()
          .url()
          .refine((url) => url.startsWith("https://"), { message: "a model is fetched over https" }),
        sha256: z.string().regex(/^[0-9a-f]{64}$/, "sha256 is 64 lower-case hex characters"),
        /** The file's name in the models folder: a plain name, no folder. */
        file: z
          .string()
          .min(1)
          .max(200)
          .refine((file) => file === basename(file) && file !== "." && file !== ".." && !file.startsWith("."), {
            message: "file is a plain file name",
          }),
      }),
    )
    .min(1)
    .max(32)
    .refine((models) => new Set(models.map((model) => model.file)).size === models.length, {
      message: "each model has a file of its own",
    }),
});
export type ModelManifest = z.infer<typeof ModelManifestSchema>;
export type ModelEntry = ModelManifest["models"][number];

export function readModelManifest(path: string): ModelManifest {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new TaviError("INVALID_INPUT", `the model manifest ${path} is not readable JSON: ${errorMessage(error)}`);
  }
  const parsed = ModelManifestSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new TaviError(
      "INVALID_INPUT",
      `the model manifest ${path}: ${issue?.path.join(".") ?? ""} ${issue?.message ?? "is not a manifest"}`,
    );
  }
  return parsed.data;
}

export async function sha256Of(path: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

/**
 * How a model stands in the folder: in place and checked, missing, present
 * with another checksum, or not readable by this user (the folder is the
 * sidecar's account's, `0750`, and this user is not in its group).
 */
export type ModelState = "ok" | "missing" | "mismatch" | "unreadable";

export async function modelStateOf(directory: string, model: ModelEntry): Promise<ModelState> {
  const path = join(directory, model.file);
  try {
    accessSync(path, constants.R_OK);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return "missing";
    if (code === "EACCES" || code === "EPERM") return "unreadable";
    throw error;
  }
  return statSync(path).isFile() && (await sha256Of(path)) === model.sha256 ? "ok" : "mismatch";
}

/**
 * What to do about a models folder that could not be made: a parent that is
 * not there yet (`/var/lib/tavi-device` before the sidecar's unit first ran)
 * is made once as root; one that is there belongs to another account.
 */
function modelsFolderHint(directory: string): string {
  const parent = dirname(directory);
  return existsSync(parent)
    ? `run setup as the account that owns ${parent}, such as sudo -u tavi-device`
    : `make its parent once: sudo install -d -o tavi-device -g tavi-device -m 0750 ${parent}`;
}

/** Fetches `url`'s body; a test passes its own. */
export type ModelFetch = (url: string) => Promise<Response>;

/** How long one model's download may take: a large model over a slow link, not a stalled one forever. */
const MODEL_FETCH_TIMEOUT_MS = 30 * 60_000;

/**
 * Fetch every model not already in place, streamed into a temporary file and
 * hashed as it comes, never held whole in memory; renamed over its name only
 * once its checksum matches. One that does not, that grows past the limit, or
 * whose download fails is removed and refused, and nothing it replaced is
 * touched.
 */
export async function fetchModels(
  directory: string,
  manifest: ModelManifest,
  fetcher: ModelFetch = (url) => fetch(url, { signal: AbortSignal.timeout(MODEL_FETCH_TIMEOUT_MS) }),
): Promise<readonly { readonly name: string; readonly file: string; readonly fetched: boolean }[]> {
  try {
    mkdirSync(directory, { recursive: true, mode: 0o755 });
  } catch (error) {
    throw new TaviError(
      "NOT_AUTHORIZED",
      `could not make the models folder ${directory} (${errorMessage(error)}): ${modelsFolderHint(directory)}`,
    );
  }
  const done: { name: string; file: string; fetched: boolean }[] = [];
  for (const model of manifest.models) {
    if ((await modelStateOf(directory, model)) === "ok") {
      done.push({ name: model.name, file: model.file, fetched: false });
      continue;
    }
    const partial = join(directory, `.${model.file}.${randomBytes(6).toString("hex")}.partial`);
    try {
      const actual = await download(model, partial, fetcher);
      if (actual !== model.sha256) {
        throw new TaviError(
          "INVALID_INPUT",
          `${model.name}: ${model.url} has SHA-256 ${actual}, not the manifest's ${model.sha256}; nothing was kept`,
        );
      }
      renameSync(partial, join(directory, model.file));
    } finally {
      rmSync(partial, { force: true });
    }
    done.push({ name: model.name, file: model.file, fetched: true });
  }
  return done;
}

/** Streams `model` into `path`, answering its SHA-256. */
async function download(model: ModelEntry, path: string, fetcher: ModelFetch): Promise<string> {
  let response: Response;
  try {
    response = await fetcher(model.url);
  } catch (error) {
    throw new TaviError("UNAVAILABLE", `${model.name}: ${model.url} could not be fetched: ${errorMessage(error)}`);
  }
  if (!response.ok || response.body === null)
    throw new TaviError("UNAVAILABLE", `${model.name}: ${model.url} answered ${String(response.status)}`);
  const tooLarge = (): TaviError => new TaviError("INVALID_INPUT", `${model.name} is larger than ${String(MAX_MODEL_BYTES)} bytes`);
  if (Number(response.headers.get("content-length") ?? "0") > MAX_MODEL_BYTES) throw tooLarge();
  const hash = createHash("sha256");
  let size = 0;
  let descriptor: number;
  try {
    descriptor = openSync(path, "wx", 0o644);
  } catch (error) {
    throw new TaviError(
      "NOT_AUTHORIZED",
      `could not write in ${dirname(path)} (${errorMessage(error)}): run setup as the account that owns it`,
    );
  }
  try {
    const reader = response.body.getReader();
    for (;;) {
      let next: Awaited<ReturnType<typeof reader.read>>;
      try {
        next = await reader.read();
      } catch (error) {
        throw new TaviError("UNAVAILABLE", `${model.name}: the download from ${model.url} failed: ${errorMessage(error)}`);
      }
      if (next.done) break;
      size += next.value.length;
      if (size > MAX_MODEL_BYTES) {
        await reader.cancel().catch(() => {});
        throw tooLarge();
      }
      hash.update(next.value);
      writeSync(descriptor, next.value);
    }
  } finally {
    closeSync(descriptor);
  }
  return hash.digest("hex");
}
