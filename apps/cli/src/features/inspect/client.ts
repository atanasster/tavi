import type { InspectEvent, InspectSnapshot } from "@tavi/contracts";
import type { IpcClientInspectFrame } from "@tavi/runtime";

import { EXIT, reportCommandFailure } from "../../cli/exit.js";
import type { CliIo } from "../../cli/io.js";
import { connectOwnerOrReport } from "../../cli/owner-connection.js";
import { resolveDataDirectory } from "../../shared/data-directory.js";
import { onInterrupt } from "../../shared/interrupt.js";
import { terminalText } from "../../shared/terminal-text.js";
import type { InspectCommandOptions } from "./parse.js";

/** An event's fields as `key=value` words, nested ones by dotted key: ids, numbers and the few scrubbed words it has. */
function fields(value: unknown, prefix = ""): string[] {
  if (value === null || typeof value !== "object")
    return prefix === "" ? [] : [`${prefix}=${terminalText(String(value)).replace(/\n/g, " ")}`];
  if (Array.isArray(value)) return value.length === 0 ? [] : [`${prefix}=[${String(value.length)}]`];
  return Object.entries(value).flatMap(([key, inner]) =>
    key === "kind" && prefix === "" ? [] : fields(inner, prefix === "" ? key : `${prefix}.${key}`),
  );
}

/** One event as a line of words: when, what, and its fields. */
export function inspectLine(event: InspectEvent, at: string): string {
  return `${at.slice(11, 23)} ${event.kind} ${fields(event).join(" ")}`.trimEnd();
}

/** `tavi inspect`: follows the owner's inspector feed, or prints its snapshot. */
export async function inspectCommand(options: InspectCommandOptions, io: CliIo): Promise<number> {
  const dataDirectory = resolveDataDirectory(options.dataDirectory);
  try {
    const client = await connectOwnerOrReport(dataDirectory, ["inspect"], io, EXIT);
    if (typeof client === "number") return client;
    if (client === undefined) {
      io.stderr(`No owner is serving ${dataDirectory}: start tavi serve, then inspect it.\n`);
      return EXIT.unavailable;
    }
    try {
      return options.action === "snapshot" ? await snapshot(client, options, io) : await watch(client, options, io);
    } finally {
      client.close();
    }
  } catch (error) {
    return reportCommandFailure(error, io, "inspect failed");
  }
}

type Client = Exclude<Awaited<ReturnType<typeof connectOwnerOrReport>>, number | undefined>;

async function snapshot(client: Client, options: InspectCommandOptions, io: CliIo): Promise<number> {
  const answer = await client.request(
    "inspect",
    { action: "snapshot", ...(options.taskId === undefined ? {} : { taskId: options.taskId }) },
    `inspect-${String(process.pid)}`,
  );
  if (!answer.ok) {
    io.stderr(`inspect snapshot failed: ${answer.error?.code ?? "?"}: ${answer.error?.message ?? ""}\n`);
    return EXIT.unavailable;
  }
  const taken = answer.result as InspectSnapshot;
  if (options.format === "json") {
    io.stdout(`${JSON.stringify(taken)}\n`);
    return EXIT.ok;
  }
  const lines = [
    options.taskId === undefined
      ? `tasks: ${String(taken.tasks.length)} live`
      : `task: ${taken.tasks.length === 0 ? "not found" : options.taskId}`,
    ...taken.tasks.map(
      (task) =>
        `  ${task.taskId} ${task.workspaceId} ${task.status}${task.label === null ? "" : ` ${task.label.integrity} ${task.label.confidentiality}`}`,
    ),
    `plugins: ${taken.plugins.map((plugin) => `${plugin.pluginId} ${plugin.state}`).join(", ") || "none"}`,
    `model calls: the newest ${String(taken.modelCalls.length)}`,
    ...taken.modelCalls.map((call) => `  ${inspectLine(call, call.startedAt)}`),
    `turn contexts: ${taken.contexts.length === 0 ? "none seen (watch while a turn runs)" : `the newest ${String(taken.contexts.length)}`}`,
    // A context carries no time of its own: newest first.
    ...taken.contexts.map((context) => `  ${context.kind} ${fields(context).join(" ")}`.trimEnd()),
    taken.heartbeat === undefined ? "heartbeat: no tick yet" : `heartbeat: ${inspectLine(taken.heartbeat, taken.heartbeat.at)}`,
    ...(taken.device === undefined ? [] : [`device: ${fields(taken.device).join(" ")}`]),
  ];
  io.stdout(`${lines.join("\n")}\n`);
  return EXIT.ok;
}

async function watch(client: Client, options: InspectCommandOptions, io: CliIo): Promise<number> {
  let subscriptionId: string | undefined;
  let seen = 0;
  let finish: (code: number) => void = () => {};
  const done = new Promise<number>((resolve) => {
    finish = resolve;
  });
  const print = (frame: IpcClientInspectFrame): void => {
    if (frame.subscriptionId !== subscriptionId) return;
    if (frame.dropped > 0 && options.format === "text")
      io.stderr(`(${String(frame.dropped)} events dropped: this terminal read too slowly)\n`);
    io.stdout(
      options.format === "json"
        ? `${JSON.stringify({ seq: frame.seq, at: frame.at, dropped: frame.dropped, event: frame.event })}\n`
        : `${inspectLine(frame.event, frame.at)}\n`,
    );
    seen += 1;
    if (options.count !== undefined && seen >= options.count) finish(EXIT.ok);
  };
  const stopListening = client.onInspect(print);
  const stopInterrupt = onInterrupt(() => finish(EXIT.ok));
  const stopClose = client.onClose(() => {
    io.stderr("The owner stopped.\n");
    finish(EXIT.unavailable);
  });
  try {
    const answer = await client.request(
      "inspect",
      {
        action: "watch",
        ...(options.taskId === undefined ? {} : { taskId: options.taskId }),
        ...(options.kinds === undefined ? {} : { kinds: options.kinds }),
      },
      `inspect-${String(process.pid)}`,
      // The first frames may arrive before the answer's promise settles: take the id as the answer is read.
      { onResponse: (response) => void (subscriptionId = (response.result as { subscriptionId?: string } | undefined)?.subscriptionId) },
    );
    if (!answer.ok) {
      io.stderr(`inspect failed: ${answer.error?.code ?? "?"}: ${answer.error?.message ?? ""}\n`);
      return EXIT.unavailable;
    }
    if (options.format === "text") io.stderr("Following the owner's inspector feed; Ctrl-C to stop.\n");
    return await done;
  } finally {
    stopListening();
    stopInterrupt();
    stopClose();
  }
}
