import { chmodSync, chownSync, existsSync, lstatSync, mkdirSync, readFileSync, type Stats } from "node:fs";
import { join, resolve } from "node:path";

import {
  HOME_POWER,
  type HomeShow,
  TaviError,
  type DeviceMotionStatus,
  type DeviceSettingsResult,
  type DeviceSimulateResult,
  type DeviceClockResult,
  type DeviceSensorStatus,
  type DeviceButton,
  type DeviceFacts,
  type HardwareAsking,
  type HardwareFaults,
  type HardwareChange,
  type HardwareList,
  type HardwareManifest,
  type HardwareManifestReview,
  type HardwareReport,
  type DeviceWhose,
  type HardwareShown,
  isHousehold,
  type HardwareAccepted,
  type HardwarePairing,
  type HardwarePermit,
  type HardwarePages,
  type HardwareRules,
  type HardwareSettings,
  DEFAULT_WORKSPACE_ID,
  keyedError,
  type HardwarePermitted,
  type HardwarePlugged,
  type HardwarePorts,
  type HardwareTicket,
  type HardwareUnit,
  type HardwareUnits,
  canonicalJson,
  HEARD_ELSEWHERE,
  makersFigure,
  DEFAULT_CABLE_BAUD,
  MANIFEST_MAX_BYTES,
  type HardwarePayload,
  type HardwarePurpose,
  type Permit,
  type ServedDeviceInfo,
  doorLink,
  UNIT_SHOWN,
  controllerName,
  DoorControllerResultSchema,
  gatewayOf,
  type BoardCable,
  unitWords,
} from "@tavi/contracts";
import { deviceRooms } from "../sensor/change-home.js";
import { settingText } from "./setting-words.js";
import { ruleText, suggestionText } from "./rule-words.js";
import { definedOnly, errorMessage, nowTimestamp } from "@tavi/contracts/util";
import { makePrivateDirectory, ownedHere, privacyProblem, privateRemedy } from "@tavi/node-kit";
import type { IpcClient } from "@tavi/runtime";

import { EXIT, refusalExit, reportRefusal } from "../../cli/exit.js";
import { attachToOwner, configFailureReporter, runFamily } from "../../cli/owner.js";
import type { CliIo } from "../../cli/io.js";
import { terminalText } from "../../shared/terminal-text.js";
import type { ResolvedDataDirectory } from "../../cli/store.js";
import {
  CLIPPING_PEAK_DBFS,
  SAMPLE_RATE,
  SILENT_RMS_DBFS,
  levelOf,
  runAudioTool,
  samplesOf,
  toneWav,
  type AudioRunner,
  type Level,
} from "./audio.js";
import { connectToDevice } from "./endpoint-client.js";
import { deviceDirectoryOf, groupIdOf, groupNameOf } from "./folder.js";
import { deviceStateDirectoryOf } from "./state.js";
import { hostCaller } from "../people/caller.js";
import { decisionWords, readDeviceDecisions, type SensorDecisionLine } from "./decisions.js";
import { readDeviceStages, stageSummary } from "./stages.js";
import { boardHealth, type BoardHealth } from "../doctor/board.js";
import { askingLines, turnAwayAsking } from "./asking-units.js";
import type { AskOwner, JoiningHost } from "./join-unit.js";
import { factsLines } from "./facts-text.js";
import { faultLines } from "./faults-text.js";
import { DEFAULT_MODELS_DIRECTORY, fetchModels, modelStateOf, readModelManifest, type ModelFetch, type ModelState } from "./models.js";
import { POWER_SAID, DEFAULT_MIC_TEST_SECONDS, type DeviceCliOptions } from "./parse.js";
import { SIMULATED_LIMITS, startSimulatedController } from "./motion-sim.js";
import { namedDeviceFolder } from "./named.js";
import { controllerCheckSocket, controllerSocket } from "../door/motion-tunnel.js";
import { checkController, controllerReportText } from "./controller-check.js";
import { checkDisplay, displayReportText } from "./display-check.js";
import { checkManifest, manifestReportText } from "./manifest-check.js";
import { madeAs, manifestWords, offersText } from "./manifest-text.js";
import { checkSidecar, sidecarReportText } from "./sidecar-check.js";
import { SENSOR_PREFIX, sensorOf } from "./sensors.js";
import { SIMULATED_SCREEN_CAPABILITIES, touchOf } from "./display-sim.js";
import { readSimulatorScript, simulateDevice, type SimulatedTurn } from "./simulator.js";
import { definitionChangeLine } from "../../shared/definition-diff.js";
import { onInterrupt } from "../../shared/interrupt.js";

/** What `tavi device` reaches beyond its options; a test passes its own. */
export interface DeviceCliHost {
  readonly platform: NodeJS.Platform;
  readonly audio: AudioRunner;
  readonly fetch: ModelFetch;
  /** Asks the owner on the device endpoint how the device takes turns, as the sidecar does. */
  readonly askSettings: (directory: string) => Promise<DeviceSettingsResult>;
  /** Connects to the device endpoint in `directory` with the device's own cookie, as the sidecar does. */
  readonly connect: (directory: string, client?: "display") => Promise<IpcClient>;
  /** The board's clock and power, as `tavi doctor` reads them. */
  readonly board: () => Promise<BoardHealth>;
  /** What `join` reaches; this computer's own, unless a test says otherwise. */
  readonly joining?: JoiningHost;
}

const defaultHost = (): DeviceCliHost => ({
  platform: process.platform,
  audio: runAudioTool,
  fetch: (url) => fetch(url),
  askSettings: askSettingsOnEndpoint,
  connect: connectToDevice,
  board: () => boardHealth(process.platform),
});

export async function deviceCliCommand(
  options: ResolvedDataDirectory<DeviceCliOptions>,
  io: CliIo,
  host: DeviceCliHost = defaultHost(),
): Promise<number> {
  const id = options.deviceId ?? "";
  try {
    switch (options.action) {
      case "setup":
        return await setup(options, io, host);
      case "status":
        return await status(options, io, host);
      case "test-mic":
        return await testMic(options, io, host);
      case "test-speaker":
        return await testSpeaker(options, io, host);
      case "simulate":
        return await simulate(options, io, host);
      case "simulate-controller":
        return await simulateController(options, io);
      case "simulate-qos":
        return await simulateQos(options, io);
      case "simulate-clock":
        return await simulateClock(options, io);
      case "check-controller":
        return await checkControllerCommand(options, io);
      case "check-display":
        return await checkDisplayCommand(options, io);
      case "check-link": {
        const { checkLinkCommand } = await import("./link-check-command.js");
        return await checkLinkCommand(options, io, host.joining);
      }
      case "check-sidecar":
        return await checkSidecarCommand(options, io);
      case "check-manifest":
        return checkManifestCommand(options, io);
      case "add":
        return await changeDevice(
          options,
          io,
          host,
          { action: "add", id, ...definedOnly({ name: options.deviceName }) },
          (device, atOwner) =>
            `added ${device.id}, called ${device.name}\n  its sidecar connects through ${device.folder}\n${
              device.answers
                ? ""
                : atOwner
                  ? "  its endpoint could not be opened: tavi serve's log says why\n"
                  : "  start tavi serve to open it\n"
            }`,
        );
      case "pair":
        return await pairDevice(options, io, host, id);
      case "list":
        return await listDevices(options, io, host);
      case "rename":
        return await changeDevice(
          options,
          io,
          host,
          { action: "rename", id, name: options.deviceName ?? "" },
          (device) => `${device.id} is called ${device.name}: its chat takes the name when it next speaks\n`,
        );
      case "show":
        return await showDevice(options, io, host, id);
      case "approve":
        return await approveDevice(options, io, host, id);
      case "area":
        return await changeDevice(options, io, host, { action: "area", id, area: options.deviceArea ?? null }, (device) =>
          device.area === null ? `${device.id} stands nowhere in particular\n` : `${device.id} stands in ${device.area}\n`,
        );
      case "rule": {
        const { rule, removesRule } = options;
        return await changeHardware(
          options,
          io,
          host,
          rule === undefined
            ? removesRule === undefined
              ? { action: "rules", id }
              : { action: "remove-rule", id, rule: removesRule }
            : { action: "add-rule", id, rule },
          (result) => {
            const { device, rules, offers } = result as HardwareRules;
            print(
              io,
              options,
              rules,
              `${[...(rules.length === 0 ? [`${device.id} sets nothing off`] : rules.map(ruleText)), ...(rule === undefined && removesRule === undefined ? offers.suggested.map(suggestionText) : [])].join("\n")}\n`,
            );
          },
        );
      }
      case "setting": {
        const { changes, ...asked } = options.setting ?? { changes: false };
        return await changeHardware(
          options,
          io,
          host,
          "setting" in asked && changes ? { action: "set", id, ...asked } : { action: "settings", id },
          (result) => {
            const { settings, connected } = result as HardwareSettings;
            const shown = settings.filter(
              (one) => !("setting" in asked) || (one.id === asked.setting && (asked.board === undefined || one.board === asked.board)),
            );
            if ("setting" in asked && shown.length === 0)
              throw keyedError("NOT_FOUND", "error.settings.unknown", { id, setting: asked.setting });
            print(
              io,
              options,
              shown,
              `${[
                ...(shown.length === 0 ? [`${id} has no settings`] : shown.map(settingText)),
                ...(shown.length === 0 || connected ? [] : [`${id} is not connected: this is what it said last`]),
              ].join("\n")}\n`,
            );
          },
        );
      }
      case "button": {
        const button = options.deviceButton ?? "";
        return await changeDevice(
          options,
          io,
          host,
          {
            action: "button",
            id,
            button,
            say: options.question ?? null,
            ...definedOnly({ lang: options.questionLang, on: options.tap === true ? ("tap" as const) : undefined }),
          },
          (device) => `${device.buttons.filter((one) => one.button === button).map(buttonLine)[0] ?? `${button} asks nothing`}\n`,
        );
      }
      case "replace":
        return await pairDevice(options, io, host, id, options.deviceBoard);
      case "forget": {
        const board = options.deviceBoard ?? "";
        const was = await unitOfBoard(options, io, host, id, board);
        if ("exit" in was) return was.exit;
        return await changeDevice(
          options,
          io,
          host,
          { action: "forget", id, board, ...definedOnly({ sounding: options.sounding }) },
          () =>
            `${board} is no longer a board of ${id}: ${was.unitId === null ? "pair it again, or plug it in, to let it back" : `join it again to let it back\n  ${ERASES}`}\n`,
        );
      }
      case "plug":
        if (options.deviceId !== undefined) return await plugBoard(options, io, host, id);
        if (options.port !== undefined) {
          const { listenOnPort } = await import("./plug-port.js");
          const advice = portAdvice(options.port);
          return await listenOnPort(
            options,
            io,
            asksHardware(options, io, host),
            (unit) => `${unitLines(unit).join("\n")}\n${advice}`,
            advice,
          );
        }
        return await listPorts(options, io, host);
      case "describe":
        return options.unit === undefined ? await describeBoard(options, io, host, id) : await describeUnit(options, io, host);
      case "approvals":
        return await changeDevice(options, io, host, { action: "approvals", id, on: options.deviceApprovals === true }, (device) =>
          device.approves
            ? `${device.id} may approve changes to your reminders and to-dos: anyone who can press its buttons can\n`
            : `${device.id} approves nothing: what waits for you is decided in the web UI\n`,
        );
      case "faults": {
        const { faultList, keepsFaults: keeps, deviceBoard: board } = options;
        return await changeHardware(
          options,
          io,
          host,
          { action: "faults", id, ...definedOnly({ ...faultList, board, keeps }) },
          (result) => {
            const { device, lists } = result as HardwareFaults;
            const { keepsSaid, keepsFaults } = device;
            print(
              io,
              options,
              { device: device.id, keepsSaid, keepsFaults, lists },
              `${faultLines(result as HardwareFaults).join("\n")}\n`,
            );
          },
        );
      }
      case "away": {
        const { missedAfterDays, keepsSaid } = options;
        const says = (device: ServedDeviceInfo): string => `${device.id}:\n${awayLines(device).join("\n")}\n`;
        if (missedAfterDays !== undefined || keepsSaid !== undefined)
          return await changeDevice(options, io, host, { action: "away", id, ...definedOnly({ missedAfterDays, keepsSaid }) }, says);
        const read = await asksHardware(options, io, host)<HardwareShown>({ action: "show", id });
        if ("exit" in read) return read.exit;
        const { device } = read.result;
        if (device.comes === undefined && device.hasFaults === undefined)
          throw keyedError("CONFLICT", "error.hardware.keepsNothing", { id });
        const missed = device.comes === undefined ? {} : { missedAfterDays: device.missedAfterDays };
        print(io, options, { device: device.id, ...missed, keepsSaid: device.keepsSaid }, says(device));
        return EXIT.ok;
      }
      case "remove":
        return await changeDevice(options, io, host, { action: "remove", id, ...definedOnly({ sounding: options.sounding }) }, (device) => {
          const units = device.parts.filter(({ unitId }) => unitId !== null).map(({ part }) => part);
          return `removed ${device.id}: its chat stays\n${units.length === 0 ? "" : `  ${units.join(", ")}: ${ERASES}\n`}`;
        });
      case "belongs":
        return await belongsTo(options, io, host, id);
      case "about":
        return await changeDevice(options, io, host, { action: "about", id, about: options.deviceAbout ?? null }, (device) =>
          device.about === null ? `${device.id} has no sentence of yours\n` : `${device.id}: ${device.about}\n`,
        );
      case "purpose":
        return await purposeOf(options, io, host, id);
      case "speech":
        return Object.keys(options.speaks ?? {}).length === 0
          ? await changeHardware(options, io, host, { action: "show", id }, (result) => {
              const { device, voices } = result as HardwareShown;
              const { language, voice, voiceCore } = device;
              const there = voices.length === 0 ? "none" : voices.map(({ name, lang }) => `${name} (${lang})`).join(", ");
              print(
                io,
                options,
                { language, voice, voiceCore, voices },
                `${speechLines(device).join("\n")}\n  voices set up here: ${there}\n`,
              );
            })
          : await changeDevice(
              options,
              io,
              host,
              { action: "speech", id, ...options.speaks },
              (device) => `${speechLines(device).join("\n")}\n`,
            );
      case "pages": {
        const { pageChange } = options;
        const payload: HardwarePayload =
          pageChange === undefined
            ? { action: "pages", id }
            : pageChange.to === "remove"
              ? { action: "remove-page", id, page: pageChange.page }
              : { action: "page", id, page: pageChange.page, name: pageChange.to.name };
        return await changeHardware(options, io, host, payload, (result) => {
          const { pages, connected } = result as HardwarePages;
          print(io, options, { pages, connected }, pagesText(id, { pages, connected }));
        });
      }
      case "shows":
        return options.shows === undefined && options.showsAsked === undefined
          ? await changeHardware(options, io, host, { action: "show", id }, (result) => {
              const { device } = result as HardwareShown;
              print(io, options, { shows: device.shows, asked: device.showsAsked }, showsLine(device));
            })
          : await changeDevice(
              options,
              io,
              host,
              {
                action: "shows",
                id,
                ...(options.shows === undefined ? {} : { shows: [...options.shows] }),
                ...(options.showsAsked === undefined ? {} : { asked: [...options.showsAsked] }),
              },
              showsLine,
            );
      case "permit":
        return options.permitTo === undefined
          ? await changeHardware(options, io, host, { action: "show", id }, (result) => {
              const { device, permits } = result as HardwareShown;
              print(io, options, { permits }, permitLines(device.id, permits));
            })
          : await changeHardware(
              options,
              io,
              host,
              { action: "permit", id, who: options.permitTo, can: [...(options.permits ?? [])] },
              (result) => {
                const { device, permits } = result as HardwarePermitted;
                print(io, options, { permits }, permitLines(device.id, permits));
              },
            );
      case "join": {
        const { joinUnitCommand } = await import("./join-unit.js");
        return await joinUnitCommand(options, io, asksHardware(options, io, host), unitLines, host.joining);
      }
      case "ticket":
        return await makeTicket(options, io, host);
      case "waiting":
        return await listUnits(options, io, host);
      case "accept":
        return await acceptUnit(options, io, host);
      case "decline":
        return await declineUnit(options, io, host);
    }
  } catch (error) {
    // A refusal the person can act on is its message alone: what is missing on the device, or what they gave.
    return reportRefusal(error, io, `device ${options.action}`, {
      usage: ["INVALID_INPUT"],
      unavailable: ["UNAVAILABLE", "UNSUPPORTED", "NOT_AUTHORIZED"],
    });
  }
}

