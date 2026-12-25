import { englishOf, manifestState, navPath, textRef, type DeviceRecord } from "@tavi/contracts";
import { errorMessage } from "@tavi/contracts/util";

import type { ChatNotices } from "../tasks/notices.js";

export interface ManifestNoticeDependencies {
  readonly postAlert: ChatNotices["postAlert"];
  /** Who runs this tavi, in each workspace. */
  readonly people: () => readonly { readonly workspaceId: string; readonly principalId: string }[];
  readonly warn: (message: string, fields: Record<string, unknown>) => void;
}

/**
 * Says in Home that a device waits to be approved, once for all it sends while another is in force, or none. It is the
 * person's to read and no turn's, and it holds the name they gave the device and none of its own words.
 */
export async function noticeWaitingManifests({ postAlert, people, warn }: ManifestNoticeDependencies, device: DeviceRecord): Promise<void> {
  for (const manifest of device.manifests) {
    if (manifest.waiting === null) continue;
    // One taken out and let in again is said again.
    const since = device.parts.find(({ part }) => part === manifest.part)?.addedAt ?? device.addedAt;
    const title = textRef("notice.device.manifest.title", { name: device.name });
    const summary = textRef(manifestState(manifest) === "changed" ? "notice.device.manifest.changed" : "notice.device.manifest.pending", {
      id: device.id,
      path: navPath("nav.route.settings", "nav.settings.hardware"),
    });
    for (const person of people())
      try {
        await postAlert({
          ...person,
          sourceKey: ["device-manifest", device.id, manifest.part ?? "", since, manifest.approved?.digest ?? "none"].join(":"),
          title: englishOf(title),
          summary: englishOf(summary),
          titleRef: title,
          summaryRef: summary,
          displayOnly: true,
        });
      } catch (error) {
        warn("it could not be said in Home that a device waits to be approved", { device: device.id, reason: errorMessage(error) });
      }
  }
}
