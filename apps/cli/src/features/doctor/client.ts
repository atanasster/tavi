import { emitJson, isTextOutput } from "../../cli/output.js";
import { EXIT, reportFailure } from "../../cli/exit.js";
import type { TaviRuntime } from "../../runtime/types.js";
import { buildDoctorDocument, type DoctorDocument } from "./reports.js";
import { resolveDataDirectory } from "../../shared/data-directory.js";
import type { CliIo } from "../../cli/io.js";
import { attachToOwner } from "../../cli/owner.js";
import type { RuntimeFactory } from "../../cli/runtime-options.js";
import { replacementsInWords, replacementsOf } from "../models/replacements.js";
import { SANDBOX_OPTION_FLAGS } from "../sandbox/setup.js";
import { ownerWords, pageIn, storeWords } from "../../shared/terminal-words.js";
import { readableLogLine } from "../../server/log-file.js";
import { coreEnglish, type CoreT } from "@tavi/contracts/locales/core";

/** A password check longer than this is felt by whoever signs in. */
const PASSWORD_CHECK_SLOW_MS = 300;

/**
 * Report composition and capability status.
 *
 * A live owner answers over IPC, so a running service describes itself rather
 * than a throwaway composition. With no owner, doctor deliberately composes with
 * **no** provider connection and `requireModelTransport: false`, so it validates
 * the runtime kernel, the tool registry and the database without credentials.
 *
 * It describes the **real** data directory — configuration, checkpoints and the
 * credential source are what an operator needs to see, and a report about a
 * throwaway database would describe nothing. So it takes exclusive ownership like
 * any other foreground command, which is why it refuses on a public directory, and
 * it applies migrations when the directory is new. A live owner answers doctor
 * over IPC instead, so its report describes the capabilities it really has.
 */
/**
 * `doctor`'s verdict, in one place.
 *
 * A corrupt database is not a healthy installation however open admission is, and
 * the exit code is what a monitoring check reads. Shared with the
 * attached path: an owner answers `doctor` over IPC, and a check that got 0 from a
 * daemon whose own report said `integrity.ok: false` would be worse than no check
 * at all.
 */
function doctorExitCode(report: DoctorDocument): number {
  if (report.integrity.checked && report.integrity.ok === false) return EXIT.unavailable;
  return report.admissionOpen ? EXIT.ok : EXIT.unavailable;
}

export async function doctor(
  io: CliIo,
  runtimeFactory: RuntimeFactory,
  explicitDataDirectory?: string,
  options: {
    /**
     * `--deep`: SQLite's full integrity check rather than `PRAGMA quick_check`.
     * Offline only — an attached doctor skips the check either way, as it
     * would block the owner's event loop.
     */
    readonly deep?: boolean;
  } = {},
): Promise<number> {
  // A live owner answers doctor too, so a running service can describe itself.
  let runtime: TaviRuntime;
  try {
    const attached = await attachToOwner(
      resolveDataDirectory(explicitDataDirectory),
      "doctor",
      {},
      io,
      (result) => doctorExitCode(result as DoctorDocument),
      undefined,
      // The owner answered: it is running, and it holds the database doctor would otherwise check.
      async (result, client) => printDoctor(io, result as DoctorDocument, true, isTextOutput(io) ? await ownerWords(client) : coreEnglish),
    );
    if (attached !== undefined) return attached;
    runtime = await runtimeFactory(
      {
        dataDirectory: resolveDataDirectory(explicitDataDirectory),
        // The real data directory, not a disposable in-memory store: doctor
        // reports what is installed (tables, checkpoints, model configuration and
        // the credential source), and a report about a throwaway database would
        // describe nothing an operator can act on. Composition is still made
        // without a model transport, so doctor needs no credentials.
        inMemory: false,
        workspaces: [
          {
            workspaceId: "default",
            principalId: "operator",
            permissions: ["tools.invoke", "models.invoke", "runs.create"],
          },
        ],
        providers: [],
        credentials: {},
        defaultConnectionId: "unconfigured",
        defaultModel: "unconfigured",
        // A person reading the report reads a warning, not a JSON log line (SER8 INST-20); JSON output keeps the line.
        logger: { level: "warn", sink: (line) => process.stderr.write(`${isTextOutput(io) ? readableLogLine(line) : line}\n`) },
        externalPlugins: "verify",
      },
      { requireModelTransport: false, inspectCheckpoints: true },
    );
  } catch (error) {
    // Covers both an unreachable owner and a composition failure; `reportFailure`
    // classifies the code, so one prefix for the whole report is honest.
    return reportFailure(error, io, "doctor could not report status");
  }

  try {
    const report = await buildDoctorDocument(runtime, { integrity: options.deep === true ? "full" : "quick" });
    printDoctor(io, report, false, isTextOutput(io) ? await storeWords(runtime.store) : coreEnglish);
    return doctorExitCode(report);
  } catch (error) {
    // Reading the installation can fail (a corrupt row, a store error); that is a
    // report failure, not an internal crash.
    return reportFailure(error, io, "doctor could not read the installation");
  } finally {
    await runtime.close();
  }
}

