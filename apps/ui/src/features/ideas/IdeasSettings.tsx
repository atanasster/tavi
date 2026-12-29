import { BUILTIN_IDEAS_PROVIDER_ID, ideaCategoryLabel, type IdeaBasisKind, type IdeasListAnswer, type IdeaSettings } from "@tavi/contracts";
import { useId, useState, type ReactNode } from "react";

import { useAction } from "../../hooks/use-action.js";
import { useLoaded } from "../../hooks/use-loaded.js";
import { useResetOnChange } from "../../hooks/use-reset-on-change.js";
import { useSetting } from "../../hooks/use-setting.js";
import { translateCore, translateNow, useT } from "../../lib/i18n.js";
import { mapOutcome, type Outcome, type SettingsClient } from "../../lib/ipc.js";
import { weekdayName, whenLocal } from "../../lib/time.js";
import { Button } from "../../ui/Button.js";
import { Confirm } from "../../ui/Confirm.js";
import { LoadError, PageHead, PageNote, Pending } from "../../ui/Parts.js";
import { SettingGroup } from "../../ui/SettingGroup.js";
import { ActionRow, SwitchRow, ValueRow } from "../../ui/SettingRow.js";
import { CommandDetails } from "../settings/CommandDetails.js";
import { useTimeZone, useWorkspace } from "../shell/Workspace.js";
import { BriefField } from "./BriefField.js";
import {
  changeIdeasSettings,
  getBrief,
  ideaFeedback,
  ideasSettings,
  lastLooked,
  listIdeas,
  resetIdeas,
  restoreIdea,
  setBrief,
} from "./ideas-api.js";

interface Loaded {
  readonly settings: IdeaSettings;
  readonly list: IdeasListAnswer;
  readonly brief: string;
}

async function loadAll(client: SettingsClient, workspaceId: string): Promise<Outcome<Loaded>> {
  const [settings, list, brief] = await Promise.all([
    ideasSettings(client, workspaceId),
    listIdeas(client, workspaceId, true),
    getBrief(client, workspaceId),
  ]);
  if (!settings.ok) return settings;
  if (!list.ok) return list;
  if (!brief.ok) return brief;
  return { ok: true, value: { settings: settings.value.settings, list: list.value, brief: brief.value.text } };
}

const SOURCES = [
  { key: "memory", label: "ideas.settings.source.memory", help: "ideas.settings.source.memoryHint" },
  { key: "tasks", label: "ideas.settings.source.tasks", help: "ideas.settings.source.tasksHint" },
  { key: "brief", label: "ideas.settings.source.brief", help: "ideas.settings.source.briefHint" },
] as const;

/**
 * What saving the brief does, said from the switches as they stand: a look
 * reads it only while Ideas are on and may read the brief, so the note does
 * not promise a look that will not come.
 */
function briefSaved(settings: IdeaSettings): string {
  if (!settings.enabled) return translateNow("ideas.brief.savedOff");
  if (!settings.sources.brief) return translateNow("ideas.brief.savedUnread");
  return translateNow("ideas.brief.savedNext");
}

/**
 * A set-aside source, as the owner names it: a chat by its title when the
 * owner could read one, else its kind when known, its words dropped with it.
 */
function sourceLabel(source: {
  readonly ref: string;
  readonly kind?: IdeaBasisKind | undefined;
  readonly title?: string | undefined;
}): string {
  const title = source.title?.trim();
  if (title !== undefined && title !== "" && (source.kind === undefined || source.kind === "task"))
    return translateNow("ideas.settings.sourceChat", { title });
  switch (source.kind ?? (source.ref === "brief" ? "brief" : undefined)) {
    case "brief":
      return translateNow("ideas.settings.sourceBrief");
    case "task":
      return translateNow("ideas.settings.sourceTask", { ref: source.ref });
    case "memory":
      return translateNow("ideas.settings.sourceMemory", { ref: source.ref });
    default:
      return translateNow("ideas.settings.sourceOther", { ref: source.ref });
  }
}

/**
 * Settings → Abilities → Ideas: whether Tavi looks for ideas, what they may read, and the undo for every ⋯ action, for
 * as long as there is something to undo. Who writes them and the weekly digest are shown, and set only in a terminal.
 */