const print = (io: CliIo, options: DeviceCliOptions, json: unknown, text: string): void =>
  io.stdout(options.format === "json" ? `${JSON.stringify(json, null, 2)}\n` : text);

/** The pages of a device, one a line, by the numbers they are changed by. */
const pagesText = (id: string, { pages, connected }: Pick<HardwarePages, "pages" | "connected">): string =>
  `${[
    ...(pages.length === 0 ? [`${id} has no pages: what somebody asks it for gets one, where its screen has room for them`] : []),
    ...pages.map(({ id: number, name, on, rests }) => {
      const titles = on.map(({ title }) => title).join(", ");
      return `${number}  ${name === undefined ? titles : `${name}: ${titles}`}${rests === undefined ? "" : " (stays on the screen)"}`;
    }),
    ...(pages.length === 0 || connected ? [] : [`${id} has no screen with pages connected: it shows them once it has`]),
  ].join("\n")}\n`;

/** What changes nothing. */
const LOOKS: ReadonlySet<HardwarePayload["action"]> = new Set(["list", "show", "facts", "units", "nearby", "asking", "ports", "pages"]);

/** `tavi device add`, `list` and the rest of what is kept of the devices served by name: at the owner, or on its database. */
async function changeHardware(
  options: ResolvedDataDirectory<DeviceCliOptions>,
  io: CliIo,
  host: DeviceCliHost,
  payload: HardwarePayload,
  render: (result: unknown, atOwner: boolean) => void,
): Promise<number> {
  const { dataDirectory } = options;
  return await runFamily(dataDirectory, "hardware", io, {
    label: `tavi device ${options.action}`,
    mutates:
      !LOOKS.has(payload.action) &&
      !(payload.action === "purpose" && payload.text === undefined) &&
      !(payload.action === "faults" && payload.level === undefined && payload.keeps === undefined),
    build: () => payload,
    render: (result) => {
      render(result, true);
      return EXIT.ok;
    },
    failed: configFailureReporter(options.format ?? "text", io),
    offline: async (store) => {
      const { openDeviceRegistry } = await import("./registry.js");
      const { hardwareCommand } = await import("./hardware.js");
      const { holderOfDevice } = await import("./holder.js");
      const { homeOnDisk } = await import("../hub/mode.js");
      const { freePorts, samePort } = await import("./ports.js");
      const { repositories } = store.asPort();
      const registry = await openDeviceRegistry({
        repository: repositories.devices,
        people: repositories.people,
        chats: repositories.chatReach,
        settings: store,
        dataDirectory,
        now: nowTimestamp,
        onUnreadable: (error) => {
          throw error;
        },
        warn: (message, fields) => io.stderr(`tavi device: ${message}: ${JSON.stringify(fields)}\n`),
      });
      const home = await homeOnDisk(store, repositories.people);
      const answer = await hardwareCommand(
        {
          registry,
          dataDirectory,
          platform: host.platform,
          answers: async () => false,
          states: undefined,
          hasSidecar: () => false,
          reports: async () => [],
          unproven: async () => undefined,
          door: async () => undefined,
          doorRuns: async () => false,
          turnDoor: undefined,
          tools: () => [],
          pair: undefined,
          ports: { free: async (taken) => await freePorts(taken, host.platform), same: samePort, own: [] },
          listening: undefined,
          ticket: undefined,
          joiner: undefined,
          server: undefined,
          rules: undefined,
          settings: undefined,
          faults: undefined,
          rooms: deviceRooms({
            ...{ settings: repositories.workspaceSettings, workspaceId: DEFAULT_WORKSPACE_ID },
            ...{ actor: "operator", now: nowTimestamp },
          }),
          home: undefined,
          watches: undefined,
          pages: undefined,
          repositories,
          whose: {
            holderOf: (device) => holderOfDevice(device, home),
            accountsOn: async () => home.accountsOn,
            answersNow: async () => false,
            // With no owner nothing holds the chat, so none is begun afresh here.
            afresh: async () => undefined,
          },
          now: nowTimestamp,
          by: home.mainPerson,
          sees: { ownOnly: false },
        },
        payload,
        hostCaller(false),
      );
      if (!answer.ok) return refusalExit(io, answer.error);
      render(answer.result, false);
      return EXIT.ok;
    },
  });
}

/** `tavi device purpose`: what a device is for, or a new purpose saved on the one that is there now. */
async function purposeOf(options: ResolvedDataDirectory<DeviceCliOptions>, io: CliIo, host: DeviceCliHost, id: string): Promise<number> {
  const text = options.devicePurpose;
  if (text === undefined)
    return await changeHardware(options, io, host, { action: "purpose", id }, (result) => {
      const purpose = result as HardwarePurpose;
      const { current } = purpose;
      print(io, options, purpose, current === null || current.text === "" ? `${id} has no purpose\n` : `${terminalText(current.text)}\n`);
    });
  const read = await asksHardware(options, io, host)<HardwarePurpose>({ action: "purpose", id });
  if ("exit" in read) return read.exit;
  const { revision: expectedRevision, holder: expectedHolder } = read.result;
  return await changeHardware(options, io, host, { action: "purpose", id, text, expectedRevision, expectedHolder }, (result) => {
    const purpose = result as HardwarePurpose;
    print(
      io,
      options,
      purpose,
      purpose.current?.text === "" ? `${id} has no purpose any more\n` : `saved: ${id} answers by it from the next thing said to it\n`,
    );
  });
}

/** `tavi device belongs`: gives a device to the household or a person, or with neither says whose it is. */
async function belongsTo(options: ResolvedDataDirectory<DeviceCliOptions>, io: CliIo, host: DeviceCliHost, id: string): Promise<number> {
  const to = options.deviceBelongs;
  if (to !== undefined) {
    const { keepPurpose } = options;
    const given = await changeHardware(options, io, host, { action: "belongs", id, to, ...definedOnly({ keepPurpose }) }, () => undefined);
    if (given !== EXIT.ok) return given;
  }
  return await changeHardware(options, io, host, { action: "show", id }, (result) => {
    const { whose, device } = result as HardwareShown;
    print(io, options, { device: device.id, ...whose }, `${device.id} ${whoseText(whose)}\n`);
  });
}