/** The report as JSON, or its summary under `--format text`. */
function printDoctor(io: CliIo, report: DoctorDocument, fromOwner: boolean, t: CoreT): void {
  if (isTextOutput(io)) io.stdout(pageIn(t, doctorSummary(report, fromOwner, t), io.columns));
  else emitJson(io, report);
}

/** One of the report's records, or an empty one. */
const recordOf = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

/** Under the device profile: each sensor source's counts, and a warning that quiet hours follow an unsynchronised clock. */
function sensorDoctorLines(sources: unknown, clockNotSynced: boolean, t: CoreT): string[] {
  const lines = (Array.isArray(sources) ? sources : []).map((entry) => {
    const counts = recordOf(entry);
    const number = (key: string): string => String(typeof counts[key] === "number" ? counts[key] : 0);
    return `✓ ${t("cli.doctor.sensorSource", {
      source: String(counts["source"] ?? "?"),
      received: number("received"),
      started: number("started"),
      held: String(["debounced", "rateLimited", "quiet", "notWanted"].reduce((sum, key) => sum + Number(number(key)), 0)),
      flooded: number("flooded"),
      unknown: number("unknown"),
    })}`;
  });
  return clockNotSynced ? [...lines, `– ${t("cli.doctor.sensorQuietHoursClock")}`] : lines;
}

/** Each OS probe turned on (`sensor.os`): read, waiting for its first reading, or unavailable here and why. */
function osProbeLines(probes: unknown, t: CoreT): string[] {
  return (Array.isArray(probes) ? probes : []).map((entry) => {
    const probe = recordOf(entry);
    const name = String(probe["probe"] ?? "?");
    if (probe["state"] === "unavailable") {
      // The probes whose kind a person's automation can report instead (`tavi sensor report`).
      const key = name === "mic" || name === "focus" ? "cli.doctor.osProbe.unavailableReportable" : "cli.doctor.osProbe.unavailable";
      return `– ${t(key, { probe: name, reason: String(probe["reason"] ?? "") })}`;
    }
    return `✓ ${t(probe["state"] === "on" ? "cli.doctor.osProbe.on" : "cli.doctor.osProbe.waiting", { probe: name })}`;
  });
}

/** The ways the home's lights and plugs come in by, and what keeps new ones out. */
function thingsLines(report: Record<string, unknown>, t: CoreT): string[] {
  const ways = (Array.isArray(report["ways"]) ? report["ways"] : []).map(recordOf);
  if (ways.length === 0) return [];
  return [
    ...ways.flatMap((way) => {
      const name = String(way["by"] ?? "?");
      if (way["isDown"] === true) return [`✗ ${t("cli.doctor.things.down", { name, reason: String(way["why"] ?? "?") })}`];
      const away = Number(way["away"] ?? 0);
      return [
        `✓ ${t("cli.doctor.things.up", { name, n: Number(way["things"] ?? 0) })}`,
        ...(away > 0 ? [`– ${t("cli.doctor.things.away", { name, n: away })}`] : []),
      ];
    }),
    ...(report["hasIpv6"] === false ? [`✗ ${t("cli.doctor.things.noIpv6")}`] : []),
    ...(report["hasIpv6"] !== false && report["hasMulticast"] === false ? [`✗ ${t("cli.doctor.things.noMulticast")}`] : []),
    ...(report["hasBluetooth"] === false ? [`– ${t("cli.doctor.things.noBluetooth")}`] : []),
  ];
}

