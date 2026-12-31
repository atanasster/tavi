import { HOUSEHOLD_PRINCIPAL_ID, type DeviceTakers, type ThingsList } from "@tavi/contracts";

import { useSetting } from "../../hooks/use-setting.js";
import { useT } from "../../lib/i18n.js";
import { Modal } from "../../ui/Modal.js";
import { ChoiceRow } from "../../ui/SettingRow.js";
import { useTakers } from "./DeviceWhose.js";
import type { AskThings } from "./use-things.js";

/** Whose each room is: everybody's, or one person's, where only they and the admins switch anything. */
export function WhoseRooms({
  rooms,
  takers,
  askThings,
  onList,
  onClose,
}: {
  readonly rooms: ThingsList["rooms"];
  readonly takers: DeviceTakers;
  readonly askThings: AskThings;
  readonly onList: (list: ThingsList) => void;
  readonly onClose: () => void;
}) {
  const t = useT();
  return (
    <Modal title={t("settings.things.whose")} onClose={onClose}>
      <p>{t("settings.things.whoseAbout")}</p>
      <div className="setting-rows">
        {rooms.map((room) => (
          <WhoseRoom key={room.name} room={room} takers={takers} askThings={askThings} onList={onList} />
        ))}
      </div>
    </Modal>
  );
}

function WhoseRoom({
  room: { name, whose },
  takers,
  askThings,
  onList,
}: {
  readonly room: ThingsList["rooms"][number];
  readonly takers: DeviceTakers;
  readonly askThings: AskThings;
  readonly onList: (list: ThingsList) => void;
}) {
  const options = useTakers(takers);
  const setting = useSetting(whose?.id ?? HOUSEHOLD_PRINCIPAL_ID, async (next) => {
    const answer = await askThings<ThingsList>({ action: "room", room: name, whose: next });
    if (answer.ok) onList(answer.value);
    return answer;
  });
  return (
    <ChoiceRow label={name} setting={setting}>
      {options}
    </ChoiceRow>
  );
}
