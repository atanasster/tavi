import { HubStatusSchema, type HubPayload, type HubStatus } from "@tavi/contracts";

import { read, type Outcome, type SettingsClient } from "../../lib/ipc.js";

/** Whether Tavi is one person's or the household's, and where it is reached: for a page opened from a terminal link, and an admin's. */
export const askHub = (client: SettingsClient, payload: HubPayload): Promise<Outcome<HubStatus>> =>
  read(client, "hub", payload, HubStatusSchema);