/** The home systems' sources (`sensor.sources`): one line each, and what was dropped, if anything. */
function sensorSourceLines(sources: unknown, t: CoreT): string[] {
  const NAMES: Readonly<Record<string, string>> = { "home-assistant": "Home Assistant", mqtt: "MQTT" };
  return (Array.isArray(sources) ? sources : []).flatMap((entry) => {
    const source = recordOf(entry);
    const name = NAMES[String(source["adapter"])] ?? String(source["adapter"] ?? "?");
    const sensors = String(source["sensors"] ?? 0);
    const reason = String(source["reason"] ?? "");
    const lines: string[] = [];
    if (source["state"] === "connected")
      lines.push(
        typeof source["lastEventAt"] === "string"
          ? `✓ ${t("cli.doctor.homeSource.connected", { name, sensors, last: source["lastEventAt"] })}`
          : `✓ ${t("cli.doctor.homeSource.connectedQuiet", { name, sensors })}`,
      );
    else if (source["state"] === "refused") lines.push(`✗ ${t("cli.doctor.homeSource.refused", { name, reason })}`);
    else if (source["state"] === "down") lines.push(`✗ ${t("cli.doctor.homeSource.down", { name, reason })}`);
    else lines.push(`– ${t("cli.doctor.homeSource.connecting", { name })}`);
    const capped = Number(source["capped"] ?? 0);
    const refusedText = Number(source["refusedText"] ?? 0);
    if (capped > 0 || refusedText > 0)
      lines.push(`    ${t("cli.doctor.homeSource.dropped", { capped: String(capped), refusedText: String(refusedText) })}`);
    return lines;
  });
}

/** A board's port (the motion controller's, or a screen's), when the owner has one: what would make it unreliable, and what to do. */
function boardPortLines(port: Record<string, unknown>, t: CoreT, board: "motion" | "display" = "motion"): string[] {
  if (typeof port["path"] !== "string") return [];
  const path = port["path"];
  const who = t(`cli.doctor.motionPort.who.${board}`);
  if (port["missing"] === true) return [`✗ ${t("cli.doctor.motionPort.missing", { who, path })}`];
  if (port["socket"] === true) return [`✓ ${t("cli.doctor.motionPort.socket", { who, path })}`];
  const lines: string[] = [];
  if (port["modemManager"] === true)
    lines.push(`– ${t("cli.doctor.motionPort.modemManager", { who, path, rule: 'ENV{ID_MM_DEVICE_IGNORE}="1"' })}`);
  if (typeof port["callOut"] === "string") lines.push(`– ${t("cli.doctor.motionPort.callOut", { who, path, callOut: port["callOut"] })}`);
  if (port["stable"] === false)
    lines.push(
      typeof port["byId"] === "string"
        ? `– ${t("cli.doctor.motionPort.unstableById", { who, path, byId: port["byId"] })}`
        : `– ${t("cli.doctor.motionPort.unstable", { who, path })}`,
    );
  return lines.length > 0 ? lines : [`✓ ${t("cli.doctor.motionPort.ok", { who, path })}`];
}

/** The board's screen, once the display has an account: its panel and touch screen, and what to do when one is shut. */
function displayLines(display: Record<string, unknown>, t: CoreT): string[] {
  if (typeof display["account"] !== "string") return [];
  const account = display["account"];
  const panel = recordOf(display["panel"]);
  const touch = recordOf(display["touch"]);
  const lines: string[] = [];
  if (typeof panel["path"] !== "string") lines.push(`✗ ${t("cli.doctor.display.noPanel", { account })}`);
  else if (panel["open"] === true) lines.push(`✓ ${t("cli.doctor.display.panel", { path: panel["path"], account })}`);
  else lines.push(`✗ ${t("cli.doctor.display.panelShut", { path: panel["path"], account })}`);
  if (typeof touch["path"] !== "string") lines.push(`– ${t("cli.doctor.display.noTouch")}`);
  else if (touch["open"] === true) lines.push(`✓ ${t("cli.doctor.display.touch", { path: touch["path"], account })}`);
  else lines.push(`✗ ${t("cli.doctor.display.touchShut", { path: touch["path"], account })}`);
  return lines;
}

