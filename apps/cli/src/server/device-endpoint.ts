import { createHash, randomBytes } from "node:crypto";
import { chmodSync, chownSync, lstatSync, mkdirSync, realpathSync, unlinkSync, writeFileSync, type Stats } from "node:fs";
import { connect, createServer } from "node:net";
import { join } from "node:path";

import {
  DEVICE_COMMANDS,
  DEVICE_DISCOVERY_FILE,
  DEVICE_OWNER_ONLY_ACTIONS,
  DEVICE_PROTOCOL_MIN_VERSION,
  DEVICE_PROTOCOL_VERSION,
  DEVICE_SCREEN_ACTIONS,
  DEVICE_SCREEN_ONLY_MESSAGE,
  DEVICE_SOCKET_FILE,
  DEVICE_TOKEN_FILE,
  TaviError,
  type DeviceDiscovery,
  DISPLAY_MAX_SINKS,
} from "@tavi/contracts";
import {
  makePrivateDirectory,
  newPipeEndpoint,
  ownedHere,
  privacyProblem,
  privateRemedy,
  protectPipe,
  sleep,
  writeJsonAtomic,
} from "@tavi/node-kit";
import {
  assertOwnership,
  createIpcServer,
  type IpcConnection,
  type IpcServer,
  type IpcServerOptions,
  type OwnershipProof,
} from "@tavi/runtime";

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
 *
 * On Windows the sidecar runs as the owner's own account, and there is no
 * group to share with: the endpoint is a named pipe under a fresh random name
 * with the owner endpoint's access list (`protectPipe`: this account, SYSTEM
 * and Administrators, network logons denied), and the folder is private to
 * the same three. A client finds the pipe through the discovery record, as it
 * finds the socket.
 */

/** Connections the device endpoint takes: the sidecar, a reconnect overlapping it, and as many screens as a device may have. */
const DEVICE_MAX_CONNECTIONS = 2 + DISPLAY_MAX_SINKS;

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

/** The connections a device endpoint took: what they agreed is `device.sock`'s version, not the owner socket's. */
const deviceSocketConnections = new WeakSet<IpcConnection>();

/**
 * The `device.sock` protocol version a connection speaks: the one its hello named on a device endpoint, within
 * `DEVICE_PROTOCOL_MIN_VERSION` to `DEVICE_PROTOCOL_VERSION`. A connection on the owner's own socket is this tavi's
 * own tooling, which speaks the newest.
 */
export function deviceProtocolVersionOf(connection: IpcConnection): number {
  return deviceSocketConnections.has(connection) ? (connection.protocolVersion() ?? DEVICE_PROTOCOL_MIN_VERSION) : DEVICE_PROTOCOL_VERSION;
}

