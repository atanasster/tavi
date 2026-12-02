import { TaviError } from "@tavi/contracts";
import { createDatabaseHandler, type DatabaseHandler, type DatabaseHandlerOptions } from "./database-handler.js";
import { restoreError, transportError, wireError } from "./protocol.js";
import type { RequestOptions } from "./worker-channel.js";

/** Common transport contract shared by `WorkerChannel` and `DirectChannel`. */
export interface PersistenceChannel {
  readonly ready: Promise<void>;
  readonly failed: Promise<Error>;
  readonly available: boolean;
  onWrote(listener: (operation: string) => void): void;
  request(operation: string, input: unknown, options?: RequestOptions): Promise<unknown>;
  sequence<T>(run: (request: (operation: string, input: unknown, options?: RequestOptions) => Promise<unknown>) => Promise<T>): Promise<T>;
  close(): Promise<void>;
  abort(): Promise<void>;
}

/**
 * In-process persistence channel: runs SQLite operations directly on the main
 * thread via `createDatabaseHandler`, avoiding the extra V8 worker isolate and
 * `v8.serialize`/`deserialize` round-trip while preserving async ordering,
 * write notifications, and error semantics.
 */
export class DirectChannel implements PersistenceChannel {
  readonly #handler: DatabaseHandler;
  readonly #failure = Promise.withResolvers<Error>();
  readonly ready: Promise<void>;
  readonly failed = this.#failure.promise;
  #state: "open" | "closing" | "closed" = "open";
  #tail: Promise<void> = Promise.resolve();
  #sequenceActive = false;
  #onWrote: ((operation: string) => void) | undefined;

  constructor(options: DatabaseHandlerOptions) {
    this.#handler = createDatabaseHandler(options);
    this.ready = Promise.resolve();
  }

  get available(): boolean {
    return this.#state === "open";
  }

  onWrote(listener: (operation: string) => void): void {
    this.#onWrote = listener;
  }

  #notifyWrote(operation: string): void {
    try {
      this.#onWrote?.(operation);
    } catch {
      // A write listener failure must never corrupt a committed database operation.
    }
  }

  #execute(operation: string, input: unknown, options: RequestOptions): unknown {
    if (this.#state === "closed") {
      throw transportError("Database store is not accepting work", "not-dispatched");
    }
    if (options.signal?.aborted) {
      throw new TaviError("ABORTED", "Database request cancelled before dispatch", { details: { mutationOutcome: "not-dispatched" } });
    }
    const before = this.#handler.changes();
    try {
      return this.#handler.dispatch(operation, input);
    } catch (error) {
      throw restoreError(wireError(error, this.#handler.failureOutcome(operation)));
    } finally {
      if (this.#handler.changes() !== before) {
        this.#notifyWrote(operation);
      }
    }
  }

  async sequence<T>(
    run: (request: (operation: string, input: unknown, options?: RequestOptions) => Promise<unknown>) => Promise<T>,
  ): Promise<T> {
    if (this.#state !== "open") {
      throw transportError("Database store is not accepting work", "not-dispatched");
    }
    if (this.#sequenceActive) {
      throw new TaviError("BUDGET_EXCEEDED", "A database transfer is already active", {
        details: { mutationOutcome: "not-dispatched" },
      });
    }
    this.#sequenceActive = true;
    const prior = this.#tail;
    const gate = Promise.withResolvers<void>();
    this.#tail = gate.promise;
    let stepTail: Promise<void> = Promise.resolve();
    try {
      await prior;
      return await run((operation, input, options = {}) => {
        if (this.#state === "closed") {
          return Promise.reject(transportError("Database store is not accepting work", "not-dispatched"));
        }
        if (options.signal?.aborted) {
          return Promise.reject(
            new TaviError("ABORTED", "Database request cancelled before dispatch", { details: { mutationOutcome: "not-dispatched" } }),
          );
        }
        const resultPromise = stepTail.then(() => this.#execute(operation, input, options));
        stepTail = resultPromise.then(
          () => undefined,
          () => undefined,
        );
        return resultPromise;
      });
    } finally {
      await stepTail;
      this.#sequenceActive = false;
      gate.resolve();
    }
  }

  request(operation: string, input: unknown, options: RequestOptions = {}): Promise<unknown> {
    if (this.#state !== "open") {
      return Promise.reject(transportError("Database store is not accepting work", "not-dispatched"));
    }
    if (options.signal?.aborted) {
      return Promise.reject(
        new TaviError("ABORTED", "Database request cancelled before dispatch", { details: { mutationOutcome: "not-dispatched" } }),
      );
    }
    const resultPromise = this.#tail.then(() => this.#execute(operation, input, options));
    this.#tail = resultPromise.then(
      () => undefined,
      () => undefined,
    );
    return resultPromise;
  }

  async close(): Promise<void> {
    if (this.#state === "closed") return;
    this.#state = "closing";
    try {
      await this.#tail;
    } finally {
      this.#state = "closed";
      this.#handler.close();
    }
  }

  async abort(): Promise<void> {
    if (this.#state === "closed") return;
    this.#state = "closed";
    this.#handler.close();
    this.#failure.resolve(new Error("Database store was terminated"));
  }
}