/** Under the device profile on Linux: the board's clock and, on a Raspberry Pi, its power supply and CPU. */
function boardLines(board: Record<string, unknown>, t: CoreT): string[] {
  const lines: string[] = [];
  if (board["clockSynced"] === true) lines.push(`✓ ${t("cli.doctor.board.clockSynced")}`);
  if (board["clockSynced"] === false) lines.push(`– ${t("cli.doctor.board.clockNotSynced")}`);
  const power = recordOf(board["power"]);
  if (power["now"] === undefined) return lines;
  const states = (key: string): string[] => (Array.isArray(power[key]) ? power[key].map(String) : []);
  const now = states("now");
  const sinceBoot = states("sinceBoot");
  // Under-voltage is the supply; a capped, throttled or hot CPU is mostly heat.
  if (now.includes("under-voltage")) lines.push(`– ${t("cli.doctor.board.powerNow")}`);
  else if (sinceBoot.includes("under-voltage")) lines.push(`– ${t("cli.doctor.board.powerSinceBoot")}`);
  else lines.push(`✓ ${t("cli.doctor.board.powerOk")}`);
  const words: Readonly<Record<string, string>> = {
    "frequency-capped": t("cli.doctor.board.frequencyCapped"),
    throttled: t("cli.doctor.board.throttled"),
    "soft-temperature-limit": t("cli.doctor.board.softTemperatureLimit"),
  };
  const cpu = (list: readonly string[]): string =>
    list
      .filter((state) => state !== "under-voltage")
      .map((state) => words[state] ?? state)
      .join(", ");
  if (cpu(now) !== "") lines.push(`– ${t("cli.doctor.board.cpuNow", { states: cpu(now) })}`);
  else if (cpu(sinceBoot) !== "") lines.push(`– ${t("cli.doctor.board.cpuSinceBoot", { states: cpu(sinceBoot) })}`);
  else lines.push(`✓ ${t("cli.doctor.board.cpuOk")}`);
  return lines;
}

/**
 * `tavi doctor --format text`: a line per check a person reads first — Node,
 * the database, migrations, the owner, models, onboarding, the sandbox and its
 * limits, video, taint and web search, disk — and where the whole report is.
 * Said in `t`'s language; what the owner or the host reports in its own words
 * (a cause, a fix, a remedy, a warning) is shown as it came.
 */
