import { basename } from "node:path";

import { CHAT_FOLDER_LABEL_MAX, CHAT_FOLDER_PARENT_LABEL, type ChatFolderAttachment } from "@tavi/contracts";

/** An attachment's label: its folder's name, bounded. */
export function labelOf(path: string): string {
  return (basename(path) || "folder").slice(0, CHAT_FOLDER_LABEL_MAX - 8);
}

/**
 * `label`, or `label-2`, `label-3`, … — the first no attachment has. A
 * stored attachment's (`reserved`) is never `parent-chat`, the label a side
 * chat's parent's folder is attached by at resolve, so it is never renamed
 * then — nor detached by a name it does not have.
 */
export function uniqueLabel(label: string, taken: readonly ChatFolderAttachment[], reserved = false): string {
  const used = new Set([...taken.map((attachment) => attachment.label), ...(reserved ? [CHAT_FOLDER_PARENT_LABEL] : [])]);
  if (!used.has(label)) return label;
  for (let index = 2; ; index += 1) if (!used.has(`${label}-${index}`)) return `${label}-${index}`;
}
