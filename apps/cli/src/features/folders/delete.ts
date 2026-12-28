import { removeTreeSync, trashedChatFolders, type ChatFolders } from "@tavi/runtime";

/** Deletes the folders Tavi made for these chats, and what waits of them in the trash; never a folder somebody attached. */
export function deleteChatFolders(
  folders: Pick<ChatFolders, "managedPath">,
  dataDirectory: string,
  workspaceId: string,
  taskIds: readonly string[],
): void {
  const theirs = taskIds.map((taskId) => folders.managedPath(workspaceId, taskId));
  for (const folder of [...theirs, ...trashedChatFolders(dataDirectory, taskIds)]) removeTreeSync(folder);
}