export function doctorSummary(report: DoctorDocument, fromOwner = false, t: CoreT = coreEnglish): string {
  const node = recordOf(report["node"]);
  const runtime = recordOf(report["runtime"]);
  const integrity = recordOf(report["integrity"]);
  const migrations = recordOf(report["migrations"]);
  const health = recordOf(report["health"]);
  const models = recordOf(report["modelConfiguration"]);
  const onboarding = recordOf(report["onboarding"]);
  const sandbox = recordOf(report["sandbox"]);
  const vcRuntime = recordOf(report["vcRuntime"]);
  const signIn = recordOf(report["signIn"]);
  const limits = recordOf(sandbox["limits"]);
  const workloads = recordOf(limits["workloads"]);
  const sandboxOptions = recordOf(sandbox["options"]);
  const optIns = Object.entries(SANDBOX_OPTION_FLAGS)
    .filter(([option]) => option !== "pinnedOff" && sandboxOptions[option] === true)
    .map(([, flag]) => flag);
  const video = recordOf(report["video"]);
  const disk = recordOf(report["disk"]);
  const problems = Array.isArray(integrity["problems"]) ? integrity["problems"].length : 0;
  const defaultTarget = recordOf(recordOf(models["workspaceDefault"])["target"]);
  const connections = Array.isArray(models["connections"]) ? models["connections"].length : 0;
  const mark = (ok: boolean) => (ok ? "✓" : "✗");
  // A turn an unclean stop cut off waits for the person: each is named with the step that frees it.
  const strandedReport = recordOf(report["strandedAdmissions"]);
  const stranded = Array.isArray(strandedReport["admissions"]) ? strandedReport["admissions"].map(recordOf) : undefined;
  // The running owner's trend: its latest sample, and any measure that kept growing.
  const trendNow = recordOf(health["now"]);
  const growth = Array.isArray(health["growth"]) ? health["growth"].map(recordOf) : [];
  // The model-call scheduler, when the owner runs one.
  const scheduler = recordOf(runtime["modelScheduler"]);
  const fix = (how: unknown): string => `    ${t("cli.doctor.fix", { fix: String(how ?? "") })}`;
  const lines = [
    `Tavi ${String(report["buildId"] ?? "")}`,
    `${mark(node["ok"] === true)} ${t("cli.doctor.node", { version: String(node["version"] ?? "?"), required: String(node["required"] ?? "?") })}`,
    ...(typeof runtime["engine"] === "string" && typeof runtime["persistenceMode"] === "string"
      ? [
          `✓ ${t("cli.doctor.runtime", {
            engine: runtime["engine"],
            version: String(runtime["version"] ?? "?"),
            persistence: runtime["persistenceMode"],
            cacheKb: String(runtime["sqliteCacheKb"] ?? "?"),
            mmapBytes: String(runtime["sqliteMmapBytes"] ?? "?"),
            toolProfile: String(runtime["toolProfile"] ?? "full"),
            rssMb: String(runtime["rssMb"] ?? "?"),
          })}${
            typeof runtime["heapUsedMb"] === "number"
              ? t("cli.doctor.runtimeHeap", {
                  heapUsedMb: String(runtime["heapUsedMb"]),
                  heapTotalMb: String(runtime["heapTotalMb"] ?? "?"),
                  externalMb: String(runtime["externalMb"] ?? "?"),
                })
              : ""
          }`,
          ...(runtime["deviceProfile"] === true ? [`✓ ${t("cli.doctor.deviceProfile")}`] : []),
          ...(runtime["simulate"] === true ? [`– ${t("cli.doctor.simulating")}`] : []),
          ...boardLines(recordOf(runtime["board"]), t),
          ...boardPortLines(recordOf(runtime["motionController"]), t),
          ...boardPortLines(recordOf(runtime["displayController"]), t, "display"),
          ...displayLines(recordOf(runtime["display"]), t),
          ...sensorDoctorLines(runtime["sensors"], recordOf(runtime["board"])["clockSynced"] === false, t),
          ...osProbeLines(runtime["osProbes"], t),
          ...sensorSourceLines(runtime["sensorSources"], t),
          ...thingsLines(recordOf(runtime["things"]), t),
          ...(typeof scheduler["idleMs"] === "number"
            ? [
                `✓ ${t("cli.doctor.modelScheduler", {
                  idleSeconds: String(Math.round(scheduler["idleMs"] / 1000)),
                  waiting: String(scheduler["waiting"] ?? 0),
                  preempted: String(scheduler["preempted"] ?? 0),
                })}`,
              ]
            : []),
        ]
      : []),
    // Windows only: the native modules fail to load without it.
    ...(vcRuntime["ok"] === undefined
      ? []
      : vcRuntime["ok"] === true
        ? [`✓ ${t("cli.doctor.vcRuntime")}`]
        : [
            `✗ ${t("cli.doctor.vcRuntimeMissing", { missing: Array.isArray(vcRuntime["missing"]) ? vcRuntime["missing"].join(", ") : "?" })}`,
            fix(vcRuntime["fix"]),
          ]),
    // While the hub is on. Slow is no failure: whoever signs in waits this long.
    ...(typeof signIn["passwordCheckMs"] === "number"
      ? [
          `✓ ${t(signIn["passwordCheckMs"] > PASSWORD_CHECK_SLOW_MS ? "cli.doctor.passwordCheckSlow" : "cli.doctor.passwordCheck", {
            ms: String(signIn["passwordCheckMs"]),
          })}`,
        ]
      : []),
    // A database the owner holds is not checked here: not a failure, so no ✗.
    integrity["checked"] === true
      ? `${mark(integrity["ok"] === true)} ${t("cli.doctor.database", {
          mode: String(integrity["mode"]),
          problems: problems === 0 ? t("cli.doctor.noProblems") : t("cli.doctor.problems", { n: String(problems), count: problems }),
        })}`
      : `– ${t("cli.doctor.databaseHeld")}`,
    `${mark(Array.isArray(migrations["unknown"]) && migrations["unknown"].length === 0)} ${t("cli.doctor.migrations", { latest: String(migrations["latest"] ?? "?") })}`,
    fromOwner || health["running"] === true ? `✓ ${t("cli.doctor.ownerRunning")}` : `– ${t("cli.doctor.noOwner")}`,
    ...(typeof trendNow["rssBytes"] === "number"
      ? [
          `${mark(growth.length === 0)} ${t("cli.doctor.health", { mb: String(Math.round(trendNow["rssBytes"] / (1024 * 1024))) })}` +
            `${typeof trendNow["openFds"] === "number" ? `, ${t("cli.doctor.openFiles", { n: String(trendNow["openFds"]) })}` : ""}` +
            `${typeof trendNow["openHandles"] === "number" ? `, ${t("cli.doctor.openHandles", { n: String(trendNow["openHandles"]) })}` : ""}` +
            `, ${t("cli.doctor.children", { n: String(trendNow["children"] ?? 0) })}` +
            `${growth.length === 0 ? "" : `; ${growth.map((entry) => String(entry["warning"] ?? entry["metric"])).join("; ")}`}`,
        ]
      : []),
    ...(stranded === undefined
      ? []
      : stranded.length === 0
        ? [`✓ ${t("cli.doctor.strandedNone")}`]
        : [
            `✗ ${t("cli.doctor.stranded", {
              n: `${stranded.length}${strandedReport["truncated"] === true ? "+" : ""}`,
              count: stranded.length,
            })}`,
            ...stranded.map((entry) => `    ${String(entry["taskId"])}: ${String(entry["remedy"] ?? "")}`),
          ]),
    `${mark(connections > 0)} ${t("cli.doctor.models", {
      connections: t("cli.doctor.connections", { n: String(connections), count: connections }),
      default:
        defaultTarget["model"] === undefined
          ? t("cli.doctor.noDefault")
          : t("cli.doctor.default", { model: `${String(defaultTarget["connectionId"])}/${String(defaultTarget["model"])}` }),
    })}`,
    ...lifecycleLines(recordOf(models["lifecycle"]), t),
    `${mark(onboarding["complete"] === true)} ${t(onboarding["complete"] === true ? "cli.doctor.setupDone" : "cli.doctor.setupOpen")}`,
    // A nested sandbox works, with less: degraded, not failed (as `tavi sandbox status` exits 0 for it).
    // The operator's off switch outranks the tier: shell commands are refused whatever the host could do.
    sandboxOptions["pinnedOff"] === true
      ? `– ${t("cli.doctor.sandboxOff", {
          flag: SANDBOX_OPTION_FLAGS.pinnedOff,
          tier: String(sandbox["tier"] ?? "?"),
          mechanism: String(sandbox["mechanism"] ?? "?"),
        })}`
      : `${sandbox["tier"] === "full" ? "✓" : sandbox["tier"] === "nested" ? "–" : "✗"} ${t("cli.doctor.sandbox", {
          tier: String(sandbox["tier"] ?? "?"),
          mechanism: String(sandbox["mechanism"] ?? "?"),
        })}`,
    ...(typeof sandbox["cause"] === "string" ? [`    ${sandbox["cause"]}`] : []),
    ...(typeof sandbox["fix"] === "string" && sandbox["tier"] === "unavailable" ? [fix(sandbox["fix"])] : []),
    ...(Array.isArray(sandbox["hardening"])
      ? sandbox["hardening"].map((hint) => `    ${t("cli.doctor.hint", { hint: String(hint) })}`)
      : []),
    ...(optIns.length === 0 ? [] : [`    ${t("cli.doctor.startedWith", { flags: optIns.join(", ") })}`]),
    ...Object.entries(workloads).map(([workload, limit]) => `    ${workload}: ${String(limit)}`),
    ...(typeof limits["detail"] === "string" ? [`    ${limits["detail"]}`] : []),
    ...pluginPackageLines(recordOf(report["pluginPackages"]), t),
    // The `mcp` pack left out (a smaller install by choice): no server runs, and the line says how to add it.
    ...(recordOf(report["mcp"])["installed"] === false ? [`– ${String(recordOf(report["mcp"])["note"])}`] : []),
    // On without FFmpeg, every video call fails: that needs the person, like a missing bubblewrap. A device's
    // owner is set up for speech, where video is on by default only: said, with how to turn it off (SER8 DEV-18).
    ...videoLines(video, runtime["deviceProfile"] === true, t),
    ...transcriptionLine(video, t),
    ...browserLine(recordOf(report["browser"]), t),
    ...visionLine(recordOf(report["vision"]), t),
    ...(typeof recordOf(report["taint"])["line"] === "string"
      ? [`  ${t("cli.doctor.taint", { line: String(recordOf(report["taint"])["line"]) })}`]
      : []),
    ...(typeof recordOf(report["webSearch"])["line"] === "string"
      ? [`  ${t("cli.doctor.webSearch", { line: String(recordOf(report["webSearch"])["line"]) })}`]
      : []),
    `${mark(disk["belowFloor"] !== true)} ${t("cli.doctor.disk", {
      free:
        typeof disk["freeBytes"] === "number"
          ? t("cli.doctor.diskFree", { n: String(Math.round(disk["freeBytes"] / 1024 ** 3)) })
          : t("cli.doctor.unknown"),
    })}`,
    "",
    t("cli.doctor.whole"),
  ];
  return `${lines.join("\n")}\n`;
}