/** Whom a device answers as, and what that means for whoever stands in front of it. */
const whoseText = ({ answersAs, people }: DeviceWhose): string =>
  isHousehold(answersAs)
    ? "is everyone's at home: it answers from what the household knows, and from nobody's own memory or accounts. Admins can read what is said to it"
    : `is ${people.find(({ id }) => id === answersAs)?.name ?? answersAs}'s: it answers from their memory, reminders and accounts, and everyone in the room hears it`;

/** What asks the owner for a command that goes on by its answer: its result, or the exit code of a refusal that was said. */
const asksHardware =
  (options: ResolvedDataDirectory<DeviceCliOptions>, io: CliIo, host: DeviceCliHost): AskOwner =>
  async <T>(payload: HardwarePayload) => {
    let answered: { readonly result: T } | undefined;
    const exit = await changeHardware(options, io, host, payload, (result) => (answered = { result: result as T }));
    return answered ?? { exit };
  };

async function changeDevice(
  options: ResolvedDataDirectory<DeviceCliOptions>,
  io: CliIo,
  host: DeviceCliHost,
  payload: Exclude<
    HardwarePayload,
    {
      readonly action: "list" | "pair" | "plug" | "show" | "ticket" | "units" | "accept" | "decline" | "ports" | "listen" | "describe-unit";
    }
  >,
  say: (device: ServedDeviceInfo, atOwner: boolean) => string,
): Promise<number> {
  return await changeHardware(options, io, host, payload, (result, atOwner) => {
    const { device } = result as HardwareChange;
    print(io, options, { device }, say(device, atOwner));
  });
}

const clockTime = (at: string): string => new Date(at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });

/** `tavi device pair`: the code to type into the board, and where it dials. */
async function pairDevice(
  options: ResolvedDataDirectory<DeviceCliOptions>,
  io: CliIo,
  host: DeviceCliHost,
  id: string,
  replaces?: string,
): Promise<number> {
  return await changeHardware(
    options,
    io,
    host,
    { action: "pair", id, ...definedOnly({ replaces, sounding: options.sounding }) },
    (result) => {
      const pairing = result as HardwarePairing;
      const { device, code, expiresAt, port, addresses, running } = pairing;
      const until = clockTime(expiresAt);
      const places = addresses.map((address) => doorLink(address, port));
      print(
        io,
        options,
        pairing,
        `the code ${code} lets one board into ${device.id}${replaces === undefined ? "" : ` in the place of ${replaces}`}, until ${until}\n  ${
          places.length === 0 ? "this computer is on no home network now" : `the board dials ${places.join(" or ")}`
        }\n  it trusts the certificate \`tavi door root\` prints, and no other\n${running ? "" : "  nothing listens there yet: run `tavi door serve`\n"}`,
      );
    },
  );
}

/** `tavi device ticket`: a line for the program that hands it over, and the rest for the person. */
async function makeTicket(options: ResolvedDataDirectory<DeviceCliOptions>, io: CliIo, host: DeviceCliHost): Promise<number> {
  return await changeHardware(options, io, host, { action: "ticket", ...definedOnly({ board: options.deviceBoard }) }, (result) => {
    const made = result as HardwareTicket;
    print(io, options, made, `${JSON.stringify(made.ticket)}\n`);
    if (options.format === "json") return;
    io.stderr(
      `good for one unit, until ${clockTime(made.expiresAt)}: whoever has it may ask to join your home. The unit waits in tavi device waiting\n${
        made.running ? "" : "nothing listens for it yet: run `tavi door serve`\n"
      }`,
    );
  });
}

/** What becomes of what a unit that is let go was given. */
const ERASES =
  "told to erase what your home gave it, your Wi-Fi's password too, now or when it next connects. One that never does keeps it until you reset it";

const unitName = ({ id, client }: Pick<HardwareUnit, "id" | "client">): string => `${id.slice(0, UNIT_SHOWN)} (${client})`;

/** A unit that waits, with what a person is to look at before they let it in. */
function unitLines({ review, was, ...unit }: HardwareUnit): string[] {
  const { id, board, kind, store, cable, cameAt, seenAt, manifest } = unit;
  const shown = id.slice(0, UNIT_SHOWN);
  const marked = review?.texts.some((text) => text.marked) === true ? " --marked" : "";
  return [
    cable !== null
      ? `${unitName(unit)}: ${board}, plugged into ${cable.port}`
      : `${unitName(unit)}: ${board}, ${kind === "bench" ? "built by hand: nobody signs for it" : "sealed by its maker"}`,
    ...(store === "open" && cable === null ? ["  whoever holds it can read your Wi-Fi's password from it, and its own token"] : []),
    `  came ${cameAt}, last connected ${seenAt}`,
    ...(was === undefined ? [] : [`  it was ${was.board} of ${was.device} before it was reset`]),
    ...(manifest === null
      ? ["  it does not say what it is"]
      : review === undefined
        ? [
            `  it names a description that is not here yet, ${manifest.digest.slice(0, DIGEST_SHOWN)}`,
            ...(cable === null ? [] : [`  give it with: tavi device describe ${shown} <its description's file>`]),
          ]
        : reviewText(review)),
    ...keptByIt(review),
    `  let it in with: tavi device accept ${shown}${was === undefined ? "" : ` --into ${was.device} --replace ${was.board}`}${review?.declares === undefined ? "" : ` --digest ${review.digest.slice(0, DIGEST_SHOWN)}${marked}`}`,
    ...(was === undefined ? ["  as a board of a device you have: the same, with --into <its id>"] : []),
  ];
}

async function listUnits(options: ResolvedDataDirectory<DeviceCliOptions>, io: CliIo, host: DeviceCliHost): Promise<number> {
  const asks = asksHardware(options, io, host);
  const waiting = await asks<HardwareUnits>({ action: "units" });
  if ("exit" in waiting) return waiting.exit;
  const picked = await asks<HardwareAsking>({ action: "asking" });
  if ("exit" in picked) return picked.exit;
  const [{ units }, { units: asking }] = [waiting.result, picked.result];
  const lines = [...asking.flatMap(askingLines), ...units.flatMap(unitLines)];
  print(io, options, { units, asking }, lines.length === 0 ? "no unit waits for you\n" : `${lines.join("\n")}\n`);
  return EXIT.ok;
}

/** The id of the unit that a board of a device is: null for one that has none, or that is not there. */
async function unitOfBoard(
  options: ResolvedDataDirectory<DeviceCliOptions>,
  io: CliIo,
  host: DeviceCliHost,
  id: string,
  board: string,
): Promise<{ readonly unitId: string | null } | { readonly exit: number }> {
  let unitId: string | null = null;
  const exit = await changeHardware(options, io, host, { action: "show", id }, (result) => {
    unitId = (result as HardwareChange).device.parts.find(({ part }) => part === board)?.unitId ?? null;
  });
  return exit === EXIT.ok ? { unitId } : { exit };
}

/** The one unit that waits whose id begins as the person wrote it. */
async function unitNamed(
  options: ResolvedDataDirectory<DeviceCliOptions>,
  io: CliIo,
  host: DeviceCliHost,
  then: (unit: HardwareUnit) => Promise<number>,
): Promise<number> {
  const start = options.unit ?? "";
  let units: readonly HardwareUnit[] = [];
  const looked = await changeHardware(options, io, host, { action: "units" }, (result) => {
    ({ units } = result as HardwareUnits);
  });
  if (looked !== EXIT.ok) return looked;
  const [unit, other] = units.filter(({ id }) => id.startsWith(start));
  if (unit !== undefined && other === undefined) return await then(unit);
  io.stderr(
    unit === undefined
      ? `no unit ${start} waits for you: see tavi device waiting\n`
      : `more than one unit's id begins ${start}: give more of it, as tavi device waiting prints it\n`,
  );
  return EXIT.resumeNotApplicable;
}

/** `tavi device accept`: with `--digest` it is let in as what the person looked at or not at all; without, what is approved is printed whole. */
async function acceptUnit(options: ResolvedDataDirectory<DeviceCliOptions>, io: CliIo, host: DeviceCliHost): Promise<number> {
  return await unitNamed(options, io, host, async (unit) => {
    const { review } = unit;
    if (options.digest !== undefined && review?.digest.startsWith(options.digest) !== true) {
      io.stderr(`unit ${unitName(unit)} does not say it is what ${options.digest} names: see tavi device waiting\n`);
      return EXIT.resumeNotApplicable;
    }
    const {
      deviceName: name,
      deviceArea: area,
      deviceAbout: about,
      deviceBelongs: belongs,
      deviceBoard: board,
      into,
      replaces,
      marked,
      keepsSaid,
    } = options;
    const digest = review?.declares === undefined ? undefined : review.digest;
    const before = into === undefined || replaces === undefined ? { unitId: null } : await unitOfBoard(options, io, host, into, replaces);
    if ("exit" in before) return before.exit;
    return await changeHardware(
      options,
      io,
      host,
      {
        action: "accept",
        unit: unit.id,
        cameAt: unit.cameAt,
        ...definedOnly({ name, area, about, belongs, board, into, replaces, digest, marked, keepsSaid, sounding: options.sounding }),
      },
      (result) => {
        const accepted = result as HardwareAccepted;
        const { device } = accepted;
        print(
          io,
          options,
          accepted,
          `${[
            into === undefined
              ? `${device.id}, called ${device.name}, is a device now`
              : `${accepted.board} is a board of ${device.id} now`,
            ...(before.unitId === null || before.unitId === unit.id ? [] : [`  the one it replaces: ${ERASES}`]),
            ...(review === undefined || digest === undefined ? [] : reviewText({ ...review, state: "approved" })),
            ...awayLines(device),
          ].join("\n")}\n`,
        );
      },
    );
  });
}

async function declineUnit(options: ResolvedDataDirectory<DeviceCliOptions>, io: CliIo, host: DeviceCliHost): Promise<number> {
  const turned = await turnAwayAsking(asksHardware(options, io, host), options.unit ?? "");
  if ("exit" in turned) return turned.exit;
  if (turned.several) {
    io.stderr(`more than one unit's id begins ${options.unit ?? ""}: give more of it, as tavi device waiting prints it\n`);
    return EXIT.resumeNotApplicable;
  }
  const { unit: asked } = turned;
  if (asked !== undefined) {
    print(io, options, { unit: asked }, `${asked.slice(0, UNIT_SHOWN)} is turned away, and is not listed again for ten minutes\n`);
    return EXIT.ok;
  }
  return await unitNamed(options, io, host, async (unit) =>
    changeHardware(options, io, host, { action: "decline", unit: unit.id }, (result) =>
      print(
        io,
        options,
        result,
        unit.cable === null
          ? `${unitName(unit)} is turned away, and has to join again to come back\n  ${ERASES}\n`
          : `${unitName(unit)} is turned away: nothing reads ${unit.cable.port} any more\n`,
      ),
    ),
  );
}

/** A better name for a port than the one given, by its form alone: it may be on another computer than this terminal is. */
function portAdvice(port: string): string {
  if (/^\/dev\/tty(ACM|USB)\d+$/.test(port))
    return `  ${port} may be another board after a restart: its link in /dev/serial/by-id/ stays the same\n`;
  const waits = /^\/dev\/tty\.(.+)$/.exec(port)?.[1];
  return waits === undefined ? "" : `  ${port} waits for a modem's carrier: use /dev/cu.${waits}\n`;
}

/** The rate of a port of this computer; the board that carries another's lines sees to that itself. */
const rateText = ({ port, baud }: BoardCable, after = ""): string =>
  gatewayOf(port) === undefined ? `${after} at ${String(baud)} baud` : "";

