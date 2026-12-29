import { DEVICE_ABOUT_MAX, type HardwareHome, type HardwareManifestReview, type ServedDeviceInfo } from "@tavi/contracts";

import { CommandDetails } from "./CommandDetails.js";
import { useSetting } from "../../hooks/use-setting.js";
import { useT } from "../../lib/i18n.js";
import type { Outcome } from "../../lib/ipc.js";
import { when } from "../../lib/time.js";
import { SettingGroup } from "../../ui/SettingGroup.js";
import { ActionRow, TextRow, ValueRow } from "../../ui/SettingRow.js";
import { useTimeZone } from "../shell/Workspace.js";
import { DeviceCorrect } from "./DeviceCorrect.js";
import { buttonWords, pluggedWords } from "./hardware-now.js";
import { HardwareReview } from "./HardwareReview.js";

type Part = ServedDeviceInfo["parts"][number];

/** What a device is and is made of: its boards and their program, its readings put right, its maker's description, and its end. */
export function DeviceAbout({
  device,
  home,
  reviews,
  busy,
  nameOf,
  describe,
  onLetIn,
  onTakeOut,
  onRemove,
  say,
}: {
  readonly device: ServedDeviceInfo;
  readonly home: HardwareHome | undefined;
  readonly reviews: readonly HardwareManifestReview[];
  readonly busy: boolean;
  /** What the home calls the device of this id. */
  readonly nameOf: (id: string) => string;
  readonly describe: (about: string | null) => Promise<Outcome<unknown>>;
  /** Lets a board in, in the place of `replaces`. */
  readonly onLetIn: (replaces?: string) => void;
  readonly onTakeOut: (part: Part) => void;
  readonly onRemove: () => void;
  readonly say: (note: string) => void;
}) {
  const t = useT();
  const { name, parts, buttons, manifests } = device;
  const about = useSetting(device.about ?? "", async (next) => await describe(next === "" ? null : next));
  const programs = manifests.flatMap(({ board, declares }) =>
    declares?.device.firmware === undefined ? [] : [{ board, firmware: declares.device.firmware }],
  );
  const approved = reviews.filter(({ state }) => state === "approved");
  return (
    <>
      <SettingGroup title={t("settings.hardware.whatItIs")}>
        <TextRow
          label={t("settings.hardware.about")}
          help={t("settings.hardware.aboutHint")}
          setting={about}
          name="about"
          autoComplete="off"
          maxLength={DEVICE_ABOUT_MAX}
          valid={() => true}
        />
        {programs.map(({ board, firmware }) => (
          <ValueRow
            key={board ?? ""}
            label={
              board === null
                ? t("settings.hardware.program")
                : t("settings.device.ofBoard", { name: t("settings.hardware.program"), board })
            }
            value={firmware}
          />
        ))}
        {buttons.map((one) => (
          <ValueRow key={one.button} label={t("settings.hardware.buttonNamed", { button: one.button })} value={buttonWords(t, one)} />
        ))}
      </SettingGroup>
      <SettingGroup title={t("settings.hardware.boardsTitle")} about={t("settings.hardware.boardsHint")}>
        {parts.map((part) => (
          <BoardRow key={part.part} device={device} part={part} busy={busy} onLetIn={onLetIn} onTakeOut={onTakeOut} />
        ))}
        <ActionRow
          label={t("settings.hardware.letIn")}
          help={t("settings.hardware.letInHint")}
          busy={busy}
          deeds={[
            {
              label: t("settings.hardware.makeCode"),
              name: t("settings.hardware.makeCodeFor", { name }),
              asks: true,
              onPress: () => onLetIn(),
            },
          ]}
        />
      </SettingGroup>
      <DeviceCorrect device={device} readings={home?.readings ?? []} say={say} />
      {approved.length === 0 ? null : (
        <SettingGroup title={t("settings.hardware.makerSays")} about={t("settings.hardware.makerHint")}>
          {approved.map((review) => (
            <HardwareReview
              key={`${review.board ?? ""}:${review.digest}`}
              review={review}
              nameOf={nameOf}
              read={false}
              onRead={() => undefined}
            />
          ))}
        </SettingGroup>
      )}
      <SettingGroup title={t("settings.hardware.end")}>
        <ActionRow
          label={t("settings.hardware.remove", { name })}
          help={t("settings.hardware.removeHint")}
          busy={busy}
          deeds={[{ label: t("settings.hardware.removeOpen"), asks: true, danger: true, onPress: onRemove }]}
        />
      </SettingGroup>
    </>
  );
}

/** One board: since when it is there, where it is plugged in, and another in its place. */
function BoardRow({
  device: { id, reports },
  part,
  busy,
  onLetIn,
  onTakeOut,
}: {
  readonly device: ServedDeviceInfo;
  readonly part: Part;
  readonly busy: boolean;
  readonly onLetIn: (replaces: string) => void;
  readonly onTakeOut: (part: Part) => void;
}) {
  const t = useT();
  const timeZone = useTimeZone();
  const { part: board, seenAt, goneAt, cable } = part;
  const report = reports.find((one) => one.board === board);
  return (
    <ActionRow
      label={board}
      help={[
        report?.health !== undefined
          ? t("settings.hardware.here")
          : goneAt !== null
            ? t("settings.hardware.goneSince", { when: when(goneAt, timeZone) })
            : seenAt === null
              ? t("settings.hardware.neverSeen")
              : t("settings.hardware.seen", { when: when(seenAt, timeZone) }),
        ...(cable === null ? [] : [pluggedWords(t, cable.port)]),
        ...(report?.names === undefined ? [] : [t("settings.hardware.undescribed")]),
      ].join(" · ")}
      busy={busy}
      deeds={
        // What is on a cable is replaced by plugging another in.
        cable !== null
          ? []
          : [
              {
                label: t("settings.hardware.replace"),
                name: t("settings.hardware.replaceLabel", { board }),
                asks: true,
                onPress: () => onLetIn(board),
              },
            ]
      }
      details={
        report?.names === undefined ? undefined : (
          <CommandDetails of={board} command={`tavi device describe ${id} ${board} <file>`}>
            {t("settings.hardware.describeOnComputer")}
          </CommandDetails>
        )
      }
      more={[{ label: t("settings.hardware.forgetLabel", { board }), danger: true, onSelect: () => onTakeOut(part) }]}
    />
  );
}
