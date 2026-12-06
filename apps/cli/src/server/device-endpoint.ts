import { randomBytes } from "node:crypto";
import { chmodSync, chownSync, lstatSync, mkdirSync, unlinkSync, writeFileSync, type Stats } from "node:fs";
import { join } from "node:path";

import {
  DEVICE_COMMANDS,
  DEVICE_DISCOVERY_FILE,
  DEVICE_PROTOCOL_MIN_VERSION,
  DEVICE_PROTOCOL_VERSION,
  DEVICE_SOCKET_FILE,
  DEVICE_TOKEN_FILE,
  TaviError,
  type DeviceDiscovery,
} from "@tavi/contracts";
import { writeJsonAtomic } from "@tavi/node-kit";
import { assertOwnership, createIpcServer, type IpcServer, type IpcServerOptions, type OwnershipProof } from "@tavi/runtime";

/**
 * The device endpoint: a socket and a cookie of their own for a spoken
 * device's sidecar (`tavi-device`), which runs as its own system user. The
 * owner's own endpoint is `0600`, this user's only; this one lives in a folder
 * the sidecar's group may read (`0750`, the socket `0660`, the cookie and the
 * discovery record `0640`), and a connection on it may send `device` and
 * `unsubscribe` (`DEVICE_COMMANDS`), nothing else — no settings, no approvals,
 * no other chats. The folder's group is who may use it: set it to the
 * sidecar's (`chgrp`) and keep everyone else out; one that others can enter,
 * or that its group can write, is refused. Each file is given the folder's
 * group, so the owner must be in it.
 */

/** Connections the device endpoint takes: the sidecar, a reconnect overlapping it, and the device's screen. */
const DEVICE_MAX_CONNECTIONS = 3;

export interface DeviceEndpoint {
  readonly endpoint: string;
  readonly server: IpcServer;
  /** Takes the cookie, the discovery record and the socket away: the device is turned away until the next owner. */
  readonly clear: () => void;
}

export interface DeviceEndpointOptions {
  /** The device folder: `TAVI_DEVICE_DIR`, else `<data>/device`. */
  readonly directory: string;
  readonly dataDirectory: string;
  readonly ownership: OwnershipProof;
  readonly sessionId: string;
  readonly startedAt: string;
  readonly onRequest: IpcServerOptions["onRequest"];
  readonly onDiagnostic?: IpcServerOptions["onDiagnostic"];
}

export async function openDeviceEndpoint(options: DeviceEndpointOptions): Promise<DeviceEndpoint> {
  assertOwnership(options.dataDirectory, options.ownership);
  const { directory } = options;
  const group = deviceFolder(directory);
  const endpoint = join(directory, DEVICE_SOCKET_FILE);
  const tokenPath = join(directory, DEVICE_TOKEN_FILE);
  const discoveryPath = join(directory, DEVICE_DISCOVERY_FILE);
  const clear = (): void => {
    for (const path of [discoveryPath, tokenPath]) removeOwnFile(path);
    // Only a socket: anything else at its path was there before, and is not the owner's to remove.
    if (lstatOrUndefined(endpoint)?.isSocket() === true) unlinkSync(endpoint);
  };
  /**
   * The folder's group, and `mode`: a new file on Linux takes the owner's own
   * group unless the folder is setgid, and the sidecar reads by the folder's.
   */
  const share = (path: string, mode: number): void => {
    chmodSync(path, mode);
    chownSync(path, -1, group);
  };
  // A fresh cookie each start, readable by the folder's group: a stopped owner's is never reused.
  const token = randomBytes(32).toString("base64");
  let server: IpcServer | undefined;
  let admitting = false;
  const allowed = new Set<string>(DEVICE_COMMANDS);
  try {
    removeOwnFile(tokenPath);
    writeFileSync(tokenPath, token, { mode: 0o600, flag: "wx" });
    share(tokenPath, 0o640);
    discardStaleSocket(endpoint);
    server = createIpcServer({
      endpoint,
      sessionId: options.sessionId,
      token,
      features: DEVICE_COMMANDS,
      protocolVersions: { min: DEVICE_PROTOCOL_MIN_VERSION, max: DEVICE_PROTOCOL_VERSION },
      maxConnections: DEVICE_MAX_CONNECTIONS,
      maxUnauthenticated: DEVICE_MAX_CONNECTIONS,
      admitting: () => admitting,
      onRequest: async (request) =>
        allowed.has(request.command)
          ? await options.onRequest(request)
          : { ok: false, error: { code: "NOT_AUTHORIZED", message: `the device endpoint takes ${DEVICE_COMMANDS.join(" and ")} only` } },
      ...(options.onDiagnostic === undefined ? {} : { onDiagnostic: options.onDiagnostic }),
    });
    await server.listening;
    share(endpoint, 0o660);
    // As the owner's endpoint: a connection taken while the mode was set is destroyed unread.
    await new Promise<void>((resolve) => setImmediate(resolve));
    admitting = true;
    const discovery: DeviceDiscovery = {
      protocolVersion: DEVICE_PROTOCOL_VERSION,
      minProtocolVersion: DEVICE_PROTOCOL_MIN_VERSION,
      sessionId: options.sessionId,
      endpoint,
      pid: process.pid,
      startedAt: options.startedAt,
    };
    writeJsonAtomic(discoveryPath, discovery, { mode: 0o600, trailingNewline: true });
    share(discoveryPath, 0o640);
  } catch (error) {
    await server?.close().catch(() => {});
    clear();
    throw error;
  }
  return { endpoint, server, clear };
}

/**
 * The device folder's group, the folder made `0750` when missing; refused when
 * it is a link, someone else's, open to others, or its group may write it.
 */
function deviceFolder(directory: string): number {
  let stats = lstatOrUndefined(directory);
  if (stats === undefined) {
    mkdirSync(directory, { recursive: true, mode: 0o750 });
    chmodSync(directory, 0o750);
    stats = lstatSync(directory);
  }
  if (stats.isSymbolicLink() || !stats.isDirectory()) {
    throw new TaviError("INVALID_INPUT", `the device folder ${directory} is not a folder`);
  }
  if (typeof process.getuid === "function" && stats.uid !== process.getuid()) {
    throw new TaviError("NOT_AUTHORIZED", `the device folder ${directory} belongs to another user`);
  }
  const mode = stats.mode & 0o777;
  if ((mode & 0o027) !== 0) {
    throw new TaviError(
      "NOT_AUTHORIZED",
      `the device folder ${directory} is open to other users or writable by its group (mode ${mode.toString(8)}); run: chmod 750 ${directory}`,
    );
  }
  return stats.gid;
}

/**
 * Remove a socket a crashed owner left at `endpoint`: binding over it fails
 * though nothing listens. Anything else there is refused, not removed.
 */
export function discardStaleSocket(endpoint: string): void {
  const stats = lstatOrUndefined(endpoint);
  if (stats === undefined) return;
  if (stats.isSymbolicLink() || !stats.isSocket()) {
    throw new TaviError("UNAVAILABLE", `${endpoint} exists and is not a socket; move it aside before starting the owner`);
  }
  unlinkSync(endpoint);
}

/** Removes a file this owner wrote; a link in its place is removed, never followed. */
function removeOwnFile(path: string): void {
  if (lstatOrUndefined(path) !== undefined) unlinkSync(path);
}

function lstatOrUndefined(path: string): Stats | undefined {
  try {
    return lstatSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}
