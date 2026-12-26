import { chmodSync, lstatSync, unlinkSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { join } from "node:path";
import { StringDecoder } from "node:string_decoder";

import { LINK_TUNNEL_MAX_BYTES, utf8Bytes, type LinkServerMessage } from "@tavi/contracts";
import { errorMessage } from "@tavi/contracts/util";
import { sha256Hex } from "@tavi/node-kit";

import { socketPathTooLong } from "../../server/device-endpoint.js";

/** As long as `device.sock`, whatever the board and the controller are called: it fits wherever its device does. */
const socketOf =
  (kind: "m" | "c") =>
  (folder: string, board: string, id: string): string =>
    join(folder, `${kind}-${sha256Hex(`${board}/${id}`).slice(0, 9)}`);
/** Where the owner opens controller `id` of a board, `tavi serve --motion-controller`: there once a check of it passed. */
export const controllerSocket = socketOf("m");
/** Where `tavi device check-controller` opens it, passed before or not. */
export const controllerCheckSocket = socketOf("c");

/** The longest a check holds a controller: one that was interrupted must not keep the owner from it for good. */
const CHECK_MAX_MS = 5 * 60_000;
/** What one end may leave unread before it is let go. */
const UNREAD_MAX_BYTES = 256 * 1_024;

interface ControllerPlace {
  /** The device's folder, which only this user enters. */
  readonly folder: string;
  readonly board: string;
  readonly id: string;
}

/**
 * A motion controller whose lines a board carries: served on a socket in its device's folder, to one end at a time, and to
 * the owner only while a check of it that passed is on record. Its own deadman is what stops it when either end is gone.
 */
export interface ControllerTunnel {
  readonly line: (text: string) => void;
  /** Whether the owner may have it. */
  readonly passed: (passed: boolean) => void;
  /** Its board is gone, or says no more that it has it. */
  readonly close: () => void;
}

export interface ControllerTunnels {
  readonly open: (place: ControllerPlace, send: (message: LinkServerMessage) => boolean) => ControllerTunnel;
}

export interface ControllerTunnelsOptions {
  readonly log: (line: string) => void;
  readonly checkMaxMs?: number | undefined;
  readonly platform?: NodeJS.Platform | undefined;
}

interface End {
  readonly socket: Socket;
  readonly check: boolean;
}

/** Each line of a socket as text, without its newline; undefined for one longer than the link takes. */
function linesOf(onLine: (line: string | undefined) => void): (chunk: Buffer) => void {
  const decoder = new StringDecoder("utf8");
  let rest = "";
  return (chunk) => {
    const lines = (rest + decoder.write(chunk)).split("\n");
    rest = lines.pop() ?? "";
    for (const line of lines) onLine(utf8Bytes(line) > LINK_TUNNEL_MAX_BYTES ? undefined : line);
    if (utf8Bytes(rest) > LINK_TUNNEL_MAX_BYTES) onLine(undefined);
  };
}

export function openControllerTunnels({
  log,
  checkMaxMs = CHECK_MAX_MS,
  platform = process.platform,
}: ControllerTunnelsOptions): ControllerTunnels {
  /** By where the owner opens it: a board that is back before its old connection was let go takes the place of that one. */
  const here = new Map<string, ControllerTunnel>();

  const open: ControllerTunnels["open"] = ({ folder, board, id }, send) => {
    const [forOwner, forCheck] = [controllerSocket(folder, board, id), controllerCheckSocket(folder, board, id)];
    here.get(forOwner)?.close();
    const what = `door: ${board}'s controller ${id}`;
    let end: End | undefined;
    let closed = false;

    const take = (socket: Socket, check: boolean): void => {
      socket.on("error", () => undefined);
      // One end at a time: nobody else moves it, or checks it, meanwhile.
      if (closed || end !== undefined) return void socket.destroy();
      const mine: End = { socket, check };
      end = mine;
      log(`${what} is ${check ? "being checked" : "the owner's"}`);
      const tooLong = check
        ? setTimeout(() => {
            log(`${what} was checked for ${String(checkMaxMs / 1_000)} s with no end to it; the check is closed`);
            socket.destroy();
          }, checkMaxMs)
        : undefined;
      tooLong?.unref();
      socket.on(
        "data",
        linesOf((line) => {
          // Nor what came behind a line that had it let go.
          if (end !== mine || socket.destroyed) return;
          const text = line?.replaceAll("\r", "");
          if (text === undefined) socket.destroy();
          else if (text !== "") send({ type: "line", id, text });
        }),
      );
      socket.on("close", () => {
        clearTimeout(tooLong);
        if (end !== mine) return;
        end = undefined;
        send({ type: "closed", id });
      });
    };

    const serve = (path: string, check: boolean): Server | undefined => {
      const tooLong = socketPathTooLong(path, "The controller", "device id, or --data-dir");
      if (tooLong !== undefined) {
        log(`${what} cannot be reached: ${tooLong.message}`);
        return undefined;
      }
      try {
        // Left by a door that was killed. What is no socket is not ours to remove, and stops it.
        if (lstatSync(path).isSocket()) unlinkSync(path);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") log(`${what}: ${errorMessage(error)}`);
      }
      const server = createServer((socket) => take(socket, check));
      server.on("error", (error) => log(`${what} cannot be reached: ${errorMessage(error)}`));
      server.listen(path, () => {
        try {
          chmodSync(path, 0o600);
        } catch (error) {
          log(`${what} cannot be reached: ${errorMessage(error)}`);
          server.close();
        }
      });
      return server;
    };

    const checks = platform === "win32" ? undefined : serve(forCheck, true);
    if (platform === "win32") log(`${what} is not served: on Windows Tavi moves nothing that a board at the door carries`);
    let owners: Server | undefined;
    const letGo = (): void => {
      const last = end;
      end = undefined;
      last?.socket.destroy();
    };
    const tunnel: ControllerTunnel = {
      line: (text) => {
        if (end === undefined) return;
        if (end.socket.writableLength > UNREAD_MAX_BYTES) end.socket.destroy();
        else end.socket.write(`${text}\n`);
      },
      passed: (passed) => {
        if (closed || platform === "win32" || passed === (owners !== undefined)) return;
        if (passed) owners = serve(forOwner, false);
        else {
          owners?.close();
          owners = undefined;
          if (end?.check === false) end.socket.destroy();
        }
      },
      close: () => {
        if (closed) return;
        closed = true;
        // Its files go now, before another takes its place.
        checks?.close();
        owners?.close();
        letGo();
        if (here.get(forOwner) === tunnel) here.delete(forOwner);
      },
    };
    here.set(forOwner, tunnel);
    return tunnel;
  };
  return { open };
}
