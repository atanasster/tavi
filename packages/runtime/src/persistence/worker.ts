import { createSnapshot, exportPerson, exportTables, restoreSnapshot, readRecordedOwner } from "./administration.js";
import type { AdministrationOperations } from "./administration-client.js";
import { parentPort, workerData } from "node:worker_threads";
import { z } from "zod";
import { TaviError } from "@tavi/contracts";
import { createDatabaseHandler, type DatabaseHandlerOptions } from "./database-handler.js";
import { wireError } from "./protocol.js";
import { serveWorker } from "./worker-server.js";

if (parentPort === null) throw new Error("The database entry must run in a worker");
let closeResources: (() => void) | undefined;
try {
  if (workerData?.mode === "administration") {
    z.strictObject({ mode: z.literal("administration") }).parse(workerData);
    serveWorker(
      parentPort,
      (operation, input) => {
        switch (operation) {
          case "readRecordedOwner":
            return readRecordedOwner(z.string().parse(input));
          case "createSnapshot":
            return createSnapshot(input as AdministrationOperations["createSnapshot"]["input"]);
          case "exportTables":
            return exportTables(input as AdministrationOperations["exportTables"]["input"]);
          case "exportPerson":
            return exportPerson(input as AdministrationOperations["exportPerson"]["input"]);
          case "restoreSnapshot":
            return restoreSnapshot(input as AdministrationOperations["restoreSnapshot"]["input"]);
          default:
            throw new TaviError("INVALID_INPUT", "Unknown administration operation");
        }
      },
      () => {},
    );
  } else {
    const handler = createDatabaseHandler(workerData as DatabaseHandlerOptions);
    closeResources = handler.close;
    serveWorker(parentPort, handler.dispatch, handler.close, handler.failureOutcome, handler.changes);
  }
} catch (error) {
  try {
    closeResources?.();
  } finally {
    parentPort.postMessage({ type: "startup-error", error: wireError(error, "not-dispatched") });
    parentPort.close();
  }
}
