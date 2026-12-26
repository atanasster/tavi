import { useState } from "react";

import { hostAndPort, type HardwareServer } from "@tavi/contracts";

import { useFormSubmit } from "../../hooks/use-action.js";
import { useLoaded } from "../../hooks/use-loaded.js";
import { translateNow, useT } from "../../lib/i18n.js";
import { ask, type Outcome } from "../../lib/ipc.js";
import { Button } from "../../ui/Button.js";
import { Field } from "../../ui/Field.js";
import { Modal } from "../../ui/Modal.js";
import { Failure, Notice } from "../../ui/Parts.js";
import { RowAction } from "../../ui/RowAction.js";
import { withParts } from "../../ui/with-parts.js";
import { useWorkspace } from "../shell/Workspace.js";
import type { AskHardware } from "./units.js";

/** What a new device lists this Tavi as, and why one may not find it; read again as `door` changes. */
export function ServerName({
  door,
  askHardware,
  say,
}: {
  readonly door: "on" | "unheard";
  readonly askHardware: AskHardware;
  readonly say: (note: string) => void;
}) {
  const t = useT();
  const { client } = useWorkspace();
  const [changing, setChanging] = useState(false);
  const { data, replace } = useLoaded(() => ask<HardwareServer>(client, "hardware", { action: "server" }), [door]);
  // Only a help: the page does without it where it could not be read.
  if (data === undefined) return null;
  return (
    <div className="hardware-server">
      <p className="muted">
        {withParts(t("settings.hardware.server.name"), { name: <strong>{data.name}</strong> })}
        {data.addresses.length === 0
          ? null
          : ` ${t("settings.hardware.server.at", { where: data.addresses.map((address) => hostAndPort(address, data.port)).join(", ") })}`}
      </p>
      <RowAction aria-label={t("settings.hardware.server.changeLabel")} onClick={() => setChanging(true)}>
        {t("settings.hardware.server.change")}
      </RowAction>
      {data.addresses.length === 0 ? <Notice>{t("settings.hardware.server.nowhere")}</Notice> : null}
      {data.hidden === undefined ? null : <Notice>{t(`settings.hardware.server.hidden.${data.hidden}`)}</Notice>}
      {changing ? (
        <RenameServer
          server={data}
          rename={async (name) => await askHardware<HardwareServer>({ action: "server", name })}
          onRenamed={(server) => {
            replace(server);
            say(translateNow("settings.hardware.server.renamed", { name: server.name }));
          }}
          onClose={() => setChanging(false)}
        />
      ) : null}
    </div>
  );
}

function RenameServer({
  server,
  rename,
  onRenamed,
  onClose,
}: {
  readonly server: HardwareServer;
  /** Null for the one it has by itself. */
  readonly rename: (name: string | null) => Promise<Outcome<HardwareServer>>;
  readonly onRenamed: (server: HardwareServer) => void;
  readonly onClose: () => void;
}) {
  const t = useT();
  const [name, setName] = useState(server.given ? server.name : "");
  const { saving, failure, submit } = useFormSubmit(
    true,
    async () => {
      const renamed = await rename(name.trim() === "" ? null : name.trim());
      if (!renamed.ok) return renamed.message;
      onRenamed(renamed.value);
      return undefined;
    },
    onClose,
  );
  return (
    <Modal title={t("settings.hardware.server.title")} busy={saving} onClose={onClose}>
      <form
        className="form"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <Field label={t("settings.hardware.server.field")} hint={t("settings.hardware.server.hint")}>
          <input name="server" value={name} autoComplete="off" onChange={(event) => setName(event.target.value)} />
        </Field>
        <Failure message={failure} />
        <div className="actions">
          <Button variant="primary" type="submit" disabled={saving}>
            {t("settings.hardware.save")}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