/**
 * The built-ins whose package this install left out, each with how to add it: a smaller install by choice, so not
 * a failure. One a person turned on (or whose saved connections it closes) is a warning of its own, marked ✗, before
 * the rest (SER8 INST-20). Nothing from an owner too old to report it.
 */
export function pluginPackageLines(packages: Record<string, unknown>, t: CoreT): string[] {
  if (!Array.isArray(packages["missing"])) return [];
  const missing = packages["missing"].map(recordOf);
  if (missing.length === 0) return [`✓ ${t("cli.doctor.packagesInstalled")}`];
  // A pack the plugin needs is added by its own name; the plugin's own package, by the plugin's.
  const fixLine = (entry: Record<string, unknown>) =>
    `    ${t("cli.doctor.fix", { fix: `tavi plugins install ${String(typeof entry["pack"] === "string" ? entry["pack"] : entry["pluginId"])}` })}`;
  const warned = missing.filter((entry) => typeof entry["warning"] === "string");
  const rest = missing.filter((entry) => typeof entry["warning"] !== "string");
  return [
    ...warned.flatMap((entry) => [`✗ ${String(entry["pluginId"])}: ${String(entry["warning"])}`, fixLine(entry)]),
    ...(rest.length === 0
      ? []
      : [
          `– ${t("cli.doctor.packagesMissing", {
            plugins: rest.map((entry) => `${String(entry["pluginId"])} (${String(entry["package"])})`).join(", "),
          })}`,
          ...rest.map(fixLine),
        ]),
  ];
}