export function IdeasSettings() {
  const t = useT();
  const { client, workspaceId } = useWorkspace();
  const { data, error, loading, reload } = useLoaded(() => loadAll(client, workspaceId));
  return (
    <section className="settings settings-column">
      <PageHead className="settings-head" title={t("ideas.settings.title")} description={t("ideas.settings.description")} />
      {data === undefined ? (
        <Pending
          error={loading ? undefined : (error ?? t("ideas.settings.unreadable"))}
          reload={reload}
          className="notice meta-sm"
          status
        />
      ) : (
        <>
          {/* A reload that failed after a good read keeps the page, and says the page may be out of date. */}
          {error === undefined ? null : <LoadError error={error} reload={reload} />}
          <Rows {...data} reload={reload} />
        </>
      )}
    </section>
  );
}

function Rows({ settings, list, brief, reload }: Loaded & { readonly reload: () => void }) {
  const t = useT();
  const { client, workspaceId } = useWorkspace();
  const timeZone = useTimeZone();
  const { busy, note, tone, run } = useAction(reload);
  /** Does something of the lists below, and says how it went over the page. */
  const act = (key: string, words: string, work: () => Promise<Outcome<unknown>>): Promise<void> =>
    run(key, async () => mapOutcome(await work(), () => words));
  // What a look reads and who writes them may differ after a change: all of it is read again.
  const change = async (changes: Parameters<typeof changeIdeasSettings>[2]): Promise<Outcome<unknown>> => {
    const saved = await changeIdeasSettings(client, workspaceId, changes);
    reload();
    return saved;
  };
  const enabled = useSetting(settings.enabled, (on) => change({ enabled: on }));
  const chips = useSetting(settings.chips, (on) => change({ chips: on }));
  const next =
    list.nextAt === undefined
      ? ""
      : ` ${t("ideas.settings.next", { when: whenLocal(list.nextAt, timeZone), start: settings.hours.start, end: settings.hours.end })}`;
  const { digest } = settings;
  return (
    <>
      <PageNote tone={tone} note={note} />
      <SettingGroup title={t("ideas.settings.looking")}>
        <SwitchRow label={t("ideas.settings.enabled")} help={`${lastLooked(list.lastRun, timeZone)}${next}`} setting={enabled} />
        <SwitchRow label={t("ideas.settings.chips")} setting={chips} />
        {/* Tavi's own writer is said by its name; another by its id, which is what the command takes. */}
        <ValueRow
          label={t("ideas.settings.writtenBy")}
          value={list.provider === BUILTIN_IDEAS_PROVIDER_ID ? "Tavi" : <code>{list.provider}</code>}
          details={<CommandDetails of={t("ideas.settings.writtenBy")} command="tavi ideas provider" />}
        />
        {/* The digest sends to a chat outside this page, so it is only set where the operator is. */}
        <ValueRow
          label={t("ideas.settings.digest")}
          value={
            digest === undefined
              ? t("ideas.settings.digestOff")
              : t("ideas.settings.digestOn", { channel: digest.channel, weekday: weekdayName(digest.weekday) })
          }
          details={<CommandDetails of={t("ideas.settings.digest")} command="tavi ideas digest" />}
        />
      </SettingGroup>
      <SettingGroup title={t("ideas.settings.sources")}>
        {SOURCES.map((source) => (
          <SourceRow
            key={source.key}
            label={t(source.label)}
            help={t(source.help)}
            on={settings.sources[source.key]}
            save={(on) => change({ sources: { [source.key]: on } })}
          />
        ))}
      </SettingGroup>
      <SettingGroup title={t("ideas.settings.brief")}>
        <Brief
          saved={brief}
          busy={busy !== undefined}
          onSave={(text) => void act("brief", briefSaved(settings), () => setBrief(client, workspaceId, text))}
        />
      </SettingGroup>
      <PutAside list={list} busy={busy !== undefined} act={act} />
    </>
  );
}

function SourceRow({
  label,
  help,
  on,
  save,
}: {
  readonly label: string;
  readonly help: string;
  readonly on: boolean;
  readonly save: (on: boolean) => Promise<Outcome<unknown>>;
}) {
  return <SwitchRow label={label} help={help} setting={useSetting(on, save)} />;
}

/** What the reader asks of ideas, in their own words. */
function Brief({ saved, busy, onSave }: { readonly saved: string; readonly busy: boolean; readonly onSave: (text: string) => void }) {
  const t = useT();
  const id = useId();
  const [typed, setTyped] = useState(saved);
  // Read again after something else was done, it is the same as before: what is being typed stays.
  useResetOnChange([saved], () => setTyped(saved));
  return (
    <form
      className="ideas-brief"
      onSubmit={(event) => {
        event.preventDefault();
        if (!busy && typed !== saved) onSave(typed);
      }}
    >
      <BriefField id={`${id}-brief`} value={typed} onChange={setTyped} />
      <Button type="submit" variant="primary" size="sm" disabled={busy || typed === saved}>
        {t("ideas.settings.saveBrief")}
      </Button>
    </form>
  );
}

