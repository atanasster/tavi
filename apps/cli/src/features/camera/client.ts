import {
  LISTED_CAMERA_ENTITY_PATTERN,
  LISTED_CAMERA_NAME_PATTERN,
  LISTED_CAMERAS_MAX,
  type ListedCamera,
  type WorkspaceSettingsAnswer,
} from "@tavi/contracts";

import { EXIT } from "../../cli/exit.js";
import type { CliIo } from "../../cli/io.js";
import type { ResolvedDataDirectory } from "../../cli/store.js";
import { configCommand } from "../config/client.js";
import type { CameraCliOptions } from "./parse.js";

/** A setting as `tavi config get` answers it, read through the owner when one runs, else the database. */
async function readSettings(
  dataDirectory: string,
  io: CliIo,
): Promise<{ readonly code: number; readonly answer?: WorkspaceSettingsAnswer }> {
  let text = "";
  const quiet: CliIo = { ...io, stdout: (chunk) => (text += chunk) };
  const code = await configCommand({ action: "get", key: "camera.listed", format: "json", dataDirectory }, quiet);
  return code === EXIT.ok ? { code, answer: JSON.parse(text) as WorkspaceSettingsAnswer } : { code };
}

const cameraLine = (camera: ListedCamera): string => `${camera.name}: ${camera.entity} (${camera.source})\n`;

/** `tavi camera add|list|remove`: the home's cameras `camera.look` looks through, kept in `camera.listed`. */
export async function cameraCliCommand(options: ResolvedDataDirectory<CameraCliOptions>, io: CliIo): Promise<number> {
  const read = await readSettings(options.dataDirectory, io);
  if (read.answer === undefined) return read.code;
  const current = read.answer.settings.cameraListed ?? [];
  if (options.action === "list") {
    if (options.format === "json") io.stdout(`${JSON.stringify(current, null, 2)}\n`);
    else
      io.stdout(
        current.length === 0
          ? 'No camera is listed. Add one with tavi camera add home-assistant --entity camera.<id> --name "<name>".\n'
          : current.map(cameraLine).join(""),
      );
    return EXIT.ok;
  }
  const name = (options.name ?? "").trim().replace(/\s+/g, " ").toLowerCase();
  let next: readonly ListedCamera[];
  if (options.action === "add") {
    const entity = options.entity ?? "";
    if (!LISTED_CAMERA_ENTITY_PATTERN.test(entity)) {
      io.stderr(`camera add: ${JSON.stringify(entity)} is not a camera entity, such as camera.front_door\n`);
      return EXIT.usage;
    }
    if (!LISTED_CAMERA_NAME_PATTERN.test(name)) {
      io.stderr(`camera add: ${JSON.stringify(options.name)} is not a camera's name: one to 40 letters, digits, spaces, ' and -\n`);
      return EXIT.usage;
    }
    // A camera listed again, by its name or its entity, is replaced.
    const others = current.filter((camera) => camera.name !== name && camera.entity !== entity);
    if (others.length >= LISTED_CAMERAS_MAX) {
      io.stderr(`camera add: at most ${String(LISTED_CAMERAS_MAX)} cameras are listed\n`);
      return EXIT.usage;
    }
    next = [...others, { source: "home-assistant", entity, name }];
  } else {
    if (!current.some((camera) => camera.name === name)) {
      io.stdout(`No camera is listed as ${JSON.stringify(name)}.\n`);
      return EXIT.ok;
    }
    next = current.filter((camera) => camera.name !== name);
  }
  let text = "";
  const quiet: CliIo = { ...io, stdout: (chunk) => (text += chunk) };
  const code = await configCommand(
    {
      action: "set",
      key: "camera.listed",
      value: JSON.stringify(next),
      expectedRevision: read.answer.revision,
      format: "json",
      dataDirectory: options.dataDirectory,
    },
    quiet,
  );
  if (code !== EXIT.ok) return code;
  if (options.format === "json") io.stdout(`${JSON.stringify(next, null, 2)}\n`);
  else if (options.action === "add") {
    io.stdout(`Listed the ${name} camera (${options.entity ?? ""}): ask Tavi what the ${name} camera sees.\n`);
    if (read.answer.settings.sensorSources?.["home-assistant"] === undefined)
      io.stdout("Connect Home Assistant first: tavi sensor source add home-assistant --url <address> --entity <id>\n");
  } else io.stdout(`Took the ${name} camera off the list.\n`);
  return EXIT.ok;
}