/** Doctor's vision line: Home's model, whether a camera's frame can be shown to it, and the glance it is sent. */
function visionLine(vision: Record<string, unknown>, t: CoreT): string[] {
  if (typeof vision["model"] !== "string") return [];
  const reads = vision["readsImages"] === true;
  const local = vision["local"] === true;
  return [
    `${reads && local ? "✓" : "–"} ${t("cli.doctor.vision", {
      model: vision["model"],
      reads: !reads ? t("cli.doctor.visionNoImages") : local ? t("cli.doctor.visionReads") : t("cli.doctor.visionRemote"),
      edge: String(vision["glanceEdge"] ?? "?"),
      cost:
        typeof vision["glanceMs"] === "number"
          ? t("cli.doctor.visionMeasured", { ms: String(vision["glanceMs"]) })
          : t("cli.doctor.visionUnmeasured"),
    })}${vision["homeOwn"] === true ? ` ${t("cli.doctor.visionHomeOwn")}` : ""}`,
  ];
}

/**
 * Doctor's browser line, only when its tools cannot be used: not offered (no pack, no Playwright, no Chromium), or
 * offered on a machine that lacks Chromium's libraries — each with what installs it (SER8 AI-6, INST-9).
 */
function browserLine(browser: Record<string, unknown>, t: CoreT): string[] {
  const install = typeof browser["install"] === "string" ? browser["install"] : "";
  if (browser["chromium"] === "at-first-use") return [`– ${t("cli.doctor.browserAtFirstUse")}`];
  if (browser["chromium"] === "missing") return [`– ${t("cli.doctor.browserMissing", { install })}`];
  if (browser["chromium"] === "missing-libraries") return [`✗ ${t("cli.doctor.browserLibraries", { install })}`];
  return [];
}

