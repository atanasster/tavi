import { isHousehold, type HardwarePayload, type HardwarePurpose } from "@tavi/contracts";

import { useT } from "../../lib/i18n.js";
import { ask } from "../../lib/ipc.js";
import type { PurposeExampleKeys } from "../chat-panel/Purpose.js";
import { PurposeEditor } from "../chat-panel/PurposeEditor.js";
import { useWorkspace } from "../shell/Workspace.js";

/** Past so many characters a person standing at a device waits for what it reads before it says a word. */
const LONG_FOR_A_DEVICE = 1_000;

const EXAMPLES: PurposeExampleKeys = [
  ["device.purpose.example.short.name", "device.purpose.example.short.text"],
  ["device.purpose.example.kitchen.name", "device.purpose.example.kitchen.text"],
  ["device.purpose.example.children.name", "device.purpose.example.children.text"],
];

/** What device `id` is for: read with everything said to it, whichever chat it speaks in. */
export function DevicePurpose({
  id,
  version = "",
  onSaved,
}: {
  readonly id: string;
  /** It is read again when this changes. */
  readonly version?: string | undefined;
  readonly onSaved?: (() => void) | undefined;
}) {
  const t = useT();
  const { client } = useWorkspace();
  const asked = async (more: Omit<Extract<HardwarePayload, { action: "purpose" }>, "action" | "id"> = {}) =>
    await ask<HardwarePurpose>(client, "hardware", { action: "purpose", id, ...more });
  return (
    <PurposeEditor<HardwarePurpose>
      key={id}
      version={version}
      source={{
        read: asked,
        save: async (text, { revision, holder }) => await asked({ text, expectedRevision: revision, expectedHolder: holder }),
        earlier: async () => {
          const answer = await asked({ history: true });
          return answer.ok ? { ok: true, value: answer.value.revisions ?? [] } : answer;
        },
      }}
      label={t("device.purpose")}
      placeholder={t("device.purpose.placeholder")}
      examples={EXAMPLES}
      reads={({ holder }) => [t("device.purpose.reads"), ...(isHousehold(holder) ? [t("device.purpose.readsShared")] : [])].join(" ")}
      advice={(text) => (text.length > LONG_FOR_A_DEVICE ? t("device.purpose.long") : undefined)}
      onSaved={onSaved}
    />
  );
}
