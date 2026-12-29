import { englishOf, navPath, textRef, type DeviceRecord } from "@tavi/contracts";
import { errorMessage } from "@tavi/contracts/util";

import type { ManifestNoticeDependencies } from "./manifest-notice.js";

/** A device as the notice names it: Tavi's own has no name, and nobody can say that it is one person's. */
export type AnsweringDevice = Pick<DeviceRecord, "id" | "name" | "addedAt"> | "own";

/**
 * Says in Home, once of each device, that it answers as the household, where nobody chose that: in a home whose devices
 * answered as whoever set Tavi up, they would otherwise wonder why the kitchen does not know them any more.
 */
export async function noticeHouseholdDevice(
  { postAlert, people, warn }: ManifestNoticeDependencies,
  device: AnsweringDevice,
): Promise<void> {
  const title =
    device === "own" ? textRef("notice.device.household.ownTitle") : textRef("notice.device.household.title", { name: device.name });
  const summary =
    device === "own"
      ? textRef("notice.device.household.own")
      : textRef("notice.device.household.text", { path: navPath("nav.route.settings", "nav.settings.hardware") });
  for (const person of people())
    try {
      await postAlert({
        ...person,
        // One taken out and let in again is said again.
        sourceKey: ["device-household", ...(device === "own" ? ["own"] : [device.id, device.addedAt])].join(":"),
        title: englishOf(title),
        summary: englishOf(summary),
        titleRef: title,
        summaryRef: summary,
        displayOnly: true,
      });
    } catch (error) {
      warn("it could not be said in Home that a device answers as the household", {
        device: device === "own" ? device : device.id,
        reason: errorMessage(error),
      });
    }
}
