import { doorLink, type HardwarePairing, type ServedDeviceInfo } from "@tavi/contracts";

import { useNow } from "../../hooks/use-poll.js";
import { useT } from "../../lib/i18n.js";
import { localTime } from "../../lib/time.js";
import { Button } from "../../ui/Button.js";
import { Modal } from "../../ui/Modal.js";
import { Notice } from "../../ui/Parts.js";
import { withParts } from "../../ui/with-parts.js";
import { useTimeZone } from "../shell/Workspace.js";
import { CommandDetails } from "./CommandDetails.js";

/** The code a board joins with, and that it did. */
export function BoardCode({
  device,
  code,
  replaces,
  now,
  heard,
  again,
  onClose,
}: {
  readonly device: ServedDeviceInfo;
  readonly code: HardwarePairing;
  readonly replaces?: string | undefined;
  /** The device as it is now. */
  readonly now: ServedDeviceInfo | undefined;
  /** A door listens for the board. */
  readonly heard: boolean;
  /** Asks for another code. */
  readonly again: () => void;
  readonly onClose: () => void;
}) {
  const t = useT();
  const timeZone = useTimeZone();
  const over = useNow(1_000) >= Date.parse(code.expiresAt);
  const joined = now?.parts.find(({ part, addedAt }) => !device.parts.some((one) => one.part === part && one.addedAt === addedAt));
  return (
    <Modal
      title={
        replaces === undefined
          ? t("settings.hardware.codeTitle", { name: device.name })
          : t("settings.hardware.replaceTitle", { board: replaces })
      }
      onClose={onClose}
    >
      <div role="status">
        {joined !== undefined ? (
          <Notice>{t("settings.hardware.joined", { board: joined.part, name: device.name })}</Notice>
        ) : over ? (
          <Notice>{t("settings.hardware.codeOver")}</Notice>
        ) : null}
      </div>
      {joined === undefined && !over ? (
        <>
          <p>{t("settings.hardware.codeAbout")}</p>
          <p className="hardware-code">
            <code>{code.code}</code>
          </p>
          <p className="muted">{t("settings.hardware.codeEnds", { time: localTime(code.expiresAt, timeZone) })}</p>
          <p className="muted">
            {code.addresses.length === 0
              ? t("settings.hardware.codeNowhere")
              : withParts(t("settings.hardware.codeWhere"), {
                  where: <code>{code.addresses.map((address) => doorLink(address, code.port)).join(", ")}</code>,
                })}
          </p>
          {heard ? null : (
            <>
              <Notice>{t("settings.hardware.doorUnheard")}</Notice>
              <CommandDetails of={t("settings.hardware.add")} command="tavi door serve" />
            </>
          )}
        </>
      ) : null}
      <div className="actions">
        {joined === undefined && over ? (
          <Button variant="primary" onClick={again}>
            {t("settings.hardware.codeAgain")}
          </Button>
        ) : null}
        <Button onClick={onClose}>{t(joined === undefined ? "settings.hardware.codeClose" : "settings.hardware.done")}</Button>
      </div>
    </Modal>
  );
}