/** `tavi device plug`: which port one of its boards is on. */
async function plugBoard(options: ResolvedDataDirectory<DeviceCliOptions>, io: CliIo, host: DeviceCliHost, id: string): Promise<number> {
  const cable = { port: options.port ?? "", baud: options.baud ?? DEFAULT_CABLE_BAUD };
  return await changeHardware(
    options,
    io,
    host,
    { action: "plug", id, cable, ...definedOnly({ board: options.deviceBoard }) },
    (result) => {
      const plugged = result as HardwarePlugged;
      const { board, running, device } = plugged;
      print(
        io,
        options,
        plugged,
        `${board} of ${device.id} is the board on ${cable.port}${rateText(cable, ",")}\n${
          running ? "" : "  nothing reads that port yet: run `tavi door serve`\n"
        }${portAdvice(cable.port)}`,
      );
    },
  );
}

/** `tavi device plug` alone: the ports something may be plugged into. */
async function listPorts(options: ResolvedDataDirectory<DeviceCliOptions>, io: CliIo, host: DeviceCliHost): Promise<number> {
  return await changeHardware(options, io, host, { action: "ports" }, (result) => {
    const { ports } = result as HardwarePorts;
    print(
      io,
      options,
      { ports },
      ports.length === 0
        ? "nothing new is plugged into a serial port of this computer, nor into a board that carries others\n"
        : `${ports.join("\n")}\nto see which board is on one: tavi device plug <port>\n`,
    );
  });
}

/** The description in the file a sketch was built with. */
function descriptionIn(options: DeviceCliOptions): string {
  const path = resolve(options.manifestFile ?? "");
  let text: string;
  try {
    // Laid out for a person or not: what a board names is the digest of its one canonical form.
    text = canonicalJson(JSON.parse(readFileSync(path, "utf8")));
  } catch (error) {
    throw new TaviError("INVALID_INPUT", `cannot read ${path}: ${errorMessage(error)}`);
  }
  if (Buffer.byteLength(text) > MANIFEST_MAX_BYTES)
    throw new TaviError("INVALID_INPUT", `${path} is longer than ${String(MANIFEST_MAX_BYTES)} bytes: it is no description of a board`);
  return text;
}

/** `tavi device describe`: what a board that cannot send its description says it is. */
async function describeBoard(
  options: ResolvedDataDirectory<DeviceCliOptions>,
  io: CliIo,
  host: DeviceCliHost,
  id: string,
): Promise<number> {
  const board = options.deviceBoard ?? "";
  const text = descriptionIn(options);
  return await changeDevice(options, io, host, { action: "describe", id, board, text }, (device) => {
    const waits = device.manifests.some((one) => one.board === board && one.state !== "approved");
    return `${board} of ${id} is described${waits ? `: look at it with tavi device show ${id}, and approve it there` : ", and approved"}\n`;
  });
}

/** The same, of a board that waits on a cable. */
async function describeUnit(options: ResolvedDataDirectory<DeviceCliOptions>, io: CliIo, host: DeviceCliHost): Promise<number> {
  const text = descriptionIn(options);
  return await unitNamed(options, io, host, async (unit) =>
    changeHardware(options, io, host, { action: "describe-unit", unit: unit.id, text }, (result) =>
      print(io, options, result, `${unitName(unit)} is described: look at it, and let it in, with tavi device waiting\n`),
    ),
  );
}

const WAITS: Readonly<Record<HardwareManifest["state"], string>> = {
  approved: "approved",
  pending: "waits for you",
  changed: "changed, and waits for you",
};
/** `ear: Comfort coach (comfort-coach), by Example, waits for you`. */
const manifestLine = ({ board, declares, state }: HardwareManifest): string =>
  `${board === null ? "" : `${board}: `}${declares === undefined ? "a description this tavi cannot read" : madeAs(declares.device)}, ${WAITS[state]}`;

const MARKED = "  <- marked: it reads like an instruction, or hid characters";
/** As much of a digest as names one manifest. */
const DIGEST_SHOWN = 12;

/** What a device, a board of one or a unit says it is, as a person looks at it. */
function reviewText(review: HardwareManifestReview): string[] {
  const { declares, digest, texts, changes, alsoOn } = review;
  return [
    manifestLine(review),
    ...(declares === undefined ? [] : [`  declares ${offersText(declares)}`]),
    `  digest ${digest}${alsoOn.length === 0 ? "" : `, approved for ${alsoOn.join(", ")} too`}`,
    ...texts.map(({ at, text, marked }) => `  ${at}: "${manifestWords(text)}"${marked ? MARKED : ""}`),
    ...(changes === undefined
      ? []
      : [
          "  changed since the one in force:",
          ...changes.fields.map((change) => `    ${definitionChangeLine(change)}`),
          ...(changes.more === 0 ? [] : [`    and ${String(changes.more)} more`]),
        ]),
  ];
}

/** What is kept of a device that comes and goes, and of one that says which faults it has, and how to have it otherwise. */
const KEEPS =
  "Tavi keeps the last value of each of its readings, and when it was so, for a chat to tell while it is away. Whoever reads it learns when it was last in use";
const KEEPS_FAULTS =
  "Tavi keeps the faults it says it has, when each was read, and for a time those that are gone. The times show when it was in use";
/** The same of one that is not approved yet. */
const keptByIt = (review: HardwareManifestReview | undefined): readonly string[] => {
  const comes = review?.declares?.comes === true;
  const hasFaults = (review?.declares?.faults ?? []).length > 0;
  const off = ": --keep off keeps nothing";
  return [
    ...(comes ? [`  it comes and goes. ${KEEPS}${hasFaults ? "" : off}`] : []),
    ...(hasFaults ? [`  it says which faults it has. ${KEEPS_FAULTS}${off}`] : []),
  ];
};

/** How a device that comes and goes stands: since when it is away, when its person is told, and what is kept; and what is of one that says which faults it has. */
const awayLines = ({ id, comes, hasFaults, missedAfterDays, keepsSaid }: ServedDeviceInfo): readonly string[] =>
  comes === undefined && hasFaults === undefined
    ? []
    : [
        ...(comes === undefined ? [] : [`  it comes and goes${comes.awaySince === undefined ? "" : `: away since ${comes.awaySince}`}`]),
        ...(comes === undefined
          ? []
          : missedAfterDays === null
            ? ["  you are never told that it is away for long"]
            : [
                `  your heartbeat tells you, once, when it is away for more than ${String(missedAfterDays)} ${missedAfterDays === 1 ? "day" : "days"}, if your chats may read it`,
                ...(comes.untold === true
                  ? [
                      "  you are not told now, since your heartbeat is off or does not look at your devices: tavi heartbeat on, or Center → Heartbeat on the page",
                    ]
                  : []),
              ]),
        ...(hasFaults === undefined ? [] : [`  it says which faults it has: tavi device faults ${id}`]),
        `  ${keepsSaid ? `${[...(comes === undefined ? [] : [KEEPS]), ...(hasFaults === undefined ? [] : [KEEPS_FAULTS])].join(". ")}: tavi device away ${id} --keep off` : `nothing it said is kept once tavi serve stops: tavi device away ${id} --keep on`}`,
      ];

/** That of a device, or of one board of it, and how it is approved. */
function reviewLines(id: string, review: HardwareManifestReview): string[] {
  const { board, state, digest, texts } = review;
  return [
    ...reviewText(review),
    ...(state === "approved"
      ? []
      : [
          ...keptByIt(review),
          `  approve it with: tavi device approve ${id}${board === null ? "" : ` ${board}`} --digest ${digest.slice(0, DIGEST_SHOWN)}${texts.some(({ marked }) => marked) ? " --marked" : ""}`,
        ]),
  ];
}

const buttonLine = ({ button, say, lang, on }: DeviceButton): string =>
  `button ${button} asks "${say}"${lang === null ? "" : ` (${lang})`} when it is ${on === "tap" ? "pressed" : "held"}`;

/** What a board told of itself, or of what is before it. */
function noticedText({ kind, distanceMm, edge, upright }: NonNullable<HardwareReport["noticed"]>[number]): string {
  switch (kind) {
    case "range.distance":
      return distanceMm === undefined ? "nothing near" : `nearest thing ${String(Math.round(distanceMm / 10))} cm away`;
    case "range.cliff":
      return edge === true ? "no floor under it" : "a floor under it";
    case "motion.tilt":
      return upright === true ? "upright" : "tipped over";
    case "motion.pickup":
      return "picked up";
    case "motion.tap":
      return "tapped";
    case "motion.fall":
      return "fell";
  }
}

const figureText = (value: number, declared: string | undefined): string => {
  const { value: figure, unit: scaled } = makersFigure(value, declared);
  const unit = unitWords(scaled);
  return `${String(figure)}${unit === undefined ? "" : ` ${unit}`}`;
};

/** What a board says now: `temperatureC 21.5 at …; battery 80%, charging, signal -61 dBm, up 3600 s`. */
function nowText(report: HardwareReport | undefined): string {
  if (report === undefined) return "";
  const { readings, noticed = [], pressed, battery, lists = [], health } = report;
  return [
    ...readings.map(
      ({ quantity, id, unit, value, at, stale }) =>
        `${id ?? quantity} ${figureText(value, unit)} at ${at}${stale ? " (too old to go by)" : ""}`,
    ),
    ...noticed.map((one) => `${noticedText(one)} at ${one.at}`),
    ...(pressed === undefined ? [] : [`button ${pressed.button} pressed at ${pressed.at}`]),
    ...(battery === undefined ? [] : [`battery ${String(battery.pct)}%${battery.charging === true ? ", charging" : ""} at ${battery.at}`]),
    ...lists.map(
      ({ name, entries, added, changedAt }) =>
        `${name}: ${entries.join(", ") || "nothing"}${changedAt === undefined ? "" : ` (${added.length === 0 ? "changed" : `new: ${added.join(", ")}`} at ${changedAt})`}`,
    ),
    ...(health === undefined
      ? []
      : [
          [
            ...(health.batteryPct === undefined
              ? []
              : [`battery ${String(health.batteryPct)}%${health.charging === true ? ", charging" : ""}`]),
            ...(health.rssi === undefined ? [] : [`signal ${String(health.rssi)} dBm`]),
            ...(health.tempC === undefined ? [] : [`${String(health.tempC)} °C inside`]),
            ...(health.heapFree === undefined ? [] : [`${String(health.heapFree)} bytes free`]),
            `up ${String(health.uptime)} s`,
          ].join(", "),
        ]),
  ].join("; ");
}

/** How a device speaks, and what its chat may use. */
const speechLines = ({ id, language, voice, voiceCore }: ServedDeviceInfo): readonly string[] => [
  `${id}:`,
  `  language: ${language ?? "as the rest of your home"}`,
  `  voice: ${voice ?? "its language's own"}`,
  `  tools: ${voiceCore === null ? "as the rest of your home" : `only ${voiceCore.join(", ")}`}`,
];

