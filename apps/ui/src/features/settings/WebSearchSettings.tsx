import { useState } from "react";

import { PROVIDER_CHAIN_MAX, type SearchOrder, type SearchProviderConfig } from "@tavi/contracts";

import { useAction } from "../../hooks/use-action.js";
import { useLoaded } from "../../hooks/use-loaded.js";
import { translateNow, useT } from "../../lib/i18n.js";
import { mapOutcome } from "../../lib/ipc.js";
import { Button } from "../../ui/Button.js";
import { Confirm } from "../../ui/Confirm.js";
import { Details } from "../../ui/Details.js";
import { Empty } from "../../ui/Empty.js";
import type { MenuItem } from "../../ui/Menu.js";
import { Failure, LoadState, Notice, PageHead, PageNote } from "../../ui/Parts.js";
import { SettingGroup } from "../../ui/SettingGroup.js";
import { ActionRow, type RowDeed } from "../../ui/SettingRow.js";
import { useWorkspace } from "../shell/Workspace.js";
import { saveWebSearchProvider, searchActions, serviceName, serviceNames, type SearchServices } from "./search-api.js";
import { WebSearchFormModal } from "./WebSearchFormModal.js";
import { CommandDetails } from "./CommandDetails.js";

/**
 * Settings → Abilities → Web search: the services that a search asks, in the order it asks them; those that are on and
 * not asked; and those that are off. With several on and none chosen, Tavi searches with none: the page says so, and
 * takes the choice.
 */
export function WebSearchSettings() {
  const t = useT();
  const { client, workspaceId } = useWorkspace();
  const { data, error, loading, reload } = useLoaded(() => searchActions.list(client, workspaceId));
  const { busy, note, tone, run, say } = useAction(reload);
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<SearchProviderConfig>();
  const unreadable = data?.unreadable ?? [];
  return (
    <section className="settings settings-column">
      <PageHead className="settings-head" title={t("settings.search.title")} description={t("settings.search.about")}>
        <Button variant="primary" disabled={busy !== undefined} onClick={() => setAdding(true)}>
          {t("settings.search.add")}
        </Button>
      </PageHead>
      <LoadState error={error} reload={reload} loading={loading && data === undefined}>
        <PageNote tone={tone} note={note} />
      </LoadState>
      {data === undefined ? null : <Services services={data} busy={busy} run={run} onRemove={setRemoving} />}
      {data?.truncated === true ? (
        <>
          <Notice>{t("settings.search.truncated")}</Notice>
          <CommandDetails of={t("settings.search.title")} command="tavi search list" />
        </>
      ) : null}
      {unreadable.length > 0 ? (
        <>
          <Failure alert={false}>{t("settings.search.unreadable", { ids: unreadable.join(", ") })}</Failure>
          <CommandDetails of={unreadable.join(", ")} command="tavi search remove" />
        </>
      ) : null}
      {removing === undefined ? null : (
        <Confirm
          title={t("settings.search.removeTitle", { name: serviceName(removing) })}
          message={
            removing.credentialRef === undefined
              ? t("settings.search.removeMessage", { name: serviceName(removing) })
              : t("settings.search.removeMessageKey", { name: serviceName(removing), reference: removing.credentialRef })
          }
          action={t("settings.action.remove")}
          onClose={() => setRemoving(undefined)}
          onConfirm={() => run(`remove:${removing.providerId}`, () => searchActions.remove(client, removing))}
        />
      )}
      {adding ? (
        <WebSearchFormModal
          taken={[...(data?.providers ?? []).map((provider) => provider.providerId), ...unreadable]}
          onClose={() => setAdding(false)}
          onSave={async (values) => {
            const outcome = await saveWebSearchProvider(client, workspaceId, values);
            // Added, and then its place among the others refused: it is on the page all the same.
            reload();
            if (!outcome.ok) return outcome.message;
            say(outcome.value);
            return undefined;
          }}
        />
      ) : null}
    </section>
  );
}

