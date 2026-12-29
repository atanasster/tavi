import { useState, type ReactNode } from "react";

import type { AppWayIn, CatalogRef } from "@tavi/contracts";

import { useT } from "../../lib/i18n.js";
import type { Outcome } from "../../lib/ipc.js";
import { Confirm } from "../../ui/Confirm.js";
import { useWorkspace } from "../shell/Workspace.js";
import { appActions } from "./apps-api.js";

/** What a refused add offers to switch: the app added by the other way in, and how it would be reached instead. */
interface SwitchOffer {
  readonly name: string;
  readonly auth: AppWayIn["auth"];
}

function switchOfferOf(details: Readonly<Record<string, unknown>> | undefined): SwitchOffer | undefined {
  const offer = details?.["switch"] as Partial<SwitchOffer> | undefined;
  return typeof offer?.name === "string" && offer.auth !== undefined ? { name: offer.name, auth: offer.auth } : undefined;
}

/** What adding a catalog entry came to: `offered`, the question of a switch is on the page and nothing was added yet. */
export type AddedApp = AddedAccount | "offered";

/** The account that an added entry made. */
interface AddedAccount {
  readonly appId: string;
  readonly accountId: string;
}

const accountAdded = ({
  added,
}: {
  readonly added: { readonly appId: string; readonly pluginId: string; readonly accountId?: string | undefined };
}): AddedAccount => ({ appId: added.appId, accountId: added.accountId ?? added.pluginId });

/**
 * Adds a catalog entry. One that is another way into an app already added (a token in place of a sign-in) takes the
 * place of that app, and with it everything kept for it: the owner refuses it once, and `dialog` asks first.
 */
export function useSwitchWay(onSwitched: (account: AddedAccount) => void): {
  readonly add: (entry: CatalogRef) => Promise<Outcome<AddedApp>>;
  readonly dialog: ReactNode;
} {
  const t = useT();
  const { client, workspaceId } = useWorkspace();
  const [offer, setOffer] = useState<SwitchOffer & { readonly entry: CatalogRef }>();
  const [failure, setFailure] = useState<string>();
  const add = async (entry: CatalogRef): Promise<Outcome<AddedApp>> => {
    const added = await appActions.add(client, workspaceId, entry);
    if (added.ok) return { ok: true, value: accountAdded(added.value) };
    const refused = switchOfferOf(added.details);
    if (refused === undefined) return added;
    setFailure(undefined);
    setOffer({ ...refused, entry });
    return { ok: true, value: "offered" };
  };
  return {
    add,
    dialog:
      offer === undefined ? null : (
        <Confirm
          title={t(offer.auth === "api-key" ? "apps.switch.toToken" : "apps.switch.toSignIn", { app: offer.name })}
          message={t("apps.switch.message", { app: offer.name })}
          action={t("apps.switch.action")}
          onClose={() => setOffer(undefined)}
          onConfirm={async () => {
            const switched = await appActions.add(client, workspaceId, offer.entry, true);
            if (!switched.ok) {
              setFailure(switched.message);
              return false;
            }
            onSwitched(accountAdded(switched.value));
            return true;
          }}
        >
          {failure === undefined ? null : <p role="alert">{failure}</p>}
        </Confirm>
      ),
  };
}