const kindsSaid = (kinds: readonly HomeShow[]): string => kinds.map((kind) => (kind === HOME_POWER ? POWER_SAID : kind)).join(", ");
const showsLine = ({ id, shows, showsAsked }: ServedDeviceInfo): string => {
  const alone = showsAsked.length === 0 ? "" : " by itself";
  const lines = [
    `${id} shows ${shows.length === 0 ? `nothing of your home${alone}` : `of your home: ${kindsSaid(shows)}`}`,
    ...(showsAsked.length === 0 ? [] : [`once somebody asks it, and for five minutes: ${kindsSaid(showsAsked)}`]),
  ];
  const learns = shows.includes("presence") ? "Everybody who sees its screen learns" : "Everybody who asks it learns";
  const all = [...shows, ...showsAsked];
  if (all.includes("presence-day")) lines.push(`${learns} when somebody was home over the last 24 hours, and when nobody was.`);
  else if (all.includes("presence")) lines.push(`${learns} whether somebody is home now.`);
  if (all.includes("lights"))
    lines.push("Whoever is at its screen sees which lights of its room are on, and switches them if that is a touch screen.");
  if (all.includes(HOME_POWER))
    lines.push("Whoever asks it is told what the home, its rooms and its things draw and used, which says when somebody is in.");
  return `${lines.join("\n")}\n`;
};

const PERMIT_WORDS = {
  see: "knows it is there",
  read: "reads it",
  operate: "has it say, show and do things without asking",
  look: "looks through its camera without asking",
  configure: "changes its settings without asking",
  presence: "learns whether somebody is there",
  faults: "hears which faults it has, each by its day",
} as const satisfies Record<Permit, string>;
/** Whose chats may be told of a device: an admin's, a device's, and a member's of its faults alone. */
const permitLines = (id: string, permits: readonly HardwarePermit[]): string =>
  [
    `${id}:`,
    ...permits.map(({ holder, name, can }) => {
      const who = holder.kind === "device" && holder.id === id ? "its own chat" : `${name} (${holder.kind}:${holder.id})`;
      // Who reads it has its faults with it, and their times.
      const read = can.filter((one) => (one !== "see" || can.length === 1) && (one !== "faults" || !can.includes("read")));
      return `  ${who}: ${read.length === 0 ? "is told nothing of it" : read.map((one) => PERMIT_WORDS[one]).join(", ")}`;
    }),
    "",
  ].join("\n");

async function showDevice(options: ResolvedDataDirectory<DeviceCliOptions>, io: CliIo, host: DeviceCliHost, id: string): Promise<number> {
  const looked = await asksHardware(options, io, host)<DeviceFacts>({ action: "facts", id });
  if (!("result" in looked)) return looked.exit;
  const facts = looked.result;
  return await changeHardware(options, io, host, { action: "show", id }, (result, atOwner) => {
    const shown = result as HardwareShown;
    const { device, reviews } = shown;
    const lines = [
      `${device.id}, called ${device.name}${device.area === null ? "" : `, in ${device.area}`}`,
      ...(device.about === null ? [] : [`  ${device.about}`]),
      `  ${whoseText(shown.whose)}`,
      `  handle ${device.handle}, ${answersText(device.answers, atOwner)}, ${device.approves ? "approves on its screen" : "approves nothing"}`,
      `  its folder is ${device.folder}`,
      ...factsLines(facts).map((line) => `  ${line}`),
      ...awayLines(device),
      ...(device.language === null && device.voice === null && device.voiceCore === null ? [] : speechLines(device).slice(1)),
      ...(device.shows.length === 0 ? [] : [`  its screen shows of your home: ${kindsSaid(device.shows)}`]),
      ...(device.showsAsked.length === 0 ? [] : [`  and once somebody asks: ${kindsSaid(device.showsAsked)}`]),
      ...device.parts.flatMap(({ part, seenAt, goneAt, cable, controllers = [] }) => {
        const report = device.reports.find(({ board }) => board === part);
        const now = nowText(report);
        return [
          `  board ${part}${cable === null ? "" : `, on ${cable.port}${rateText(cable)}`}, ${seenAt === null ? "not here yet" : `last connected ${seenAt}`}`,
          ...(goneAt === null ? [] : [`    gone since ${goneAt}: it was reset, and has to join again`]),
          ...(now === "" ? [] : [`    ${now}`]),
          ...controllers.map((id) => `    controller ${id} passed its check: ${controllerSocket(device.folder, part, id)}`),
          ...(report?.names === undefined
            ? []
            : [
                `    names a description nobody has given yet, ${report.names.slice(0, DIGEST_SHOWN)}: tavi device describe ${device.id} ${part} <its description's file>`,
              ]),
        ];
      }),
      ...device.reports.filter(({ board }) => board === null).map((report) => `  ${nowText(report)}`),
      ...device.buttons.map((button) => `  ${buttonLine(button)}`),
      ...(reviews.length === 0 ? ["  it has not said what it is"] : reviews.flatMap((review) => reviewLines(device.id, review))),
    ];
    print(io, options, { ...shown, facts }, `${lines.join("\n")}\n`);
  });
}

/**
 * `tavi device approve`: each description that waits, or the one of that board. With `--digest` it is the one the person
 * looked at or none; without, what is approved is printed whole.
 */
async function approveDevice(
  options: ResolvedDataDirectory<DeviceCliOptions>,
  io: CliIo,
  host: DeviceCliHost,
  id: string,
): Promise<number> {
  let shown: HardwareShown | undefined;
  const looked = await changeHardware(options, io, host, { action: "show", id }, (result) => {
    shown = result as HardwareShown;
  });
  if (shown === undefined) return looked;
  const waiting = shown.reviews.filter(
    ({ board, state, digest }) =>
      state !== "approved" &&
      (options.deviceBoard === undefined || board === options.deviceBoard) &&
      digest.startsWith(options.digest ?? ""),
  );
  if (waiting.length === 0) {
    const which = `${id}${options.deviceBoard === undefined ? "" : `/${options.deviceBoard}`}`;
    io.stderr(
      `nothing of ${which}${options.digest === undefined ? "" : ` with the digest ${options.digest}`} waits for you: see tavi device show ${id}\n`,
    );
    return EXIT.resumeNotApplicable;
  }
  let device: ServedDeviceInfo | undefined;
  for (const review of waiting) {
    const { board, digest } = review;
    const code = await changeHardware(
      options,
      io,
      host,
      {
        action: "approve",
        id,
        digest,
        ...(board === null ? {} : { board }),
        ...definedOnly({ marked: options.marked, keepsSaid: options.keepsSaid }),
      },
      (result) => {
        ({ device } = result as HardwareChange);
        const said = [...reviewLines(id, { ...review, state: "approved" }), ...(keptByIt(review).length > 0 ? awayLines(device) : [])];
        // As each is, so that a refusal of the next leaves none unsaid.
        if (options.format !== "json") io.stdout(`${said.join("\n")}\n`);
      },
    );
    if (code !== EXIT.ok) return code;
  }
  if (options.format === "json") print(io, options, { device }, "");
  return EXIT.ok;
}

const answersText = (answers: boolean, atOwner: boolean): string =>
  answers ? "the owner answers" : atOwner ? "its endpoint is not open: see tavi serve's log" : "no owner answers: start tavi serve";

async function listDevices(options: ResolvedDataDirectory<DeviceCliOptions>, io: CliIo, host: DeviceCliHost): Promise<number> {
  return await changeHardware(options, io, host, { action: "list" }, (result, atOwner) => {
    const { devices } = result as HardwareList;
    print(
      io,
      options,
      { devices },
      devices.length === 0
        ? "no device is served by name: add one with tavi device add <id>\n"
        : devices
            .map(
              ({ id, name, area, approves, folder, answers, parts, manifests }) =>
                `${id}\t${name}${area === null ? "" : `, in ${area}`}\t${answersText(answers, atOwner)}\t${approves ? "approves on its screen" : "approves nothing"}\t${folder}${
                  parts.length === 0 ? "" : `\tboards: ${parts.map(({ part }) => part).join(", ")}`
                }${manifests.map((one) => `\t${manifestLine(one)}`).join("")}\n`,
            )
            .join(""),
    );
  });
}

/** How the device folder stands, as the owner checks it at start (`openDeviceEndpoint`). */
interface FolderReport {
  readonly path: string;
  readonly exists: boolean;
  /** Its mode and group; absent on Windows, where the folder is this account's alone. */
  readonly mode?: string;
  readonly group?: string;
  /** Why the owner would refuse it; absent when it would not. */
  readonly problem?: string;
}

const NOT_A_FOLDER = "not a folder";
const ANOTHER_USERS = "another user's: run this as the owner's user";

/** Why a Windows owner would refuse the folder at `path`: the rule `openDeviceEndpoint` holds it to there. */
function windowsFolderProblem(path: string, stats: Stats): string | undefined {
  if (stats.isSymbolicLink() || !stats.isDirectory()) return NOT_A_FOLDER;
  if (!ownedHere(path, stats)) return ANOTHER_USERS;
  const shared = privacyProblem(path, stats);
  return shared === undefined ? undefined : `open to other users (${shared}): ${privateRemedy(path, "directory")}`;
}

/** The folder's access as `setup` and `status` print it: its mode and group, or on Windows whose it is. */
function folderAccess(folder: FolderReport): string {
  if (folder.mode === undefined) return folder.problem === undefined ? "this account's alone" : "not this account's alone";
  return `mode ${folder.mode}, group ${folder.group ?? "?"}`;
}

function folderReport(path: string): FolderReport {
  let stats: Stats;
  try {
    stats = lstatSync(path);
  } catch {
    return {
      path,
      exists: false,
      problem: `missing: tavi device setup${process.platform === "win32" ? "" : " --group <sidecar group>"} makes it`,
    };
  }
  if (process.platform === "win32") {
    const problem = windowsFolderProblem(path, stats);
    return { path, exists: true, ...(problem === undefined ? {} : { problem }) };
  }
  const mode = (stats.mode & 0o777).toString(8);
  const group = groupNameOf(stats.gid);
  const problem =
    stats.isSymbolicLink() || !stats.isDirectory()
      ? NOT_A_FOLDER
      : typeof process.getuid === "function" && stats.uid !== process.getuid()
        ? ANOTHER_USERS
        : (stats.mode & 0o027) !== 0
          ? `open to other users or writable by its group: chmod 750 ${path}`
          : undefined;
  return { path, exists: true, mode, group, ...(problem === undefined ? {} : { problem }) };
}

async function setup(options: ResolvedDataDirectory<DeviceCliOptions>, io: CliIo, host: DeviceCliHost): Promise<number> {
  if (host.platform === "win32" && options.group !== undefined)
    throw new TaviError("INVALID_INPUT", "--group is for Linux and macOS: on Windows the sidecar runs as the owner's own account");
  // The models are the sidecar's, fetched as its account; the folder is the owner's, set up as its. With only a
  // manifest, setup fetches models and leaves the folder alone.
  const folderStep = options.manifest === undefined || options.group !== undefined || options.deviceDirectory !== undefined;
  const folder = folderStep ? prepareFolder(options) : undefined;
  const modelsDirectory = options.modelsDirectory ?? DEFAULT_MODELS_DIRECTORY;
  const models =
    options.manifest === undefined ? undefined : await fetchModels(modelsDirectory, readModelManifest(options.manifest), host.fetch);
  const lines = [
    ...(folder === undefined
      ? []
      : [
          `device folder ${folder.path}: ${folder.made ? "made" : "kept"}, ${folderAccess(folder)}`,
          ...(options.group === undefined && host.platform !== "win32"
            ? ["  its group is the sidecar's: pass --group <name> to set it"]
            : []),
        ]),
    ...(models === undefined
      ? ["models: none fetched (pass --manifest <file>)"]
      : models.map(
          (model) =>
            `model ${model.name}: ${model.fetched ? "fetched and checked" : "already in place"} (${join(modelsDirectory, model.file)})`,
        )),
  ];
  print(
    io,
    options,
    { ...(folder === undefined ? {} : { folder }), ...(models === undefined ? {} : { models, modelsDirectory }) },
    `${lines.join("\n")}\n`,
  );
  return EXIT.ok;
}

