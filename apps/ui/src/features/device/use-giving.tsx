import type { DeviceWhose, HardwarePayload, HardwarePurpose } from "@tavi/contracts";
import { useState, type ReactNode } from "react";

import { ASKED } from "../../hooks/use-setting.js";
import { useT } from "../../lib/i18n.js";
import { ask, type Outcome } from "../../lib/ipc.js";
import { Confirm } from "../../ui/Confirm.js";
import { Failure } from "../../ui/Parts.js";
import { SwitchField } from "../../ui/SwitchField.js";
import { useWorkspace } from "../shell/Workspace.js";

/**
 * Gives a device to somebody. What it is for was written for whoever has it, and may name something private: where there is
 * a purpose, `give` first shows it (`asking`) and leaves it out unless the reader keeps it. One that is not the reader's to see
 * is not shown, but that it goes is said.
 */
export function useGiving(
  { id, name }: { readonly id: string; readonly name: string },
  whose: DeviceWhose | undefined,
  change: (payload: HardwarePayload) => Promise<Outcome<unknown>>,
): { readonly give: (to: string) => Promise<Outcome<unknown>>; readonly asking: ReactNode } {
  const t = useT();
  const { client } = useWorkspace();
  const [asked, setAsked] = useState<{ readonly to: string; readonly text: string | undefined }>();
  const [keeps, setKeeps] = useState(false);
  const [failed, setFailed] = useState<string>();
  const give = async (to: string): Promise<Outcome<unknown>> => {
    if (to !== whose?.answersAs) {
      const purpose = await ask<HardwarePurpose>(client, "hardware", { action: "purpose", id });
      // What somebody else wrote for a device of their own is not the reader's to see, or to hand on.
      if (!purpose.ok && purpose.code !== "NOT_AUTHORIZED") return purpose;
      const text = purpose.ok ? (purpose.value.current?.text ?? "") : undefined;
      if (text !== "") {
        setKeeps(false);
        setFailed(undefined);
        setAsked({ to, text });
        return ASKED;
      }
    }
    return await change({ action: "belongs", id, to });
  };
  return {
    give,
    asking:
      asked === undefined ? null : (
        <Confirm
          title={t("device.give.title", { name })}
          message={t(asked.text === undefined ? "device.give.theirs" : "device.give.message")}
          action={t("device.give.action")}
          grave={false}
          onConfirm={async () => {
            const given = await change({ action: "belongs", id, to: asked.to, ...(keeps ? { keepPurpose: true } : {}) });
            if (!given.ok) setFailed(given.message);
            return given.ok;
          }}
          onClose={() => setAsked(undefined)}
        >
          {asked.text === undefined ? null : (
            <>
              <blockquote className="purpose-text">{asked.text}</blockquote>
              <SwitchField
                label={t("device.give.keep")}
                hint={t("device.give.keepHint")}
                on={keeps}
                onToggle={() => setKeeps((now) => !now)}
              />
            </>
          )}
          <Failure message={failed} />
        </Confirm>
      ),
  };
}
