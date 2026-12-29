import { VOICE_CORE_MAX, type ServedDeviceInfo } from "@tavi/contracts";
import { useState } from "react";

import { useFormSubmit } from "../../hooks/use-action.js";
import { useT } from "../../lib/i18n.js";
import type { Outcome } from "../../lib/ipc.js";
import { Button } from "../../ui/Button.js";
import { CheckList } from "../../ui/CheckList.js";
import { Modal } from "../../ui/Modal.js";
import { Failure } from "../../ui/Parts.js";
import { ActionRow } from "../../ui/SettingRow.js";
import { grantDeed } from "./rule-words.js";

/** The only tools a device's own chat may use, picked from a list; none picked, the home's. */
export function DeviceTools({
  tools,
  offered,
  save,
}: {
  readonly tools: ServedDeviceInfo["voiceCore"];
  /** Those there are to pick from. */
  readonly offered: readonly string[];
  readonly save: (tools: string[] | null) => Promise<Outcome<unknown>>;
}) {
  const t = useT();
  const [picking, setPicking] = useState(false);
  return (
    <>
      <ActionRow
        label={t("settings.hardware.onlyTools")}
        help={tools === null ? t("settings.hardware.onlyToolsHint") : grantDeed(t, tools, undefined)}
        state={tools === null ? t("settings.hardware.asHome") : t("settings.hardware.toolsPicked", { count: tools.length })}
        deeds={[{ label: t("settings.hardware.pickTools"), asks: true, onPress: () => setPicking(true) }]}
      />
      {picking ? <PickTools now={tools ?? []} offered={offered} save={save} onClose={() => setPicking(false)} /> : null}
    </>
  );
}

function PickTools({
  now,
  offered,
  save,
  onClose,
}: {
  readonly now: readonly string[];
  readonly offered: readonly string[];
  readonly save: (tools: string[] | null) => Promise<Outcome<unknown>>;
  readonly onClose: () => void;
}) {
  const t = useT();
  const [chosen, setChosen] = useState(now);
  const { saving, failure, submit } = useFormSubmit(
    true,
    async () => {
      const saved = await save(chosen.length === 0 ? null : [...chosen]);
      return saved.ok ? undefined : saved.message;
    },
    onClose,
  );
  // One that is picked already stays to be let go of, whatever the server offers now.
  const all = [...new Set([...now, ...offered])];
  return (
    <Modal title={t("settings.hardware.onlyTools")} busy={saving} onClose={onClose}>
      <form
        className="form"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <p className="setting-help">{t("settings.hardware.toolsMost", { most: VOICE_CORE_MAX })}</p>
        <CheckList
          label={t("settings.hardware.onlyTools")}
          search={t("settings.hardware.findTool")}
          options={all.map((value) => ({ value, label: grantDeed(t, [value], undefined) }))}
          chosen={chosen}
          most={VOICE_CORE_MAX}
          onChange={setChosen}
        />
        <Failure message={failure} />
        <div className="actions">
          <Button variant="primary" type="submit" disabled={saving}>
            {chosen.length === 0 ? t("settings.hardware.toolsAsHome") : t("settings.hardware.toolsSave", { count: chosen.length })}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