/** Makes the device folder `0750`, the owner's, with the sidecar's group when one is named; on Windows, this account's alone. */
function prepareFolder(options: ResolvedDataDirectory<DeviceCliOptions>): FolderReport & { readonly made: boolean } {
  const path = deviceDirectoryOf(options);
  let made = false;
  try {
    lstatSync(path);
  } catch {
    try {
      mkdirSync(path, { recursive: true, mode: 0o750 });
    } catch (error) {
      throw new TaviError("NOT_AUTHORIZED", `could not make ${path} (${errorMessage(error)}): the owner's unit makes it at each start`);
    }
    made = true;
  }
  const before = folderReport(path);
  if (before.problem === NOT_A_FOLDER) throw new TaviError("INVALID_INPUT", `${path} is not a folder`);
  if (before.problem === ANOTHER_USERS)
    throw new TaviError("NOT_AUTHORIZED", `${path} is another user's: run tavi device setup as the user the owner runs as`);
  if (process.platform === "win32") {
    makePrivateDirectory(path);
    return { ...folderReport(path), made };
  }
  chmodSync(path, 0o750);
  if (options.group !== undefined) {
    const gid = groupIdOf(options.group);
    if (gid === undefined) throw new TaviError("INVALID_INPUT", `there is no group ${options.group}: create the sidecar's account first`);
    try {
      chownSync(path, -1, gid);
    } catch (error) {
      throw new TaviError(
        "NOT_AUTHORIZED",
        `${path} could not be given group ${options.group} (${errorMessage(error)}): the owner's user must be in that group (sudo usermod -aG ${options.group} "$USER", then log in again)`,
      );
    }
  }
  return { ...folderReport(path), made };
}

async function status(options: ResolvedDataDirectory<DeviceCliOptions>, io: CliIo, host: DeviceCliHost): Promise<number> {
  const path = deviceDirectoryOf(options);
  const folder = folderReport(path);
  let endpoint: { readonly answers: boolean; readonly settings?: DeviceSettingsResult; readonly error?: string };
  try {
    endpoint = { answers: true, settings: await host.askSettings(path) };
  } catch (error) {
    endpoint = { answers: false, error: errorMessage(error) };
  }
  const modelsDirectory = options.modelsDirectory ?? DEFAULT_MODELS_DIRECTORY;
  const models: { readonly name: string; readonly file: string; readonly state: ModelState }[] = [];
  if (options.manifest !== undefined) {
    for (const model of readModelManifest(options.manifest).models)
      models.push({ name: model.name, file: model.file, state: await modelStateOf(modelsDirectory, model) });
  }
  const settings = endpoint.settings;
  // How its spoken turns have gone, from the owner's log in its state folder, and the board itself, as `tavi doctor` sees it.
  const stateFolder = deviceStateDirectoryOf(options);
  const logged = await readDeviceStages(stateFolder).then(
    (turns) => ({ ok: true as const, summary: stageSummary(turns) }),
    (error: unknown) => ({ ok: false as const, error: errorMessage(error) }),
  );
  const stages = logged.ok ? logged.summary : { error: logged.error };
  const decided =
    options.decisions === true
      ? await readDeviceDecisions(stateFolder, DECISIONS_SHOWN).then(
          (decisions) => ({ ok: true as const, decisions }),
          (error: unknown) => ({ ok: false as const, error: errorMessage(error) }),
        )
      : undefined;
  const board = await host.board();
  const lines = [
    `device folder ${path}: ${folder.exists ? folderAccess(folder) : "missing"}${folder.problem === undefined || !folder.exists ? "" : ` — ${folder.problem}`}`,
    endpoint.answers
      ? "owner: answers on the device endpoint"
      : `owner: does not answer on the device endpoint (${endpoint.error ?? "no answer"}); is tavi serve --profile device running?`,
    ...(settings === undefined
      ? []
      : [
          `language: ${settings.language}`,
          `turn-taking: listens ${String(settings.followUpMs)} ms after speaking; an utterance ends after ${String(settings.endpointMs)} ms of silence (${String(settings.questionEndpointMs)} ms after a question)`,
          ...(settings.simulated === true ? ["simulating: started with --simulate, so a test may force the board's load"] : []),
          ...(settings.qos === undefined
            ? []
            : [
                `board's load: ${settings.qos.level}${settings.qos.forced === true ? " (forced by tavi device simulate-qos; board lets it go)" : ""}`,
              ]),
        ]),
    ...models.map((model) => `model ${model.name}: ${MODEL_STATE_LINES[model.state]}`),
    ...(logged.ok ? stageLines(logged.summary) : [`spoken turns: the owner's log could not be read (${logged.error})`]),
    ...(settings?.scheduler === undefined
      ? []
      : [
          `model scheduler: background calls wait ${String(settings.scheduler.idleMs / 1000)} s after a chat; ${String(settings.scheduler.waiting)} waiting, ${String(settings.scheduler.preempted)} taken back by a chat, ${String(settings.scheduler.forced)} run past their longest wait`,
        ]),
    ...(settings?.motion === undefined ? [] : [motionLine(settings.motion)]),
    ...(settings?.sensors === undefined ? [] : sensorLines(settings.sensors, board.clockSynced)),
    ...(settings === undefined ? [] : hintLines(settings)),
    ...(decided === undefined ? [] : decisionLines(decided)),
    ...(board.clockSynced === undefined ? [] : [`clock: ${board.clockSynced ? "synchronised" : "not synchronised"}`]),
    ...(board.power === undefined
      ? []
      : [
          `power: ${board.power.now.length === 0 && board.power.sinceBoot.length === 0 ? "fine" : `now ${board.power.now.join(", ") || "fine"}; since boot ${board.power.sinceBoot.join(", ") || "fine"}`}`,
        ]),
  ];
  print(
    io,
    options,
    {
      folder,
      endpoint,
      stages,
      board,
      ...(options.manifest === undefined ? {} : { models, modelsDirectory }),
      ...(decided === undefined ? {} : { decisions: decided.ok ? decided.decisions : { error: decided.error } }),
    },
    `${lines.join("\n")}\n`,
  );
  const healthy = folder.exists && folder.problem === undefined && endpoint.answers && models.every((model) => model.state === "ok");
  return healthy ? EXIT.ok : EXIT.unavailable;
}

/** The motion controller's line as `tavi device status` prints it: attached, its version, and on version 3 its liveness. */
export function motionLine(motion: DeviceMotionStatus): string {
  const lost = motion.lostFrames > 0 ? `; ${String(motion.lostFrames)} of its frames lost` : "";
  if (!motion.attached) return [`motion controller: not attached${lost}`, ...motionEventLines(motion.events)].join("\n");
  const parts = [`protocol version ${String(motion.version)}`];
  if (motion.roundTripMs !== undefined) parts.push(`a beat answered in ${String(motion.roundTripMs)} ms`);
  if (motion.deadmanMs !== undefined) parts.push(`stops on its own after ${String(motion.deadmanMs)} ms of silence`);
  return [`motion controller: attached, ${parts.join(", ")}${lost}`, ...motionEventLines(motion.events)].join("\n");
}

/** What the controller reported of being touched, a line under the controller's: each event, how often, when last. */
function motionEventLines(events: DeviceMotionStatus["events"]): readonly string[] {
  if (events === undefined || events.length === 0) return [];
  return [`  reported: ${events.map(({ event, count, last }) => `${event} ${String(count)}× (last ${last})`).join(", ")}`];
}

/** How many of the owner's last sensor decisions `tavi device status --decisions` shows. */
const DECISIONS_SHOWN = 20;

/** The owner's last sensor decisions, in words, as `tavi device status --decisions` prints them. */
function decisionLines(
  decided: { readonly ok: true; readonly decisions: readonly SensorDecisionLine[] } | { readonly ok: false; readonly error: string },
): readonly string[] {
  if (!decided.ok) return [`sensor decisions: the owner's log could not be read (${decided.error})`];
  if (decided.decisions.length === 0) return ["sensor decisions: none yet"];
  return [
    `sensor decisions (the last ${String(decided.decisions.length)}):`,
    ...decided.decisions.map((line) => `  ${decisionWords(line)}`),
  ];
}

/** What the device's sensors sent, per source, and the quiet hours, as `tavi device status` prints them. */
export function sensorLines(sensors: DeviceSensorStatus, clockSynced: boolean | undefined): readonly string[] {
  const quiet =
    sensors.quietHours === undefined
      ? "sensors: no quiet hours"
      : `sensors: quiet ${sensors.quietHours.start}-${sensors.quietHours.end}${clockSynced === false ? " (the clock is not synchronised, so these hours may be off)" : ""}`;
  return [
    quiet,
    ...(sensors.muted === true
      ? ["  muted: the owner hears nothing until the sidecar reports mute.off (the switch, or tavi device simulate sensor:mute.off)"]
      : []),
    ...(sensors.paused === true ? ["  paused: only an alarm starts anything until you say to resume the sensors"] : []),
    ...(sensors.capabilities === undefined ? [] : [`  the sidecar reports: ${sensors.capabilities.join(", ") || "nothing"}`]),
    ...(sensors.sources.length === 0
      ? ["  nothing received yet"]
      : sensors.sources.map(
          (counts) =>
            `  ${counts.source}: ${String(counts.received)} received, ${String(counts.started)} started; held back: ${String(counts.debounced)} too soon, ${String(counts.rateLimited)} too often, ${String(counts.quiet)} quiet hours, ${String(counts.notWanted)} not wanted, ${String(counts.flooded)} flooded, ${String(counts.unknown)} unknown${(counts.badData ?? 0) > 0 ? `, ${String(counts.badData)} with data their kind does not carry` : ""}${counts.lastSeen === undefined ? "" : `; last ${counts.lastSeen}`}`,
        )),
    ...ignoredSpeechLines(sensors.ignoredSpeech),
  ];
}

/** Speech the owner did not act on for where it came from, as `tavi device status` prints it: by sector, then by beam. */
function ignoredSpeechLines(ignored: DeviceSensorStatus["ignoredSpeech"]): readonly string[] {
  if (ignored === undefined || ignored.total === 0) return [];
  const parts = [
    ...ignored.sectors.map(
      (sector) =>
        `${String(sector.count)} from ${String(sector.fromDeg)}°..${String(sector.toDeg)}°${sector.label === undefined ? "" : ` (${sector.label})`}`,
    ),
    ...(ignored.beams === 0 ? [] : [`${String(ignored.beams)} on ignored beams`]),
  ];
  return [`  speech ignored for its direction: ${String(ignored.total)} since the owner started (${parts.join(", ")})`];
}

/** The recognition hints as `tavi device status` prints them: how many, whether the sidecar takes them, and any cut. */
function hintLines(settings: DeviceSettingsResult): readonly string[] {
  const count = settings.hints?.phrases.length ?? 0;
  if (count === 0 && settings.hintsCut === undefined && settings.hintsRefused === undefined) return [];
  const taken =
    settings.hintsTaken === undefined ? "" : settings.hintsTaken ? ", the sidecar takes them" : ", the sidecar does not say it takes them";
  const cut = settings.hintsCut === undefined ? "" : `; ${String(settings.hintsCut)} left out for the bounds (64 hints, 4 KiB)`;
  const refused =
    settings.hintsRefused === undefined ? "" : `; ${String(settings.hintsRefused)} refused as not names (tavi config get voice.hints)`;
  return [`hints: ${String(count)} sent${taken}${cut}${refused}`];
}

