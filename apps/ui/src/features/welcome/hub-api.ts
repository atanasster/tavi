import { HubStatusSchema, type HubPayload, type HubStatus } from "@tavi/contracts";

import { read, type Outcome, type SettingsClient } from "../../lib/ipc.js";

/** Whether Tavi is one person's or the household's, at the owner: it answers a page opened from a terminal link only. */
export const askHub = (client: SettingsClient, payload: HubPayload): Promise<Outcome<HubStatus>> =>
  read(client, "hub", payload, HubStatusSchema);
