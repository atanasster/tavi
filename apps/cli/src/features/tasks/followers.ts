import type { TaskRecord } from "@tavi/contracts";

import { chatAccess, type ChatViewer } from "./access.js";

interface Follower {
  readonly taskId: string;
  readonly viewer: ChatViewer;
  /** Shows them no more of it. */
  readonly drop: () => void;
}

/** Who follows a chat live, by subscription, so somebody who is out of it is shown no more of it. */
export class ChatFollowers {
  readonly #followers = new Map<string, Follower>();
  readonly #taskOf: (taskId: string) => Promise<TaskRecord | undefined>;

  constructor(taskOf: (taskId: string) => Promise<TaskRecord | undefined>) {
    this.#taskOf = taskOf;
  }

  /** Follow a chat, or a worker of one; false, and dropped, when it stopped being there for them since they asked. */
  async add(subscriptionId: string, follower: Follower): Promise<boolean> {
    if (!follower.viewer.ownOnly) return true;
    this.#followers.set(subscriptionId, follower);
    return await this.#keep(subscriptionId, follower);
  }

  end(subscriptionId: string): void {
    this.#followers.delete(subscriptionId);
  }

  /** Drop everybody who follows what is not there for them any more. */
  async recheck(): Promise<void> {
    for (const [subscriptionId, follower] of [...this.#followers]) await this.#keep(subscriptionId, follower);
  }

  async #keep(subscriptionId: string, { taskId, viewer, drop }: Follower): Promise<boolean> {
    if (chatAccess(viewer, await this.#taskOf(taskId)) !== undefined) return true;
    this.end(subscriptionId);
    drop();
    return false;
  }
}