/** A stage's p50 and p95 as `tavi device status` prints them, over the turns the owner logged. */
function stageLines(stages: ReturnType<typeof stageSummary>): readonly string[] {
  if (stages.turns === 0) return ["spoken turns: none logged yet"];
  const of = (name: string, stage: { readonly p50: number; readonly p95: number } | undefined) =>
    stage === undefined ? [] : [`  ${name}: p50 ${String(stage.p50)} ms, p95 ${String(stage.p95)} ms`];
  const models = stages.turns - stages.intents;
  return [
    // Fast intents apart from the model's turns: they answer in milliseconds, and would hide a slow model (SER8 DEV-10).
    `spoken turns (the last ${String(stages.turns)}): ${String(models)} answered by the model, ${String(stages.intents)} fast intent${stages.intents === 1 ? "" : "s"}`,
    ...of("a fast intent's answer", stages.intentDone),
    ...of("silence that ended the utterance (device)", stages.endpoint),
    ...of("end of speech to first audio (device)", stages.firstAudio),
    ...of("transcript after end of speech (device)", stages.stt),
    ...of("to the first filler", stages.firstFiller),
    ...of("to the first word said", stages.firstSpeech),
    ...of("to the end", stages.done),
    ...of("silent after being talked over (device)", stages.flush),
    ...of("the camera's answer to a look", stages.capture),
    ...of("reading the prompt of a turn that looked (local model)", stages.lookPrompt),
    ...(stages.lookTokens === undefined
      ? []
      : [
          `  the prompt read in a turn that looked (local model): p50 ${String(stages.lookTokens.p50)} tokens, p95 ${String(stages.lookTokens.p95)} tokens`,
        ]),
  ];
}

const MODEL_STATE_LINES: Readonly<Record<ModelState, string>> = {
  ok: "in place",
  missing: "missing",
  mismatch: "checksum does not match",
  unreadable: "not readable by this user: the folder is the sidecar's account's (run as it, or add this user to its group)",
};

function needsAlsa(host: DeviceCliHost, action: string): void {
  if (host.platform !== "linux")
    throw new TaviError(
      "UNSUPPORTED",
      `device ${action} uses ALSA (arecord and aplay), which a spoken device has on Linux; this is ${host.platform}`,
    );
}

const alsaArgs = (options: DeviceCliOptions): string[] => (options.alsaDevice === undefined ? [] : ["-D", options.alsaDevice]);

async function testMic(options: DeviceCliOptions, io: CliIo, host: DeviceCliHost): Promise<number> {
  needsAlsa(host, "test-mic");
  const seconds = options.seconds ?? DEFAULT_MIC_TEST_SECONDS;
  if (options.format !== "json") io.stderr(`Listening for ${String(seconds)} s: say something…\n`);
  // To stdout, so the recording stays in memory and is gone once measured.
  const recorded = await alsaTool(host, "arecord", [
    ...alsaArgs(options),
    "-q",
    "-f",
    "S16_LE",
    "-r",
    String(SAMPLE_RATE),
    "-c",
    "1",
    "-t",
    "wav",
    "-d",
    String(seconds),
    "-",
  ]);
  const samples = samplesOf(recorded);
  if (samples === undefined || samples.length === 0) throw new TaviError("UNAVAILABLE", "arecord gave no recording");
  const level = levelOf(samples);
  const verdict = micVerdict(level);
  print(
    io,
    options,
    { ...jsonLevel(level), verdict },
    `heard: peak ${dbText(level.peakDbfs)}, average ${dbText(level.rmsDbfs)} — ${verdictText[verdict]}\n`,
  );
  return verdict === "silent" ? EXIT.unavailable : EXIT.ok;
}

async function testSpeaker(options: DeviceCliOptions, io: CliIo, host: DeviceCliHost): Promise<number> {
  needsAlsa(host, "test-speaker");
  await alsaTool(host, "aplay", [...alsaArgs(options), "-q", "-"], toneWav());
  print(
    io,
    options,
    { played: true },
    "played a one-second tone: if you heard nothing, check the speaker, its volume (alsamixer) and --alsa-device\n",
  );
  return EXIT.ok;
}

async function alsaTool(host: DeviceCliHost, command: string, args: readonly string[], input?: Buffer): Promise<Buffer> {
  let result: Awaited<ReturnType<AudioRunner>>;
  try {
    result = await host.audio(command, args, input);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT")
      throw new TaviError("UNAVAILABLE", `${command} is not installed: sudo apt install alsa-utils`);
    throw error;
  }
  if (result.code !== 0) throw new TaviError("UNAVAILABLE", `${command} failed${result.stderr === "" ? "" : `: ${result.stderr}`}`);
  return result.stdout;
}

type MicVerdict = "silent" | "clipping" | "ok";

function micVerdict(level: Level): MicVerdict {
  if (level.rmsDbfs < SILENT_RMS_DBFS) return "silent";
  return level.peakDbfs >= CLIPPING_PEAK_DBFS ? "clipping" : "ok";
}

const verdictText: Record<MicVerdict, string> = {
  silent: "nothing was heard: check the microphone, its capture level (alsamixer) and --alsa-device",
  clipping: "it was too loud and clipped: turn the capture level down",
  ok: "the microphone works",
};

const dbText = (db: number): string => (Number.isFinite(db) ? `${String(db)} dBFS` : "silence");
const jsonLevel = (level: Level) => ({
  peakDbfs: Number.isFinite(level.peakDbfs) ? level.peakDbfs : null,
  rmsDbfs: Number.isFinite(level.rmsDbfs) ? level.rmsDbfs : null,
});

/** `simulate`: the sidecar's side of the loop, with fake engines, against the owner that answers in the device folder. */
async function simulate(options: ResolvedDataDirectory<DeviceCliOptions>, io: CliIo, host: DeviceCliHost): Promise<number> {
  const outDirectory = options.outDirectory ?? "";
  // Read before the owner is asked anything: a script that does not parse leaves nothing half done.
  const utterances =
    options.script === undefined
      ? (options.utterances ?? [])
      : readSimulatorScript(options.script, (name) => /\.wav$/i.test(name) || sensorOf(name) !== undefined || touchOf(name) !== undefined);
  let client: IpcClient;
  try {
    client = await host.connect(deviceDirectoryOf(options));
  } catch (error) {
    throw new TaviError(
      "UNAVAILABLE",
      `no owner answers on the device endpoint (${errorMessage(error)}): start tavi serve --profile device`,
    );
  }
  // A simulated screen speaks on a connection of its own, as a screen beside the sidecar does.
  let screenClient: IpcClient | undefined;
  /** The connections made again after the owner closed one: each is closed at the end, as the first is. */
  const reconnected: IpcClient[] = [];
  // Ctrl-C or a stop ends the run with its transcript written, not silently (SER8 DEV-1).
  const stopping = new AbortController();
  const stopListening = onInterrupt(() => stopping.abort());
  try {
    if (options.display !== undefined) screenClient = await host.connect(deviceDirectoryOf(options), "display");
    const run = await simulateDevice(client, {
      utterances,
      outDirectory,
      stopped: stopping.signal,
      ...(options.approve === undefined ? {} : { approve: options.approve }),
      ...definedOnly({
        interruptAfter: options.interruptAfter,
        camera: options.camera,
        cameraDelayMs: options.cameraDelayMs,
        cameraAgeMs: options.cameraAgeMs,
        cameraCode: options.cameraCode,
        cues: options.cues,
        measuredTrack: options.measuredTrack,
        partials: options.partials,
        eventTimeoutMs: options.withinMs,
      }),
      // As a sidecar does: when the owner closes the connection, the folder's discovery file and cookie are read again.
      reconnect: async () => {
        const again = await host.connect(deviceDirectoryOf(options));
        reconnected.push(again);
        return again;
      },
      ...(screenClient === undefined || options.display === undefined
        ? {}
        : { screen: { client: screenClient, capabilities: SIMULATED_SCREEN_CAPABILITIES[options.display] } }),
    });
    print(
      io,
      options,
      run,
      [
        `the device speaks ${run.settings.language}; it said "${run.settings.phrases.startingUp}"`,
        ...run.turns.flatMap((turn, index) => simulatedTurnLines(turn, index + 1)),
        ...(run.looks === undefined ? [] : [`the camera took ${String(run.looks)} picture${run.looks === 1 ? "" : "s"}`]),
        `its speech is in ${outDirectory}, and what was heard and said in ${join(outDirectory, "transcript.txt")}`,
      ].join("\n") + "\n",
    );
    return run.turns.some((turn) => turn.ended === "failed") ? EXIT.unavailable : EXIT.ok;
  } finally {
    stopListening();
    await screenClient?.close();
    for (const again of reconnected) again.close();
    await client.close();
  }
}

function simulatedTurnLines(turn: SimulatedTurn, index: number): string[] {
  const how =
    turn.kind === "sensor"
      ? turn.ignored !== undefined
        ? `started nothing (${turn.ignored})`
        : turn.effects !== undefined
          ? `answered with no turn${turn.effects.length === 0 ? "" : ` (${turn.effects.join(", ")})`}`
          : turn.muted === true
            ? "noted, muted"
            : // Listening is news only when the switch was turned off; a door contact or a reading is only noted (SER8 DEV-18).
              turn.heard === "mute.off"
              ? "noted, listening"
              : "noted"
      : turn.kind === "intent"
        ? `answered at once (${turn.intent ?? "intent"})`
        : turn.kind === "muted"
          ? "refused: the microphone is off"
          : turn.kind === "ignored"
            ? `not acted on (${turn.ignored ?? "direction"}: ${turn.ignored === HEARD_ELSEWHERE ? "another device heard the same words first" : "it came from a direction the workspace ignores"})`
            : turn.kind === "touch"
              ? turn.touched?.accepted === true
                ? "a touch the owner took"
                : `a touch the owner refused (${turn.touched?.reason ?? "no reason"})`
              : `a turn that ${turn.ended === undefined ? "had already ended" : turn.ended}`;
  return [
    `${String(index).padStart(2, "0")} ${turn.kind === "touch" ? `touched ${turn.heard}` : turn.from.startsWith(SENSOR_PREFIX) ? `sensed ${turn.heard}` : `heard "${turn.heard}"`}: ${how}`,
    ...(turn.failure === undefined ? [] : [`   ${turn.failure.code}: ${turn.failure.message}`]),
    ...turn.spoken.map((chunk) => `   said "${chunk}"`),
    ...(turn.languages === undefined || turn.languages.length < 2 ? [] : [`   spoke ${turn.languages.join(", then ")}`]),
    ...(turn.bargeIn === undefined
      ? []
      : [
          `   "${turn.bargeIn.heard}" over the reply${
            turn.bargeIn.at === undefined
              ? ""
              : ` (paused at chunk ${String(turn.bargeIn.at.chunkIndex)}, character ${String(turn.bargeIn.at.chars)})`
          }: ${turn.bargeIn.interrupted ? "stopped it" : `${turn.bargeIn.at === undefined ? "kept talking" : "resumed"} (${turn.bargeIn.reason ?? "not stopped"})`}`,
        ]),
    // Reports are told when they say something: sent late, or one stopped partway or not recorded.
    ...(turn.reports === undefined || (turn.reportedLate !== true && turn.reports.every((report) => report.done && report.recorded))
      ? []
      : [
          `   reported${turn.reportedLate === true ? " after the turn" : ""} ${turn.reports
            .map(
              (report) =>
                `chunk ${String(report.chunkIndex)}${report.done ? "" : ` to character ${String(report.chars ?? 0)}`}${report.recorded ? "" : " (not recorded)"}`,
            )
            .join(", ")}`,
        ]),
    ...(turn.timed === undefined ? [] : [`   its timings ${turn.timed ? "were recorded" : "were not recorded"}`]),
    ...(turn.overMissed === true ? ["   the speech scripted over the reply was never said: the reply had no such chunk"] : []),
    ...turn.approvals.flatMap((approval) => [
      `   ${approval.tool}: ${approval.approved ? "approved" : "declined"} by ${approval.by === "button" ? "the button" : approval.by === "touch" ? "a touch on the screen" : "voice"}`,
      ...(approval.touches ?? []).map((touch) => `     ${touch}`),
    ]),
  ];
}

