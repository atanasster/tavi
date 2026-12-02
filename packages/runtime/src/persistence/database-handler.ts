import { z } from "zod";
import { TaviError } from "@tavi/contracts";
import { WorkerPayloads, type PayloadOperations } from "./payloads.js";
import { createRoutineDispatcher } from "./routine-handlers.js";
import { dispatchStore } from "./store-handlers.js";
import { SqliteStore } from "./store.js";
import type { DatabaseOperations, MutationOutcome } from "./protocol.js";
import { dispatchRepository } from "./repository-handlers.js";
import { workerClock } from "./worker-clock.js";
import { WorkerCheckpoints } from "./checkpoints.js";
import { createServiceHandlers, dispatchService, hasServiceOptions } from "./service-handlers.js";
import { dispatchPluginRegistry } from "./plugin-registry-handlers.js";

export const databaseHandlerOptionsSchema = z.strictObject({
  databasePath: z.string(),
  artifactsDirectory: z.string().optional(),
  inMemory: z.boolean().optional(),
  checkpointMode: z.literal("inspect").optional(),
  sqliteCacheKb: z.number().int().min(64).optional(),
  sqliteMmapBytes: z.number().int().min(0).optional(),
});

export type DatabaseHandlerOptions = z.infer<typeof databaseHandlerOptionsSchema>;

export interface DatabaseHandler {
  readonly dispatch: (operation: string, input: unknown) => unknown;
  readonly close: () => void;
  readonly failureOutcome: (operation: string) => MutationOutcome;
  readonly changes: () => number;
}