export async function openDeviceEndpoint(options: DeviceEndpointOptions): Promise<DeviceEndpoint> {
  assertOwnership(options.dataDirectory, options.ownership);
  const { directory } = options;
  const pipe = process.platform === "win32";
  /** The folder's group, which each file is shared with; none on Windows. */
  const group = pipe ? privateDeviceFolder(directory) : deviceFolder(directory);
  const endpoint = pipe ? newPipeEndpoint() : join(directory, DEVICE_SOCKET_FILE);
  const tokenPath = join(directory, DEVICE_TOKEN_FILE);
  const discoveryPath = join(directory, DEVICE_DISCOVERY_FILE);
  const tooLong = pipe ? undefined : deviceSocketTooLong(directory);
  if (tooLong !== undefined) throw tooLong;
  // Before anything in the folder is touched: another owner serving a device here keeps its cookie and its sidecar.
  const live = "another owner is serving a device there; give this owner a device folder of its own (TAVI_DEVICE_DIR)";
  const release = pipe ? await claimFolder(directory, live) : undefined;
  if (!pipe) await discardStaleSocket(endpoint, live);
  // A fresh cookie each start, readable by the folder's group: a stopped owner's is never reused.
  const token = randomBytes(32).toString("base64");
  let cleared = false;
  const clear = (): void => {
    // Once let go, the folder may be another owner's: a second call removes nothing.
    if (cleared) return;
    cleared = true;
    for (const path of [discoveryPath, tokenPath]) removeOwnFile(path);
    // Only a socket: anything else at its path was there before, and is not the owner's to remove.
    if (!pipe && lstatOrUndefined(endpoint)?.isSocket() === true) unlinkSync(endpoint);
    release?.();
  };
  /**
   * The folder's group, and `mode`: a new file on Linux takes the owner's own
   * group unless the folder is setgid, and the sidecar reads by the folder's.
   * On Windows a file has the folder's own access list from its creation.
   */
  const share = (path: string, mode: number): void => {
    if (group === undefined) return;
    chmodSync(path, mode);
    chownSync(path, -1, group);
  };
  let server: IpcServer | undefined;
  let admitting = false;
  /** Whether this owner holds the endpoint: until it does, nothing in the folder is its own to write or remove. */
  let bound = false;
  const allowed = new Set<string>(DEVICE_COMMANDS);
  try {
    server = createIpcServer({
      endpoint,
      sessionId: options.sessionId,
      token,
      features: DEVICE_COMMANDS,
      protocolVersions: { min: DEVICE_PROTOCOL_MIN_VERSION, max: DEVICE_PROTOCOL_VERSION },
      maxConnections: DEVICE_MAX_CONNECTIONS,
      maxUnauthenticated: DEVICE_MAX_CONNECTIONS,
      admitting: () => admitting,
      onRequest: async (request) => {
        deviceSocketConnections.add(request.connection);
        // Only the web bridge names a caller, on the owner's own endpoint. A device never does, even one whose hello said
        // "bridge", which the transport lets through.
        if (request.caller !== undefined)
          return { ok: false, error: { code: "NOT_AUTHORIZED", message: "the device endpoint does not take who a request is from" } };
        if (!allowed.has(request.command))
          return {
            ok: false,
            error: { code: "NOT_AUTHORIZED", message: `the device endpoint takes ${DEVICE_COMMANDS.join(" and ")} only` },
          };
        // A device may not force what the owner tells it: those actions are the owner's own endpoint's.
        const action = (request.payload as { readonly action?: unknown } | undefined)?.action;
        // A screen renderer that said `display` in its hello is a screen from its first request: never the sidecar.
        if (
          request.connection.clientRole() === "display" &&
          !(
            request.command === "unsubscribe" ||
            (request.command === "device" && (DEVICE_SCREEN_ACTIONS as readonly unknown[]).includes(action))
          )
        )
          return {
            ok: false,
            error: { code: "NOT_AUTHORIZED", message: DEVICE_SCREEN_ONLY_MESSAGE },
          };
        if (request.command === "device" && (DEVICE_OWNER_ONLY_ACTIONS as readonly unknown[]).includes(action))
          return { ok: false, error: { code: "NOT_AUTHORIZED", message: `the device endpoint does not take device ${String(action)}` } };
        return await options.onRequest(request);
      },
      ...(options.onDiagnostic === undefined ? {} : { onDiagnostic: options.onDiagnostic }),
    });
    // Another owner starting here at the same moment binds first or fails here, before either touches the other's files.
    await server.listening;
    bound = true;
    if (pipe) protectPipe(endpoint);
    else share(endpoint, 0o660);
    removeOwnFile(tokenPath);
    writeFileSync(tokenPath, token, { mode: 0o600, flag: "wx" });
    share(tokenPath, 0o640);
    // As the owner's endpoint: a connection taken while the access was set is destroyed unread.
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
    if (bound) clear();
    else release?.();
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
 * The device folder on Windows: made private to this account when missing;
 * refused when it is a link, another account's, or others can reach it.
 */
function privateDeviceFolder(directory: string): undefined {
  if (lstatOrUndefined(directory) === undefined) makePrivateDirectory(directory);
  const stats = lstatSync(directory);
  if (stats.isSymbolicLink() || !stats.isDirectory())
    throw new TaviError("INVALID_INPUT", `the device folder ${directory} is not a folder`);
  if (!ownedHere(directory, stats)) throw new TaviError("NOT_AUTHORIZED", `the device folder ${directory} belongs to another user`);
  const problem = privacyProblem(directory, stats);
  if (problem !== undefined)
    throw new TaviError(
      "NOT_AUTHORIZED",
      `the device folder ${directory} is open to other users (${problem}); run: ${privateRemedy(directory, "directory")}`,
    );
  return undefined;
}

/** How long a claim waits for an owner that is just stopping to let go of its own. */
const CLAIM_WAIT_MS = 1_000;
const CLAIM_RETRY_MS = 50;

/**
 * Claims `directory` for this owner on Windows, and returns how to let go. A socket file is its folder's own claim: a
 * second owner cannot bind it. A pipe has a fresh name each start, so the claim is a second pipe named after the
 * folder, whose first instance only one process can make. Windows takes it away with the process, however it ends, so
 * a crashed owner holds nothing. Nothing is ever said on it. `live` says why a claimed folder is refused.
 */
async function claimFolder(directory: string, live: string): Promise<() => void> {
  const folder = createHash("sha256").update(realpathSync.native(directory).toLowerCase()).digest("hex");
  const name = `\\\\.\\pipe\\tavi-device-claim-${folder}`;
  const until = performance.now() + CLAIM_WAIT_MS;
  for (;;) {
    const claim = createServer((socket) => socket.destroy());
    const failure = await new Promise<NodeJS.ErrnoException | undefined>((resolve) => {
      claim.once("error", resolve);
      claim.listen(name, () => resolve(undefined));
    });
    if (failure === undefined) {
      claim.unref();
      return () => claim.close();
    }
    if (failure.code !== "EADDRINUSE" && failure.code !== "EACCES") throw failure;
    if (performance.now() >= until) throw new TaviError("UNAVAILABLE", `${directory} is in use: ${live}`);
    await sleep(CLAIM_RETRY_MS);
  }
}

/** The longest socket path bound: `sun_path` is 104 bytes on macOS and 108 on Linux, with room kept for its end. */
const MAX_SOCKET_PATH_BYTES = 100;

/**
 * The error for a unix socket path too long to bind (`what` names the folder it is in, `remedy` how to choose a
 * shorter one), or undefined when it fits: binding a longer one fails with a misleading error.
 */
export function socketPathTooLong(endpoint: string, what: string, remedy: string): TaviError | undefined {
  const bytes = Buffer.byteLength(endpoint);
  if (bytes <= MAX_SOCKET_PATH_BYTES) return undefined;
  return new TaviError(
    "INVALID_INPUT",
    `${what}'s socket ${endpoint} would be ${String(bytes)} bytes, longer than a unix socket path may be (${String(MAX_SOCKET_PATH_BYTES)}): choose a shorter ${remedy}`,
    { details: { endpoint } },
  );
}

/** The error for a device folder whose `device.sock` is too long to bind, or undefined when it fits. */
export function deviceSocketTooLong(directory: string): TaviError | undefined {
  return socketPathTooLong(join(directory, DEVICE_SOCKET_FILE), "The device folder", "TAVI_DEVICE_DIR");
}

/**
 * Remove a socket a crashed process left at `endpoint`: binding over it fails though nothing listens. One something
 * still listens on is refused (`live` says why), and so is anything there that is not a socket; neither is removed.
 */
export async function discardStaleSocket(endpoint: string, live = "something is listening on it"): Promise<void> {
  const stats = lstatOrUndefined(endpoint);
  if (stats === undefined) return;
  if (stats.isSymbolicLink() || !stats.isSocket()) {
    throw new TaviError("UNAVAILABLE", `${endpoint} exists and is not a socket; move it aside before starting the owner`);
  }
  if (await listening(endpoint)) throw new TaviError("UNAVAILABLE", `${endpoint} is in use: ${live}`);
  // Gone since: another process cleared it first.
  if (lstatOrUndefined(endpoint) !== undefined) unlinkSync(endpoint);
}

/** Whether a process accepts connections on the socket at `endpoint`: a connect that is refused means none does. */
function listening(endpoint: string): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect(endpoint);
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    // ECONNREFUSED (nobody listens) or ENOENT (removed meanwhile): stale either way. Anything else (a full backlog,
    // no permission) may be a live owner's, and is left alone.
    socket.once("error", (error: NodeJS.ErrnoException) => {
      socket.destroy();
      resolve(error.code !== "ECONNREFUSED" && error.code !== "ENOENT");
    });
  });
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
