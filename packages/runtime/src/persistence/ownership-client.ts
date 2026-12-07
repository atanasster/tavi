import { z } from "zod";
import { errorMessage, nowTimestamp } from "@tavi/contracts/util";
import { WorkerChannel } from "./worker-channel.js";
import { persistenceWorkerUrl } from "./worker-url.js";
import type { AcquireOwnershipOptions, DataDirectoryOwner as SyncDataDirectoryOwner } from "./ownership.js";
import { readRemoteMirror, remoteMirrorRefusal } from "./remote-mirror.js";

const ownerInfoSchema = z.strictObject({ dataDirectory: z.string(), lockPath: z.string(), sessionId: z.string(), acquiredAt: z.string() });

type OwnerBackend =
  | { readonly kind: "worker"; readonly channel: WorkerChannel }
  | { readonly kind: "in-process"; readonly owner: SyncDataDirectoryOwner };

export class AsyncDataDirectoryOwner {
  readonly dataDirectory: string;
  readonly lockPath: string;
  readonly sessionId: string;
  readonly acquiredAt: string;
  readonly failed: Promise<Error>;
  readonly #backend: OwnerBackend;
  #released = false;

  private constructor(backend: OwnerBackend, info: z.infer<typeof ownerInfoSchema>) {
    this.#backend = backend;
    this.dataDirectory = info.dataDirectory;
    this.lockPath = info.lockPath;
    this.sessionId = info.sessionId;
    this.acquiredAt = info.acquiredAt;
    this.failed =
      backend.kind === "worker"
        ? backend.channel.failed.then((error) => {
            this.#released = true;
            return error;
          })
        : new Promise<Error>(() => {});
  }

  static async acquire(options: AcquireOwnershipOptions): Promise<AsyncDataDirectoryOwner> {
    const { now, mode, ...input } = options;
    // A mirror of a remote owner is never owned here: no offline command, and no `tavi serve`, may open it.
    const mirror = readRemoteMirror(options.dataDirectory);
    if (mirror !== undefined) throw remoteMirrorRefusal(options.dataDirectory, mirror);
    if (mode === "in-process") {
      const { acquireDataDirectoryOwnership: acquireSyncOwnership } = (await import(persistenceWorkerUrl("database-direct").href)) as {
        acquireDataDirectoryOwnership: (options: AcquireOwnershipOptions) => SyncDataDirectoryOwner;
      };
      const owner = acquireSyncOwnership({ ...input, ...(now === undefined ? {} : { now }) });
      return new AsyncDataDirectoryOwner(
        { kind: "in-process", owner },
        { dataDirectory: owner.dataDirectory, lockPath: owner.lockPath, sessionId: owner.sessionId, acquiredAt: owner.acquiredAt },
      );
    }
    const channel = new WorkerChannel(persistenceWorkerUrl("ownership-worker"), {
      execArgv: [],
      workerData: { ...input, acquiredAt: (now ?? nowTimestamp)() },
    });
    try {
      await channel.ready;
      return new AsyncDataDirectoryOwner({ kind: "worker", channel }, ownerInfoSchema.parse(await channel.request("info", undefined)));
    } catch (error) {
      await channel.abort();
      throw error;
    }
  }

  get released(): boolean {
    if (this.#backend.kind === "in-process") return this.#released || this.#backend.owner.released;
    return this.#released || !this.#backend.channel.available;
  }

  async release(): Promise<{ readonly released: boolean; readonly error?: string }> {
    this.#released = true;
    if (this.#backend.kind === "in-process") {
      return this.#backend.owner.release();
    }
    try {
      await this.#backend.channel.close();
      return { released: true };
    } catch (error) {
      return { released: false, error: errorMessage(error) };
    }
  }

  /**
   * Keeps the lock for as long as this process lives, without keeping the process alive:
   * a shutdown that could not confirm its work stopped holds on to ownership, and the
   * process's own exit is what lets it go. A held worker would otherwise keep a
   * finished command running forever.
   */
  retain(): void {
    if (this.#backend.kind === "worker") this.#backend.channel.unref();
  }

  /** Abort retains the process record so a live predecessor cannot be replaced. */
  async abort(): Promise<void> {
    this.#released = true;
    if (this.#backend.kind === "in-process") {
      this.#backend.owner.abort();
      return;
    }
    await this.#backend.channel.abort();
  }
}

export const acquireDataDirectoryOwnership = (options: AcquireOwnershipOptions): Promise<AsyncDataDirectoryOwner> =>
  AsyncDataDirectoryOwner.acquire(options);
