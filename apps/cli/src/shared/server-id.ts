import { randomBytes } from "node:crypto";

import { ServerIdSchema } from "@tavi/contracts";
import { serialLock } from "@tavi/node-kit";

const SERVER_ID_SETTING = "door.id";

export interface IdSettings {
  readonly get: (key: string) => Promise<string | undefined>;
  readonly set: (key: string, value: string) => Promise<void>;
}

/** The door and the hub each ask for it, and two made at once would be two servers. */
const alone = serialLock();

/** The random id this server is looked up by. Kept once it is made: every unit that joined, and every phone, knows it by that. */
export const serverIdOf = async (settings: IdSettings): Promise<string> =>
  await alone(async () => {
    const kept = ServerIdSchema.safeParse(await settings.get(SERVER_ID_SETTING));
    if (kept.success) return kept.data;
    const made = randomBytes(8).toString("hex");
    await settings.set(SERVER_ID_SETTING, made);
    return made;
  });