/** Doctor's transcription line, for video speech and voice messages alike: ✓ ready, – with why none can run. */
function transcriptionLine(video: Record<string, unknown>, t: CoreT): string[] {
  const transcription = recordOf(video["analyzers"])["transcription"];
  if (video["enabled"] !== true || typeof transcription !== "string") return [];
  return [`${transcription === "ready" ? "✓" : "–"} ${t("cli.doctor.transcription", { state: transcription })}`];
}

/**
 * Doctor's model lifecycle lines: ✗ only when a model in use is retired; –
 * while one warns, one is unchecked, the check is stale or partial, nothing
 * was synced, or the rows could not be read; ✓ otherwise. Then a line per warning.
 */
function lifecycleLines(lifecycle: Record<string, unknown>, t: CoreT): string[] {
  if (typeof lifecycle["problem"] === "string") return [`– ${t("cli.doctor.lifecycle.unread", { problem: lifecycle["problem"] })}`];
  if (lifecycle["checkedAt"] === undefined) return [];
  if (lifecycle["checkedAt"] === null)
    return [`– ${t("cli.doctor.lifecycle.unchecked", { hint: String(lifecycle["hint"] ?? "tavi models sync") })}`];
  const warnings = Array.isArray(lifecycle["warnings"]) ? lifecycle["warnings"].map(recordOf) : [];
  const unchecked = Array.isArray(lifecycle["unchecked"]) ? lifecycle["unchecked"].map(String) : [];
  const unread = Array.isArray(lifecycle["unread"]) ? lifecycle["unread"].length : 0;
  const retired = warnings.some((warning) => warning["level"] === "error");
  const gaps = [
    ...(lifecycle["stale"] === true ? [t("cli.doctor.lifecycle.stale")] : []),
    ...(unchecked.length === 0 ? [] : [t("cli.doctor.lifecycle.notYet", { models: unchecked.join(", ") })]),
    ...(unread === 0 ? [] : [t("cli.doctor.lifecycle.sourcesUnread", { n: String(unread), count: unread })]),
  ];
  const head =
    warnings.length === 0
      ? t("cli.doctor.lifecycle.fine")
      : t(retired ? "cli.doctor.lifecycle.retired" : "cli.doctor.lifecycle.warnings", {
          n: String(warnings.length),
          count: warnings.length,
        });
  return [
    `${retired ? "✗" : warnings.length > 0 || gaps.length > 0 ? "–" : "✓"} ${t("cli.doctor.lifecycle.head", {
      head,
      date: String(lifecycle["checkedAt"]).slice(0, 10),
    })}`,
    ...gaps.map((gap) => `    ${gap}`),
    ...warnings.flatMap((warning) => {
      const replace = replacementsInWords(replacementsOf(warning["replacements"]));
      return [
        `    ${String(warning["connectionId"])}/${String(warning["model"])}: ${Array.isArray(warning["says"]) ? warning["says"].join("; ") : ""}`,
        ...(replace === undefined ? [] : [`      ${replace}`]),
      ];
    }),
  ];
}

/** Doctor's Video line: on without FFmpeg is a failure, but on a device's owner a note with how to turn video off. */
function videoLines(video: Record<string, unknown>, deviceProfile: boolean, t: CoreT): readonly string[] {
  if (video["enabled"] !== true) return [`– ${t("cli.doctor.videoOff")}`];
  const ffmpeg = String(video["ffmpeg"] ?? "missing");
  const present = typeof video["ffmpeg"] === "string" && video["ffmpeg"] !== "missing";
  if (!present && deviceProfile) return [`– ${t("cli.doctor.videoOn", { ffmpeg })}`, `    ${t("cli.doctor.videoOnDevice")}`];
  return [`${present ? "✓" : "✗"} ${t("cli.doctor.videoOn", { ffmpeg })}`];
}