function Services({
  services,
  busy,
  run,
  onRemove,
}: {
  readonly services: SearchServices;
  readonly busy: string | undefined;
  readonly run: ReturnType<typeof useAction>["run"];
  readonly onRemove: (provider: SearchProviderConfig) => void;
}) {
  const t = useT();
  const { client, workspaceId } = useWorkspace();
  const { providers, fromPlugins = [] } = services;
  const names = serviceNames(providers);
  const nameOf = (id: string): string => names.get(id) ?? id;
  const on = [...providers.filter(({ enabled }) => enabled).map(({ providerId }) => providerId), ...fromPlugins];
  // An older owner says no order: those that are on are shown as they are, with nothing to move.
  const order: SearchOrder = services.order ?? { asked: on, chosen: false };
  const orders = services.order !== undefined;
  // With one of the chosen off or gone, none is asked: which are, is chosen again.
  const { missing = [] } = order;
  const asked = missing.length > 0 ? [] : order.asked;
  const undecided = (missing.length > 0 ? on.length > 0 : on.length > 1) && asked.length === 0;
  const offered = (order.asked.length > 0 ? order.asked : on).slice(0, PROVIDER_CHAIN_MAX);
  const notAsked = on.filter((id) => !asked.includes(id));
  const off = providers.filter(({ enabled }) => !enabled);

  const ask = (next: readonly string[]): void =>
    void run("order", async () =>
      mapOutcome(await searchActions.order(client, workspaceId, next), () =>
        translateNow("settings.searchApi.ordered", { names: next.map(nameOf).join(", ") }),
      ),
    );
  /** `asked` with the service at `from` and the one after it changed about. */
  const swapped = (from: number): readonly string[] => [
    ...asked.slice(0, from),
    ...asked.slice(from, from + 2).reverse(),
    ...asked.slice(from + 2),
  ];
  const test = (id: string): RowDeed => ({
    label: busy === `test:${id}` ? t("settings.action.testing") : t("settings.action.test"),
    name: t("settings.search.testLabel", { name: nameOf(id) }),
    onPress: () => void run(`test:${id}`, () => searchActions.test(client, id, nameOf(id)), { reload: false }),
  });
  /** What else there is to do with a service: a plugin's is turned off and removed with its plugin. */
  const more = (id: string): readonly MenuItem[] => {
    const provider = providers.find(({ providerId }) => providerId === id);
    if (provider === undefined) return [];
    const { enabled } = provider;
    return [
      ...(enabled
        ? [
            {
              label: t("settings.action.turnOff"),
              onSelect: () => void run(`on:${id}`, () => searchActions.setEnabled(client, workspaceId, provider, false, services.order)),
            },
          ]
        : []),
      { label: t("settings.search.removeDialog"), danger: true, onSelect: () => onRemove(provider) },
    ];
  };
  const row = (id: string, help: string | undefined, deeds: Parameters<typeof ActionRow>[0]["deeds"], extra: readonly MenuItem[] = []) => (
    <ActionRow
      key={id}
      label={nameOf(id)}
      help={help}
      deeds={deeds}
      more={[...extra, ...more(id)]}
      busy={busy !== undefined}
      details={<About id={id} name={nameOf(id)} provider={providers.find(({ providerId }) => providerId === id)} />}
    />
  );

  if (on.length === 0 && off.length === 0) return <Empty>{t("settings.search.empty")}</Empty>;
  return (
    <>
      {on.length === 0 ? <Notice>{t("settings.search.empty")}</Notice> : null}
      {undecided ? (
        <div className="setting-rows setting-asks">
          <ActionRow
            label={t("settings.search.choose")}
            help={
              missing.length > 0 ? t("settings.search.missing", { names: missing.map(nameOf).join(", ") }) : t("settings.search.undecided")
            }
            busy={busy !== undefined}
            deeds={[
              {
                label:
                  offered.length === 1 ? t("settings.search.askLabel", { name: nameOf(offered[0] ?? "") }) : t("settings.search.useOrder"),
                onPress: () => ask(offered),
              },
            ]}
          />
        </div>
      ) : null}
      {asked.length === 0 ? null : (
        <SettingGroup title={t(asked.length === 1 ? "settings.search.inUse" : "settings.search.asked")}>
          {asked.map((id, index) => {
            const before = asked[index - 1];
            const help = !orders
              ? undefined
              : before !== undefined
                ? t("settings.search.then", { name: nameOf(before) })
                : t(asked.length === 1 ? "settings.search.only" : "settings.search.first");
            return row(
              id,
              help,
              orders && before !== undefined
                ? [
                    {
                      label: t("settings.search.up"),
                      name: t("settings.search.upLabel", { name: nameOf(id) }),
                      onPress: () => ask(swapped(index - 1)),
                    },
                    test(id),
                  ]
                : [test(id)],
              !orders || asked.length === 1
                ? []
                : [
                    ...(index === asked.length - 1 ? [] : [{ label: t("settings.search.down"), onSelect: () => ask(swapped(index)) }]),
                    { label: t("settings.search.stopAsking"), onSelect: () => ask(asked.filter((other) => other !== id)) },
                  ],
            );
          })}
        </SettingGroup>
      )}
      {notAsked.length === 0 ? null : (
        <SettingGroup title={t("settings.search.notAsked")}>
          {notAsked.map((id) =>
            row(id, undefined, [
              {
                label: t("settings.search.ask"),
                name: t("settings.search.askLabel", { name: nameOf(id) }),
                disabled: asked.length >= PROVIDER_CHAIN_MAX,
                onPress: () => ask([...asked, id]),
              },
              test(id),
            ]),
          )}
        </SettingGroup>
      )}
      {off.length === 0 ? null : (
        <SettingGroup title={t("settings.search.off")}>
          {off.map((provider) => {
            const id = provider.providerId;
            return row(id, undefined, [
              {
                label: t("settings.search.turnOn"),
                name: t("settings.search.turnOnLabel", { name: nameOf(id) }),
                onPress: () => void run(`on:${id}`, () => searchActions.setEnabled(client, workspaceId, provider, true, services.order)),
              },
              test(id),
            ]);
          })}
        </SettingGroup>
      )}
    </>
  );
}

/** A service's own name, its address and which stored key is its. */
function About({
  id,
  name,
  provider,
}: {
  readonly id: string;
  readonly name: string;
  readonly provider: SearchProviderConfig | undefined;
}) {
  const t = useT();
  return (
    <Details of={name}>
      <p>{t("settings.search.called", { name: id })}</p>
      {provider === undefined ? (
        <p>{t("settings.search.fromPlugin")}</p>
      ) : (
        <>
          {provider.baseUrl === undefined ? null : <p>{t("settings.search.address", { url: provider.baseUrl })}</p>}
          <p>
            {provider.credentialRef === undefined
              ? t("settings.search.noKey")
              : t("settings.search.key", { reference: provider.credentialRef })}
          </p>
        </>
      )}
    </Details>
  );
}