/** `device settings` on the device endpoint, with the device's own cookie, as the sidecar asks it. */
async function askSettingsOnEndpoint(directory: string): Promise<DeviceSettingsResult> {
  const client = await connectToDevice(directory);
  try {
    const answer = await client.request("device", { action: "settings" }, "device-status");
    if (!answer.ok) throw new TaviError("UNAVAILABLE", answer.error?.message ?? "the owner refused");
    return answer.result as DeviceSettingsResult;
  } finally {
    await client.close();
  }
}

/** Stands in for the actuator controller until a signal stops it, saying each goal and how it ended. */
/** How long `--reboot` waits for the board to be reset by hand. */
const REBOOT_WAIT_MS = 15_000;

/** `tavi device check-controller <path>`: the firmware's conformance, measured; exit 4 when it does not conform. */
async function checkControllerCommand(options: ResolvedDataDirectory<DeviceCliOptions>, io: CliIo): Promise<number> {
  const path = resolve(options.controllerPath ?? "");
  const atDoor = existsSync(path) ? undefined : gatewayOf(options.controllerPath ?? "");
  if (atDoor !== undefined) return await checkControllerAtDoor(options, io, atDoor);
  const report = await checkController(path, {
    ...(options.baud === undefined ? {} : { baud: options.baud }),
    ...(options.reboot === undefined ? {} : { rebootWithinMs: REBOOT_WAIT_MS }),
    // What it is doing goes to stderr, so --format json's stdout stays one document.
    say: (line) => io.stderr(`${line}\n`),
  });
  print(io, options, report, `${controllerReportText(report)}\n`);
  return report.ok ? EXIT.ok : EXIT.unavailable;
}

/**
 * `tavi device check-controller <device>/<board>/<controller>`: one a board at the door carries, checked across the network it
 * is on. The owner is told how it ended: only one that passed is served to `tavi serve --motion-controller`.
 */
async function checkControllerAtDoor(
  options: ResolvedDataDirectory<DeviceCliOptions>,
  io: CliIo,
  { deviceId, part, client: id }: NonNullable<ReturnType<typeof gatewayOf>>,
): Promise<number> {
  const name = controllerName(deviceId, part, id);
  const folder = namedDeviceFolder(options.dataDirectory, deviceId);
  const path = controllerCheckSocket(folder, part, id);
  if (process.platform === "win32") {
    io.stderr("device: on Windows Tavi moves nothing that a board at the door carries\n");
    return EXIT.unavailable;
  }
  if (!existsSync(path)) {
    io.stderr(
      `device: ${name} is not at the door: is \`tavi door serve\` running, the board connected, and that the name of its controller?\n`,
    );
    return EXIT.unavailable;
  }
  let stopMs: number | undefined;
  const note = async (passed: boolean): Promise<number | undefined> =>
    await attachToOwner(
      options.dataDirectory,
      "door",
      { action: "controller", deviceId, part, id, passed },
      io,
      () => EXIT.ok,
      undefined,
      (result) => void ({ stopMs } = DoorControllerResultSchema.parse(result)),
    );
  let began = false;
  const report = await checkController(path, {
    networked: true,
    // An earlier pass ends as this check begins: whatever cuts it short, it is not served on what was true before.
    begins: async () => {
      const noted = await note(false);
      if (noted === undefined) return { barred: "nothing was moved: no owner is running to note how it ends" };
      if (noted !== EXIT.ok) return { barred: "nothing was moved: the owner would not note how it ends" };
      began = true;
      io.stderr("it needs an emergency stop that cuts its power in hardware: have it at hand, for it moves now\n");
      return { stopMs };
    },
    ...(options.reboot === undefined ? {} : { rebootWithinMs: REBOOT_WAIT_MS }),
    say: (line) => io.stderr(`${line}\n`),
  });
  print(io, options, report, `${controllerReportText(report)}\n`);
  // One that said nothing was not judged: the owner may have it now, or its board be gone.
  if (report.controller === undefined) {
    io.stderr(
      "device: nothing is noted of it. If a `tavi serve` moves it, start that again without --motion-controller, and check it then\n",
    );
    return EXIT.unavailable;
  }
  if (!began) {
    io.stderr("device: start `tavi serve` without --motion-controller, and check again\n");
    return EXIT.unavailable;
  }
  if (!report.ok) {
    io.stderr(`${name} is not served to \`tavi serve\` until a check of it passes\n`);
    return EXIT.unavailable;
  }
  const noted = await note(true);
  if (noted === EXIT.ok) {
    io.stderr(
      `start \`tavi serve\` with --motion-controller ${controllerSocket(folder, part, id)} for Home to move it. The head of a device is pointed by name from a chat too, once you approved that it has one\n`,
    );
    return EXIT.ok;
  }
  io.stderr("device: it passed, but that could not be noted: start `tavi serve` without --motion-controller, and check again\n");
  return noted ?? EXIT.unavailable;
}

/** `tavi device check-display <path>`: a screen's conformance, as a person touches it when asked; exit 4 when it does not conform. */
async function checkDisplayCommand(options: DeviceCliOptions, io: CliIo): Promise<number> {
  const path = resolve(options.controllerPath ?? "");
  const report = await checkDisplay(path, {
    ...(options.baud === undefined ? {} : { baud: options.baud }),
    // What it is doing, and what it asks of the person at the screen, goes to stderr: --format json's stdout stays one document.
    say: (line, ask) => io.stderr(`${ask === undefined ? line : `> ${line}`}\n`),
  });
  print(io, options, report, `${displayReportText(report)}\n`);
  return report.ok ? EXIT.ok : EXIT.unavailable;
}

/** `tavi device check-manifest <file>`: a manifest as a server would read it; exit 4 when it would be refused. */
function checkManifestCommand(options: DeviceCliOptions, io: CliIo): number {
  const path = resolve(options.manifestFile ?? "");
  let bytes: Uint8Array;
  try {
    bytes = readFileSync(path);
  } catch (error) {
    throw new TaviError("INVALID_INPUT", `cannot read ${path}: ${errorMessage(error)}`);
  }
  const report = checkManifest(path, bytes);
  print(io, options, report, `${manifestReportText(report)}\n`);
  return report.ok ? EXIT.ok : EXIT.unavailable;
}

/** `tavi device simulate-qos <level|board>`: forces the board's load on an owner started with `--simulate`. */
async function simulateQos(options: ResolvedDataDirectory<DeviceCliOptions>, io: CliIo): Promise<number> {
  const level = options.qosLevel;
  if (level === undefined) return EXIT.usage;
  const answered = await attachToOwner(
    options.dataDirectory,
    "device",
    { action: "simulate", qos: level === "board" ? null : level },
    io,
    undefined,
    undefined,
    (result) => {
      const { qos, forced } = result as DeviceSimulateResult;
      if (options.format === "json") io.stdout(`${JSON.stringify(result, null, 2)}\n`);
      else io.stdout(forced ? `The board's load is forced to ${qos}.\n` : `The board's own load is read again: ${qos} now.\n`);
    },
  );
  if (answered !== undefined) return answered;
  io.stderr("device simulate-qos: no owner is running; start it with tavi serve --profile device --simulate\n");
  return EXIT.unavailable;
}

/** `tavi device simulate-clock --set <time> | --advance <ms> | --reset`: steps the clock of an owner started with `--simulate`. */
async function simulateClock(options: ResolvedDataDirectory<DeviceCliOptions>, io: CliIo): Promise<number> {
  const { clockSet, clockAdvanceMs, clockReset } = options;
  const step =
    clockReset === true
      ? { reset: true as const }
      : clockSet !== undefined
        ? { set: clockSet }
        : clockAdvanceMs !== undefined
          ? { advanceMs: clockAdvanceMs }
          : undefined;
  if (step === undefined) return EXIT.usage;
  const answered = await attachToOwner(
    options.dataDirectory,
    "device",
    { action: "clock", ...step },
    io,
    undefined,
    undefined,
    (result) => {
      const { now } = result as DeviceClockResult;
      if (options.format === "json") io.stdout(`${JSON.stringify(result, null, 2)}\n`);
      else io.stdout(`The owner's clock reads ${now}.\n`);
    },
  );
  if (answered !== undefined) return answered;
  io.stderr("device simulate-clock: no owner is running; start it with tavi serve --profile device --simulate\n");
  return EXIT.unavailable;
}

/** `tavi device check-sidecar`: a sidecar's conformance, from the owner's side of the device endpoint; exit 4 when it does not conform. */
async function checkSidecarCommand(options: ResolvedDataDirectory<DeviceCliOptions>, io: CliIo): Promise<number> {
  const report = await checkSidecar({
    directory: deviceDirectoryOf(options),
    ...definedOnly({ withinMs: options.withinMs, unattended: options.unattended }),
    // What it is doing, and what it asks of the person at the device, goes to stderr: --format json's stdout stays one document.
    say: (line, ask) => io.stderr(`${ask === undefined ? line : `> ${line}`}\n`),
  });
  print(io, options, report, `${sidecarReportText(report)}\n`);
  return report.ok ? EXIT.ok : EXIT.unavailable;
}

async function simulateController(options: DeviceCliOptions, io: CliIo): Promise<number> {
  const socketPath = resolve(options.listen ?? "");
  const limits = SIMULATED_LIMITS;
  const controller = await startSimulatedController({
    socketPath,
    ...definedOnly({
      blockAfterCm: options.blockAfterCm,
      pickupAfterMs: options.pickupAfterMs,
      tapAfterMs: options.tapAfterMs,
      tiltAfterMs: options.tiltAfterMs,
      version: options.protocol,
      display: options.display === undefined ? undefined : SIMULATED_SCREEN_CAPABILITIES[options.display],
      screenOnly: options.screenOnly,
      touch: options.touch,
    }),
    log: (line) => io.stdout(`${line}\n`),
  });
  const screen =
    options.display === undefined ? "" : `, a ${options.display} screen${options.touch === true ? " with a person at it" : ""}`;
  io.stdout(
    `a simulated controller listens on ${socketPath}: protocol ${String(controller.version)}` +
      (options.screenOnly === true
        ? `${screen}, and no head or motors\n`
        : `, pan ±${String(limits.panDeg)}°, tilt ±${String(limits.tiltDeg)}°, turn ±${String(limits.turnDeg)}°, move ±${String(limits.moveCm)} cm${screen}\n`),
  );
  await new Promise<void>((done) => {
    for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => done());
  });
  await controller.close();
  io.stdout("the controller stopped\n");
  return EXIT.ok;
}
