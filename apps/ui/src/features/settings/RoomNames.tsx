import { HOME_NAME_MAX, HOME_ROOM_ALSO_MAX, type ThingsList } from "@tavi/contracts";
import { isKindWord } from "@tavi/contracts/thing-words";

import { useSetting } from "../../hooks/use-setting.js";
import { translateCore } from "../../lib/i18n.js";
import { Modal } from "../../ui/Modal.js";
import { Notice } from "../../ui/Parts.js";
import { TextRow } from "../../ui/SettingRow.js";
import type { AskThings } from "./use-things.js";

const namesIn = (typed: string): readonly string[] =>
  typed
    .split(",")
    .map((name) => name.trim())
    .filter((name) => name !== "");
const fits = (typed: string): boolean => {
  const names = namesIn(typed);
  return names.length <= HOME_ROOM_ALSO_MAX && names.every((name) => name.length <= HOME_NAME_MAX);
};

/** What else each room is called, as people of one home say it in two languages. */
export function RoomNames({
  rooms,
  askThings,
  onList,
  onClose,
}: {
  readonly rooms: ThingsList["rooms"];
  readonly askThings: AskThings;
  readonly onList: (list: ThingsList) => void;
  readonly onClose: () => void;
}) {
  return (
    <Modal title={translateCore("things.names.title")} onClose={onClose}>
      <p>{translateCore("things.names.about")}</p>
      <div className="setting-rows">
        {rooms.map((room) => (
          <NamesOfRoom key={room.name} room={room} askThings={askThings} onList={onList} />
        ))}
      </div>
    </Modal>
  );
}

function NamesOfRoom({
  room: { name, also = [] },
  askThings,
  onList,
}: {
  readonly room: ThingsList["rooms"][number];
  readonly askThings: AskThings;
  readonly onList: (list: ThingsList) => void;
}) {
  const setting = useSetting(also.join(", "), async (next) => {
    const answer = await askThings<ThingsList>({ action: "room-names", room: name, also: [...namesIn(next)] });
    if (answer.ok) onList(answer.value);
    return answer;
  });
  // Said of a room, such a word would be taken for the things in it.
  const kind = [name, ...also].find(isKindWord);
  return (
    <>
      <TextRow
        label={name}
        help={translateCore("things.names.hint", { count: HOME_ROOM_ALSO_MAX })}
        setting={setting}
        autoComplete="off"
        valid={fits}
        long
      />
      {kind === undefined ? null : <Notice role="status">{translateCore("things.names.isKind", { name: kind })}</Notice>}
    </>
  );
}
