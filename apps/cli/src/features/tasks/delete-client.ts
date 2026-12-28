import { ChatDeleteAnswerSchema, TaskListResultSchema, TaviError, memoryTaughtPendingProvidersNote } from "@tavi/contracts";
import { prefixedId } from "@tavi/node-kit";

import { EXIT, refusalExit } from "../../cli/exit.js";
import { type CliIo, confirmOnTerminal } from "../../cli/io.js";
import { emitJson } from "../../cli/output.js";
import { connectOwnerOrReport } from "../../cli/owner-connection.js";
import { CONFIG_TIMEOUT_MS } from "../../cli/owner.js";
import { terminalText } from "../../shared/terminal-text.js";
import { ownerWords, yesNoHint } from "../../shared/terminal-words.js";
import type { TaskDeleteOptions } from "./parse.js";

/** The chat is stopped first, which the owner waits for. */
const DELETE_TIMEOUT_MS = 60_000;

/** A chat's name on one line; empty when it has none to show. */
const oneLine = (name: string | null | undefined): string =>
  terminalText(name ?? "")
    .replace(/\s+/g, " ")
    .trim();

/**
 * `tavi tasks delete <task-id> [--keep-memory] [--yes]`: a chat erased for good, asked about by its name. On a running
 * owner only, which stops the chat and forgets what it taught.
 */
export async function taskDeleteCli(
  io: CliIo,
  dataDirectory: string,
  options: TaskDeleteOptions,
  format?: "text" | "json",
  confirm: ((question: string) => Promise<boolean>) | undefined = io.isTty ? confirmOnTerminal : undefined,
): Promise<number> {
  if (!options.yes && confirm === undefined) {
    io.stderr("tasks delete asks before it deletes a chat, and this is not a terminal: pass --yes to go ahead\n");
    return EXIT.usage;
  }
  const client = await connectOwnerOrReport(dataDirectory, ["tasks"], io, EXIT);
  if (typeof client === "number") return client;
  if (client === undefined) {
    io.stderr(
      `tavi tasks delete needs a running owner, which stops the chat and forgets what it taught: start \`tavi serve\` and run it again; no owner is running on ${dataDirectory}\n`,
    );
    return EXIT.unavailable;
  }
  try {
    const { taskId, workspaceId } = options;
    const t = await ownerWords(client, workspaceId);
    const listed = await client.request(
      "tasks",
      { action: "list", workspaceId, includeDelegated: true, taskIds: [taskId] },
      prefixedId("tasks-delete"),
      { timeoutMs: CONFIG_TIMEOUT_MS },
    );
    const rows = listed.ok ? TaskListResultSchema.safeParse(listed.result) : undefined;
    const row = rows?.data?.rows[0];
    const title = [row?.title, row?.promptPreview].map(oneLine).find((name) => name !== "") ?? terminalText(taskId);
    if (!options.yes && confirm !== undefined) {
      // Asked only about a chat that was read: with `--yes` the owner says what is wrong.
      if (!listed.ok) return refusalExit(io, listed.error);
      if (rows?.success !== true) {
        io.stderr("The owner's answer for the chat could not be read\n");
        return EXIT.internal;
      }
      if (row === undefined) {
        io.stderr(`Task ${terminalText(taskId)} does not exist\n`);
        return EXIT.unavailable;
      }
      const question = [
        t(options.keepMemory ? "prompt.tasks.deleteKeeping" : "prompt.tasks.delete", { title }),
        ...(row.members === undefined ? [] : [t("prompt.tasks.deleteShared")]),
        yesNoHint(false, t),
      ].join(" ");
      if (!(await confirm(`${question} `))) {
        io.stdout(`${t("prompt.tasks.nothingDeleted")}\n`);
        return EXIT.ok;
      }
    }
    const answer = await client.request(
      "tasks",
      { action: "delete", workspaceId, taskId, ...(options.keepMemory ? { keepMemory: true } : {}) },
      prefixedId("tasks-delete"),
      { timeoutMs: DELETE_TIMEOUT_MS },
    );
    if (!answer.ok) return refusalExit(io, answer.error);
    const gone = ChatDeleteAnswerSchema.safeParse(answer.result);
    if (!gone.success) {
      io.stderr("The owner's answer for the deleted chat could not be read\n");
      return EXIT.internal;
    }
    if (format === "json") {
      emitJson(io, gone.data);
      return EXIT.ok;
    }
    const { memories, memoriesKept = 0, memoryWaitsFor } = gone.data;
    io.stdout(`${t("cli.tasks.deleted", { title })}\n`);
    if (memories > 0) io.stdout(`${t("cli.tasks.deletedMemories", { n: String(memories), count: memories })}\n`);
    if (memoriesKept > 0) io.stdout(`${t("cli.tasks.keptMemories", { n: String(memoriesKept), count: memoriesKept })}\n`);
    const waits = memoryTaughtPendingProvidersNote(memoryWaitsFor, t);
    if (waits !== undefined) io.stdout(`${waits}\n`);
    return EXIT.ok;
  } catch (error) {
    return refusalExit(io, TaviError.from(error));
  } finally {
    client.close();
  }
}