/** What the reader hid, muted or set aside, a group for each that holds something, and starting over. */
function PutAside({
  list,
  busy,
  act,
}: {
  readonly list: IdeasListAnswer;
  readonly busy: boolean;
  readonly act: (key: string, words: string, work: () => Promise<Outcome<unknown>>) => Promise<void>;
}) {
  const t = useT();
  const { client, workspaceId } = useWorkspace();
  const [confirming, setConfirming] = useState<"ledger" | "categories">();
  const hidden = list.ideas.filter((idea) => idea.status === "snoozed" || idea.status === "dismissed");
  // An older owner names the refs alone.
  const excluded = list.excludedSources ?? list.excludedBasis.map((ref) => ({ ref }));
  const group = (title: string, rows: readonly ReactNode[]): ReactNode =>
    rows.length === 0 ? null : <SettingGroup title={title}>{rows}</SettingGroup>;
  return (
    <>
      {group(
        t("ideas.settings.hidden"),
        hidden.map((idea) => (
          <ActionRow
            key={idea.id}
            label={idea.title}
            help={t(idea.status === "snoozed" ? "ideas.settings.hiddenNotNow" : "ideas.settings.hiddenNotInterested")}
            busy={busy}
            deeds={[
              {
                label: t("ideas.settings.bringBack"),
                name: t("ideas.settings.bringBackLabel", { title: idea.title }),
                onPress: () =>
                  void act(`restore-${idea.id}`, t("ideas.settings.restored", { title: idea.title }), () =>
                    restoreIdea(client, workspaceId, idea.id),
                  ),
              },
            ]}
          />
        )),
      )}
      {group(
        t("ideas.settings.muted"),
        list.mutedCategories.map((category) => {
          const section = ideaCategoryLabel(category, translateCore);
          return (
            <ActionRow
              key={category}
              label={section}
              busy={busy}
              deeds={[
                {
                  label: t("ideas.settings.unmute"),
                  name: t("ideas.settings.unmuteLabel", { section }),
                  onPress: () =>
                    void act(`unmute-${category}`, t("ideas.settings.unmuted", { section }), () =>
                      ideaFeedback(client, workspaceId, { signal: "unmute-category", category }),
                    ),
                },
              ]}
            />
          );
        }),
      )}
      {group(
        t("ideas.settings.excluded"),
        excluded.map((source) => {
          const label = sourceLabel(source);
          return (
            <ActionRow
              key={source.ref}
              label={label}
              busy={busy}
              deeds={[
                {
                  label: t("ideas.settings.useAgain"),
                  name: t("ideas.settings.useAgainLabel", { source: label }),
                  onPress: () =>
                    void act(`include-${source.ref}`, t("ideas.settings.included"), () =>
                      ideaFeedback(client, workspaceId, { signal: "include-basis", basisRef: source.ref }),
                    ),
                },
              ]}
            />
          );
        }),
      )}
      <SettingGroup title={t("ideas.settings.startOver")}>
        <ActionRow
          label={t("ideas.settings.forget")}
          help={t("ideas.settings.forgetHint")}
          busy={busy}
          deeds={[{ label: t("ideas.settings.forgetDeed"), asks: true, onPress: () => setConfirming("ledger") }]}
        />
        {/* Offered only while a section is muted: with none, it would do nothing. */}
        {list.mutedCategories.length === 0 ? null : (
          <ActionRow
            label={t("ideas.settings.unmuteAll")}
            help={t("ideas.settings.unmuteAllHint")}
            busy={busy}
            deeds={[{ label: t("ideas.settings.unmuteAllDeed"), asks: true, onPress: () => setConfirming("categories") }]}
          />
        )}
      </SettingGroup>
      {confirming === undefined ? null : (
        <Confirm
          title={t(confirming === "ledger" ? "ideas.settings.confirmForgetTitle" : "ideas.settings.confirmUnmuteTitle")}
          message={t(confirming === "ledger" ? "ideas.settings.confirmForget" : "ideas.settings.confirmUnmute")}
          action={t(confirming === "ledger" ? "ideas.settings.forgetAction" : "ideas.settings.unmuteAllAction")}
          onClose={() => setConfirming(undefined)}
          onConfirm={async () => {
            const what = confirming;
            setConfirming(undefined);
            await act(`reset-${what}`, t(what === "ledger" ? "ideas.settings.forgotten" : "ideas.settings.allUnmuted"), () =>
              resetIdeas(client, workspaceId, what),
            );
          }}
        />
      )}
    </>
  );
}