export function createDatabaseHandler(rawOptions: DatabaseHandlerOptions): DatabaseHandler {
  const options = databaseHandlerOptionsSchema.parse(rawOptions);
  const store = new SqliteStore({
    databasePath: options.databasePath,
    ...(options.artifactsDirectory === undefined ? {} : { artifactsDirectory: options.artifactsDirectory }),
    ...(options.inMemory === undefined ? {} : { inMemory: options.inMemory }),
    ...(options.sqliteCacheKb === undefined ? {} : { sqliteCacheKb: options.sqliteCacheKb }),
    ...(options.sqliteMmapBytes === undefined ? {} : { sqliteMmapBytes: options.sqliteMmapBytes }),
  });

  let checkpoints: WorkerCheckpoints | undefined;
  let payloads: WorkerPayloads | undefined;
  try {
    const repositories = store.asPort().repositories;
    checkpoints = new WorkerCheckpoints(store, options.checkpointMode);
    const services = createServiceHandlers(store);
    const dispatchRoutine = createRoutineDispatcher(store);
    payloads = new WorkerPayloads();

    const activeCheckpoints = checkpoints;
    const activePayloads = payloads;

    const dispatch = (operation: string, input: unknown): unknown => {
      switch (operation) {
        case "payload.begin":
          return activePayloads.begin((input as PayloadOperations["payload.begin"]["input"]).size);
        case "payload.append":
          return activePayloads.append(input as PayloadOperations["payload.append"]["input"]);
        case "payload.execute": {
          const value = input as PayloadOperations["payload.execute"]["input"];
          return activePayloads.invoke(value.operation, value.id, dispatch);
        }
        case "payload.inline": {
          const value = input as PayloadOperations["payload.inline"]["input"];
          return activePayloads.execute(value.operation, value.input, dispatch);
        }
        case "payload.read": {
          const value = input as PayloadOperations["payload.read"]["input"];
          return activePayloads.read(value.id, value.offset);
        }
        case "payload.close":
          return activePayloads.remove(z.string().parse(input));
      }
      if (operation.startsWith("routine.")) return dispatchRoutine(operation, input);
      // Neither runs inside a transaction: `VACUUM` cannot.
      if (operation === "store.integrityCheck" || operation === "store.reclaimSpace") return dispatchStore(store, operation, input);
      if (operation.startsWith("checkpoint.") && options.checkpointMode === "inspect")
        throw new TaviError("UNAVAILABLE", "Checkpoint operations are disabled during schema inspection");
      if (operation.startsWith("store.")) return store.transactionImmediate(() => dispatchStore(store, operation, input));
      if (operation.startsWith("repository.")) return store.transactionImmediate(() => dispatchRepository(repositories, operation, input));
      if (operation.startsWith("service.")) {
        const request = input as { args: unknown; options: import("@tavi/contracts").PersistenceServiceOptions };
        const configured =
          Array.isArray(input) || !hasServiceOptions(request.options) ? services : createServiceHandlers(store, request.options);
        return store.transactionImmediate(() => dispatchService(configured, operation, Array.isArray(input) ? input : request.args));
      }
      if (operation.startsWith("pluginRegistry."))
        return store.transactionImmediate(() => dispatchPluginRegistry(store.asPort(), operation, input));
      switch (operation) {
        case "checkpoint.get":
          return activeCheckpoints.get(input as DatabaseOperations["checkpoint.get"]["input"]);
        case "checkpoint.put":
          return activeCheckpoints.put(input as DatabaseOperations["checkpoint.put"]["input"]);
        case "checkpoint.putWrites":
          return activeCheckpoints.putWrites(input as DatabaseOperations["checkpoint.putWrites"]["input"]);
        case "checkpoint.deleteThread":
          return activeCheckpoints.deleteThread(z.string().parse(input));
        case "checkpoint.pruneThread":
          return activeCheckpoints.pruneThread(z.strictObject({ threadId: z.string(), keep: z.number().int().positive() }).parse(input));
        case "checkpoint.latest":
          return activeCheckpoints.latest(z.string().parse(input));
        case "checkpoint.openCursor":
          return activeCheckpoints.openCursor(input as DatabaseOperations["checkpoint.openCursor"]["input"]);
        case "checkpoint.nextCursor":
          return activeCheckpoints.nextCursor(z.string().parse(input));
        case "checkpoint.closeCursor":
          return activeCheckpoints.closeCursor(z.string().parse(input));
        case "info":
          return { databasePath: store.databasePath, tables: store.listTables() };
        case "meta.get":
          return store.getMeta(z.strictObject({ key: z.string() }).parse(input).key);
        case "meta.set": {
          const value = z.strictObject({ key: z.string(), value: z.string(), now: z.string() }).parse(input);
          return store.transactionImmediate(() => store.setMeta(value.key, value.value, value.now));
        }
        case "tasks.get":
          return store.getTask(z.strictObject({ taskId: z.string() }).parse(input).taskId);
        case "tasks.cancel": {
          const value = z
            .strictObject({
              taskId: z.string().trim().min(1),
              reason: z.string().trim().min(1),
              operator: z.string(),
              now: z.union([z.strictObject({ fixed: z.string() }), z.strictObject({ execution: z.literal(true) })]),
            })
            .parse(input);
          const now = workerClock(value.now);
          return store.transactionImmediate(() => {
            const record = repositories.cancellations.request({
              taskId: value.taskId,
              reason: value.reason,
              requestedBy: value.operator,
              now,
            });
            const cancelledApprovals = repositories.approvals.cancelPendingForTask(value.taskId, now);
            repositories.tasks.updateStatus(value.taskId, "cancelled", null);
            return { record, cancelledApprovals };
          });
        }
        default:
          throw new TaviError("INVALID_INPUT", "Unknown database operation");
      }
    };

    // Forgotten memory stays forgotten: a record the deletion journal names that a restored backup
    // brought back, or a crash left, is forgotten again before anything is served, so before the first turn.
    if (options.checkpointMode !== "inspect") {
      const reconciled = store.reconcileMemoryDeletions();
      if (reconciled.forgotten > 0)
        process.stderr.write(
          `Memory: forgot ${reconciled.forgotten} record(s) again that the deletion journal names (reconciled after restore)\n`,
        );
      if (reconciled.failed > 0)
        process.stderr.write(
          `Memory: ${reconciled.failed} record(s) the deletion journal names could not be forgotten again; the next start tries again\n`,
        );
    }

    const totalStmt = store.handle.prepare("SELECT total_changes() AS n");
    let closed = false;
    return {
      dispatch,
      close: () => {
        if (closed) return;
        closed = true;
        activePayloads.close();
        activeCheckpoints.close();
        store.close();
      },
      failureOutcome: (operation) => {
        if (/artifact|publication|restore|Snapshot/i.test(operation)) return "unknown";
        return /^(repository\.|service\.|store\.|checkpoint\.(put|putWrites|deleteThread|pruneThread)$|tasks\.cancel$|meta\.set$)/.test(
          operation,
        )
          ? "rolled-back"
          : "unknown";
      },
      changes: () => (totalStmt.get() as { n: number }).n,
    };
  } catch (error) {
    payloads?.close();
    checkpoints?.close();
    store.close();
    throw error;
  }
}
