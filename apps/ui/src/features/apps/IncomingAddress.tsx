import { useEffect, useRef } from "react";

import type { ChannelsIngressAnswer } from "@tavi/contracts";

import { useLoaded } from "../../hooks/use-loaded.js";
import { useSetting } from "../../hooks/use-setting.js";
import { translateCore, useT } from "../../lib/i18n.js";
import type { Outcome } from "../../lib/ipc.js";
import { LoadState, PageHead } from "../../ui/Parts.js";
import { SettingGroup } from "../../ui/SettingGroup.js";
import { TextRow } from "../../ui/SettingRow.js";
import { withParts } from "../../ui/with-parts.js";
import { load, request, type Loaded } from "../settings/channels-api.js";
import { CommandDetails } from "../settings/CommandDetails.js";
import { useWorkspace } from "../shell/Workspace.js";

/** The ports a program may listen on without being the computer's administrator. */
const PORTS = { min: 1024, max: 65_535 };

const isPort = (typed: string): boolean => /^\d+$/u.test(typed) && Number(typed) >= PORTS.min && Number(typed) <= PORTS.max;

/** *Address for incoming messages*: where services on the internet send what they have for Tavi, for every app that asks for one. */
export function IncomingAddress() {
  const t = useT();
  const { client, workspaceId } = useWorkspace();
  const { data, error, loading, reload } = useLoaded(() => load(client, workspaceId, false));
  return (
    <section className="settings settings-column">
      <PageHead className="settings-head" title={translateCore("nav.apps.incoming")} description={t("apps.incoming.about")} />
      <LoadState error={error} reload={reload} loading={loading && data === undefined} />
      {data === undefined ? null : <Rows ingress={data.list.ingress} reload={reload} />}
    </section>
  );
}

function Rows({ ingress, reload }: { readonly ingress: Loaded["list"]["ingress"]; readonly reload: () => void }) {
  const t = useT();
  const { client } = useWorkspace();
  // Both go with every save, so each row sends the other as it was last sent, not as it was last read.
  const latest = useRef({ port: ingress.port, publicUrl: ingress.publicUrl ?? "" });
  const saving = useRef(0);
  useEffect(() => {
    if (saving.current === 0) latest.current = { port: ingress.port, publicUrl: ingress.publicUrl ?? "" };
  }, [ingress]);
  const save = async (change: { readonly port?: number; readonly publicUrl?: string }): Promise<Outcome<undefined>> => {
    latest.current = { ...latest.current, ...change };
    saving.current += 1;
    const saved = await request<ChannelsIngressAnswer>(client, { action: "ingress", ...latest.current });
    saving.current -= 1;
    if (!saved.ok) {
      // What was refused is not sent again with the other row: what is held is read anew.
      reload();
      return saved;
    }
    reload();
    return saved.value.notApplied === undefined
      ? { ok: true, value: undefined }
      : { ok: false, message: t("apps.incoming.notApplied", { reason: saved.value.notApplied }) };
  };
  const address = useSetting(ingress.publicUrl ?? "", (next) => save({ publicUrl: next }));
  const port = useSetting(String(ingress.port), (next) => save({ port: Number(next) }));
  return (
    <SettingGroup title={t("apps.incoming.title")}>
      <TextRow
        label={t("apps.incoming.address")}
        help={t("apps.incoming.addressHelp")}
        setting={address}
        maxLength={2048}
        valid={() => true}
        details={
          <CommandDetails of={t("apps.incoming.address")} command="tavi channels ingress --public-url https://…">
            {withParts(t("apps.incoming.path"), { path: <code>/hooks/</code> })}
          </CommandDetails>
        }
      />
      <TextRow
        label={t("apps.incoming.port")}
        help={t("apps.incoming.portHelp", { min: String(PORTS.min), max: String(PORTS.max) })}
        setting={port}
        inputMode="numeric"
        maxLength={5}
        valid={isPort}
      />
    </SettingGroup>
  );
}
