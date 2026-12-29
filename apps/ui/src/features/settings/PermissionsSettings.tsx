import { Fragment, useEffect, useState, type ReactNode } from "react";
import {
  displaySafe,
  INJECTION_DETECTOR_MODES,
  isApprovalRule,
  isOwnerWideRule,
  ruleNoteIn,
  TAINT_MODES,
  DEFAULT_TAINT_MODE,
  type InjectionDetectorMode,
  type ListedSessionGrant,
  type NamedTools,
  type TaintMode,
  type ToolRule,
  type WorkspaceSettingsAnswer,
} from "@tavi/contracts";

import { useAction } from "../../hooks/use-action.js";
import { useLoaded } from "../../hooks/use-loaded.js";
import { useSetting } from "../../hooks/use-setting.js";
import { translateCore, useT } from "../../lib/i18n.js";
import { localDayWithYear, whenLocal } from "../../lib/time.js";
import type { UiKey } from "../../locales/en.js";
import { Command } from "../../ui/Command.js";
import { Details } from "../../ui/Details.js";
import { LoadState, PageHead, PageNote } from "../../ui/Parts.js";
import { SettingFold, SettingGroup } from "../../ui/SettingGroup.js";
import { ActionRow, ChoiceRow, SwitchRow, ValueRow } from "../../ui/SettingRow.js";
import { withParts } from "../../ui/with-parts.js";
import { AppLink } from "../shell/AppLink.js";
import { taskPath } from "../shell/route.js";
import { useAdmin, usePeople, usePerson, useTimeZone, useWorkspace } from "../shell/Workspace.js";
import { CommandDetails } from "./CommandDetails.js";
import { permissionActions } from "./plugins-api.js";
import { grantDeed, onlyCalls, ruleDeed } from "./rule-words.js";
import { useSaveSetting, type HeldSettings } from "./use-workspace-settings.js";
import { workspaceSettingsActions } from "./workspace-api.js";

/**
 * Settings → Permissions: what Tavi may do without asking. Each rule and each grant is a sentence of what it lets
 * Tavi do, with its pattern folded away. A page only narrows: it takes back what was always allowed, and says of the
 * rest that it is changed on Tavi's computer. A rule comes from *Always allow* on a request, never from here.
 */

/** The tasks a rule scoped to an origin applies to: one scoped to `ipc` covers the canvas's `web` tasks too. */
const RULE_ORIGINS: Readonly<Record<NonNullable<ToolRule["origin"]>, UiKey>> = {
  cli: "settings.permissions.origin.cli",
  ipc: "settings.permissions.origin.ipc",
  web: "settings.permissions.origin.web",
  messaging: "settings.permissions.origin.messaging",
  schedule: "settings.permissions.origin.schedule",
  agent: "settings.permissions.origin.agent",
  reminder: "settings.permissions.origin.reminder",
  heartbeat: "settings.permissions.origin.heartbeat",
  ideas: "settings.permissions.origin.ideas",
};

/** What a rule decides, said beside it. */
const DECISIONS: Readonly<Record<ToolRule["decision"], UiKey>> = {
  allow: "settings.permissions.decision.allow",
  ask: "settings.permissions.decision.ask",
  deny: "settings.permissions.decision.deny",
};

/** The rule a `#rule-<id>` address names (an approval's "Always" row opened in a new tab), if any. */
function ruleFromHash(hash: string): string | undefined {
  const match = /^#rule-(.+)$/.exec(hash);
  if (match?.[1] === undefined) return undefined;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return match[1];
  }
}

/** Something said of a rule in its line of help, `parts` standing for its `{name}`s. */
interface Said {
  readonly text: string;
  readonly parts?: Readonly<Record<string, ReactNode>>;
}

/** What is said of a rule, in one line that starts as a sentence; nothing when there is nothing to say. */
function line(said: readonly (Said | undefined)[]): ReactNode {
  const there = said.filter((one) => one !== undefined);
  if (there.length === 0) return undefined;
  return there.map(({ text, parts = {} }, index) => (
    <Fragment key={index}>
      {index === 0 ? null : " · "}
      {withParts(index === 0 ? text.charAt(0).toUpperCase() + text.slice(1) : text, parts)}
    </Fragment>
  ));
}

/** One approval's grants, which are taken back together: a browser decision grants every browser tool that asks. */
function decisionsOf(grants: readonly ListedSessionGrant[]): ListedSessionGrant[][] {
  return grants.reduce<ListedSessionGrant[][]>((rows, grant) => {
    const row = rows.find((entry) => entry[0]?.approvalId === grant.approvalId && entry[0]?.taskId === grant.taskId);
    if (row === undefined) rows.push([grant]);
    else row.push(grant);
    return rows;
  }, []);
}

export function PermissionsSettings({
  highlight,
}: {
  /** A rule to point out: the one an approval's "Always" row linked to. Absent, the address's `#rule-<id>`. */
  readonly highlight?: string | undefined;
}) {
  const t = useT();
  const { client, workspaceId } = useWorkspace();
  const admin = useAdmin();
  const [pointed] = useState(() => highlight ?? (typeof window === "undefined" ? undefined : ruleFromHash(window.location.hash)));
  const rules = useLoaded(() => permissionActions.rules(client, workspaceId));
  const grants = useLoaded(() => permissionActions.grants(client, workspaceId));
  const settings = useLoaded<WorkspaceSettingsAnswer>(() => workspaceSettingsActions.load(client, workspaceId));
  const reload = () => {
    rules.reload();
    grants.reload();
  };
  const { busy, note, tone, run } = useAction(reload);
  const all = rules.data?.rules ?? [];
  const own = all.filter((rule) => rule.source !== "shipped");
  const allowed = own.filter((rule) => rule.decision === "allow");
  const held = own.filter((rule) => rule.decision !== "allow");
  const shipped = all.filter((rule) => rule.source === "shipped");
  const pointedListed = pointed !== undefined && all.some((rule) => rule.ruleId === pointed);
  // Once the rules are read, the pointed-out one is brought into view.
  useEffect(() => {
    if (!pointedListed || pointed === undefined) return;
    document.getElementById(`rule-${pointed}`)?.scrollIntoView?.({ block: "center" });
  }, [pointedListed, pointed]);
  const row = { pointed, tools: rules.data?.tools, admin };
  return (
    <section className="settings settings-column" aria-label={t("settings.permissions.region")}>
      <PageHead className="settings-head" title={t("settings.permissions.title")} description={t("settings.permissions.description")} />
      <PageNote tone={tone} note={note} />
      {pointed !== undefined && rules.data !== undefined && !pointedListed ? (
        <p className="setting-help">{t("settings.permissions.pointedGone")}</p>
      ) : null}
      <SettingGroup
        title={t("settings.permissions.always")}
        list
        about={t(admin ? "settings.permissions.alwaysAbout" : "settings.permissions.alwaysAboutOwn")}
      >
        <LoadState error={rules.error} reload={rules.reload} loading={rules.loading && rules.data === undefined} />
        {rules.data === undefined ? null : allowed.length === 0 ? (
          <ValueRow label={t("settings.permissions.nothingYet")} />
        ) : (
          allowed.map((rule) => (
            <AllowedRow
              key={rule.ruleId}
              {...row}
              rule={rule}
              busy={busy !== undefined}
              onAskAgain={() => void run(`rule:${rule.ruleId}`, () => permissionActions.remove(client, workspaceId, rule.ruleId))}
            />
          ))
        )}
      </SettingGroup>
      <SettingGroup title={t("settings.permissions.untilTomorrow")} list about={t("settings.permissions.untilTomorrowAbout")}>
        <LoadState error={grants.error} reload={grants.reload} loading={grants.loading && grants.data === undefined} />
        {grants.data === undefined ? null : grants.data.grants.length === 0 ? (
          <ValueRow label={t("settings.permissions.nothingNow")} />
        ) : (
          decisionsOf(grants.data.grants).map((decision) => (
            <GrantRow
              key={decision[0]?.grantId}
              decision={decision}
              tools={grants.data?.tools}
              busy={busy !== undefined}
              onAskAgain={(grantId) => void run(`grant:${grantId}`, () => permissionActions.revoke(client, workspaceId, grantId))}
            />
          ))
        )}
      </SettingGroup>
      {admin ? <Protection held={settings} /> : null}
      {rules.data === undefined && !admin ? null : (
        <SettingGroup title={t("settings.permissions.held")} list>
          {held.map((rule) => (
            <HeldRow key={rule.ruleId} {...row} rule={rule} />
          ))}
          {admin ? (
            <ValueRow
              label={t("settings.permissions.another")}
              help={t("settings.permissions.anotherHelp")}
              value={t("settings.action.onComputer")}
              details={<CommandDetails of={t("settings.permissions.another")} command="tavi permissions add" />}
            />
          ) : held.length === 0 ? (
            <ValueRow label={t("settings.permissions.nothingYet")} />
          ) : null}
        </SettingGroup>
      )}
      {shipped.length === 0 ? null : (
        <SettingFold
          title={t("settings.permissions.shipped")}
          about={t("settings.permissions.shippedAbout")}
          count={shipped.length}
          open={shipped.some((rule) => rule.ruleId === pointed)}
        >
          {shipped.map((rule) => (
            <ShippedRow key={rule.ruleId} {...row} rule={rule} />
          ))}
        </SettingFold>
      )}
    </section>
  );
}

/** What every row of a rule is drawn from. */
interface RuleProps {
  readonly rule: ToolRule;
  /** The rule to point out, by its id. */
  readonly pointed: string | undefined;
  readonly tools: NamedTools | undefined;
  readonly admin: boolean;
}

const markOf = ({ rule, pointed }: RuleProps) => ({ id: `rule-${rule.ruleId}`, pointed: rule.ruleId === pointed });

/** What narrows a rule, in its line of help: whose chats, which calls, which tasks, and what its writer noted. */
function useNarrowed(): (rule: ToolRule) => ReactNode {
  const t = useT();
  const admin = useAdmin();
  const me = usePerson();
  const people = usePeople();
  const timeZone = useTimeZone();
  // Whose chats a rule holds in is said only where there is anyone else.
  const others = !admin || Object.keys(people ?? {}).some((principal) => principal !== me);
  const whose = (rule: ToolRule): string | undefined => {
    if (!others) return undefined;
    if (rule.principalId === undefined) return t("settings.permissions.everyChat");
    return rule.principalId === me
      ? t("settings.permissions.yourChats")
      : t("settings.permissions.theirChats", { name: people?.[rule.principalId] ?? rule.principalId });
  };
  return (rule) => {
    const whoseChats = whose(rule);
    // A note of Tavi's own says why, under Details, as a flag's says which it is; a person's own is theirs to read here.
    const note =
      rule.note === undefined || rule.source === "flag" || isApprovalRule(rule) || isTavisNote(rule.note) ? undefined : rule.note;
    return line([
      whoseChats === undefined ? undefined : { text: whoseChats },
      ...onlyWhat(t, [{ toolId: rule.toolPattern, argMatcher: rule.argMatcher }], isApprovalRule(rule)),
      rule.origin === undefined ? undefined : { text: t("settings.permissions.only", { who: t(RULE_ORIGINS[rule.origin]) }) },
      note === undefined ? undefined : { text: "{note}", parts: { note } },
      isApprovalRule(rule) ? { text: t("settings.permissions.since", { day: localDayWithYear(rule.createdAt, timeZone) }) } : undefined,
    ]);
  };
}

/** Whether Tavi wrote a note itself: it reads otherwise in another language. */
const isTavisNote = (note: string): boolean => ruleNoteIn(note, () => "") === "";

/**
 * Which calls a rule, or one approval's grants, are for: what a person can read of them, the whole of it being under
 * Details. All of them are said, and nothing at all when one is for every call.
 */
function onlyWhat(
  t: ReturnType<typeof useT>,
  calls: readonly { readonly toolId: string; readonly argMatcher?: string | undefined }[],
  approved: boolean,
): readonly Said[] {
  const said = new Map<string, Set<string>>();
  for (const { toolId, argMatcher } of calls) {
    if (argMatcher === undefined) return [];
    const { text, what } = onlyCalls(t, toolId, argMatcher, approved);
    const whats = said.get(text) ?? new Set<string>();
    if (what !== undefined) whats.add(what);
    said.set(text, whats);
  }
  return [...said].map(([text, whats]) => (whats.size === 0 ? { text } : { text, parts: { what: <Codes of={[...whats]} /> } }));
}

/** Ids and matchers as they are stored, with commas between. */
function Codes({ of }: { readonly of: readonly string[] }) {
  return of.map((code, index) => (
    <Fragment key={code}>
      {index === 0 ? null : ", "}
      <code>{code}</code>
    </Fragment>
  ));
}

/** The rule as it is stored, for whoever works in the terminal. */
function Pattern({ rule }: { readonly rule: ToolRule }) {
  const t = useT();
  return (
    <>
      <code>{rule.toolPattern}</code>
      {rule.argMatcher === undefined ? null : (
        <>
          {" "}
          <code>{displaySafe(rule.argMatcher)}</code>
        </>
      )}
      {rule.workspaceId === "*" && rule.source !== "shipped" ? ` · ${t("settings.permissions.allWorkspaces")}` : null}
    </>
  );
}

/** Something Tavi does without asking: taken back here, unless it was allowed where Tavi was started or by an admin. */
function AllowedRow({ busy, onAskAgain, ...of }: RuleProps & { readonly busy: boolean; readonly onAskAgain: () => void }) {
  const t = useT();
  const narrowed = useNarrowed();
  const { rule, admin, tools } = of;
  const label = ruleDeed(t, rule, tools);
  const words = { label, help: narrowed(rule), mark: markOf(of) };
  const why = rule.note === undefined || !isTavisNote(rule.note) ? undefined : <p>{ruleNoteIn(rule.note, translateCore)}</p>;
  const details = (
    <Details of={label}>
      {why}
      <p>
        <Pattern rule={rule} />
      </p>
      {admin && rule.source === "flag" ? withParts(t("settings.permissions.fromFlag"), { flag: <code>serve --allow</code> }) : null}
    </Details>
  );
  if (rule.source === "flag") return <ValueRow {...words} value={t("settings.action.onComputer")} details={details} />;
  // One that holds for everybody is an admin's to take back.
  if (!admin && rule.principalId === undefined) return <ValueRow {...words} value={t("settings.permissions.anAdmin")} details={details} />;
  return (
    <ActionRow
      {...words}
      busy={busy}
      deeds={[{ label: t("settings.permissions.askAgain"), name: `${t("settings.permissions.askAgain")}: ${label}`, onPress: onAskAgain }]}
      details={details}
    />
  );
}

/** Something always asked about, or never done: loosened only on Tavi's computer, or on the page of its app that set it. */
function HeldRow(of: RuleProps) {
  const t = useT();
  const narrowed = useNarrowed();
  const { rule, admin, tools } = of;
  const label = ruleDeed(t, rule, tools);
  const words = { label, help: narrowed(rule), value: t(DECISIONS[rule.decision]), mark: markOf(of) };
  if (!admin || isOwnerWideRule(rule.ruleId))
    return (
      <ValueRow
        {...words}
        details={
          <Details of={label}>
            <p>
              <Pattern rule={rule} />
            </p>
            {isOwnerWideRule(rule.ruleId) ? <p>{t("settings.permissions.onAppPage")}</p> : null}
          </Details>
        }
      />
    );
  return (
    <ValueRow
      {...words}
      help={
        <>
          {words.help}
          {words.help === undefined ? null : " · "}
          {t("settings.permissions.loosenOnComputer")}
        </>
      }
      details={
        <CommandDetails of={label} command={`tavi permissions rm ${rule.ruleId}`}>
          <Pattern rule={rule} />
        </CommandDetails>
      }
    />
  );
}

/** A rule Tavi comes with: why, or, for one of some tasks alone, which those are, with why under Details. */
function ShippedRow(of: RuleProps) {
  const t = useT();
  const narrowed = useNarrowed();
  const { rule, tools, admin } = of;
  const label = ruleDeed(t, rule, tools);
  const why = rule.note === undefined ? undefined : ruleNoteIn(rule.note, translateCore);
  return (
    <ValueRow
      label={label}
      help={rule.origin === undefined ? why : narrowed(rule)}
      value={t(DECISIONS[rule.decision])}
      mark={markOf(of)}
      details={
        <Details of={label}>
          {/* It names the flag that lifts it: an admin's alone to use. */}
          {rule.origin === undefined || why === undefined || !admin ? null : <p>{why}</p>}
          <Pattern rule={rule} />
        </Details>
      }
    />
  );
}

/** What one approval allows until its time is up, in one chat. */
function GrantRow({
  decision,
  tools,
  busy,
  onAskAgain,
}: {
  readonly decision: readonly ListedSessionGrant[];
  readonly tools: NamedTools | undefined;
  readonly busy: boolean;
  readonly onAskAgain: (grantId: string) => void;
}) {
  const t = useT();
  const timeZone = useTimeZone();
  const [grant] = decision;
  if (grant === undefined) return null;
  const label = grantDeed(
    t,
    decision.map(({ toolId }) => toolId),
    tools,
  );
  const matchers = [...new Set(decision.flatMap(({ argMatcher }) => (argMatcher === undefined ? [] : [displaySafe(argMatcher)])))];
  return (
    <ActionRow
      label={label}
      help={line([
        ...onlyWhat(t, decision, true),
        {
          text: t("settings.permissions.inChat"),
          parts: {
            chat: (
              <AppLink href={taskPath(grant.taskId)} onFollow={undefined}>
                {displaySafe(grant.taskTitle ?? grant.taskId)}
              </AppLink>
            ),
          },
        },
        grant.expiresAt === undefined
          ? undefined
          : { text: t("settings.permissions.until", { until: whenLocal(grant.expiresAt, timeZone) }) },
      ])}
      busy={busy}
      deeds={[
        {
          label: t("settings.permissions.askAgain"),
          name: `${t("settings.permissions.askAgain")}: ${label}`,
          onPress: () => onAskAgain(grant.grantId),
        },
      ]}
      details={
        <Details of={label}>
          <p>
            <Codes of={[...new Set(decision.map(({ toolId }) => toolId))]} />
            {matchers.length === 0 ? null : (
              <>
                {" · "}
                <Codes of={matchers} />
              </>
            )}
          </p>
          {t("settings.permissions.grantedBy", { by: grant.createdBy, id: grant.taskId })}
        </Details>
      }
    />
  );
}

/** What guards Tavi against what it reads, and keeps keys out of what it is shown. */
function Protection({ held: { data, error, reload, replace } }: { readonly held: ReturnType<typeof useLoaded<WorkspaceSettingsAnswer>> }) {
  const t = useT();
  const shown =
    data !== undefined &&
    (data.effective.securityTaint !== undefined ||
      data.effective.securityInjectionDetector !== undefined ||
      data.effective.redactToolResults !== undefined);
  if (!shown && error === undefined) return null;
  const setting = data === undefined ? undefined : { answer: data, reload, replace };
  return (
    <SettingGroup title={t("settings.permissions.protection")}>
      {setting === undefined || data === undefined ? (
        <LoadState error={error} reload={reload} loading={false} />
      ) : (
        <>
          {data.effective.securityTaint === undefined ? null : <HiddenOrders {...setting} />}
          {data.effective.securityInjectionDetector === undefined ? null : <Tricks {...setting} />}
          {data.effective.redactToolResults === undefined ? null : <HideSecrets {...setting} />}
        </>
      )}
    </SettingGroup>
  );
}

const TAINT_WORDS: Readonly<Record<TaintMode, UiKey>> = {
  enforce: "settings.permissions.taint.enforce",
  observe: "settings.permissions.taint.observe",
  off: "settings.permissions.taint.off",
};

const TAINT_RANK: Readonly<Record<TaintMode, number>> = { off: 0, observe: 1, enforce: 2 };

/**
 * `security.taint`: once a page, a mail or a file is in a chat, `enforce` asks before a call that could send data out,
 * use a credential or save something (the default); `observe` decides as before and records what it would have asked.
 * A page only makes it stricter, as the owner refuses a lower mode from one: at its strictest there is nothing to choose.
 */
function HiddenOrders(held: HeldSettings) {
  const t = useT();
  const save = useSaveSetting(held);
  const stored = held.answer.settings.securityTaint ?? DEFAULT_TAINT_MODE;
  const setting = useSetting<string>(stored, (mode) => save("securityTaint", mode));
  const { taintPolicy } = held.answer;
  const label = t("settings.permissions.orders");
  const words = { label, help: `${t("settings.permissions.ordersHelp")} ${t("settings.permissions.loosenOnComputer")}` };
  const details = (
    <CommandDetails of={label} command="tavi permissions taint observe">
      {taintPolicy === undefined
        ? null
        : withParts(t("settings.permissions.taintPolicy"), { flag: <code>serve --taint-policy {taintPolicy}</code> })}
    </CommandDetails>
  );
  const stricter = TAINT_MODES.filter((mode) => TAINT_RANK[mode] >= TAINT_RANK[stored]);
  // What Tavi was started with holds until it is started without it, whatever is saved.
  if (taintPolicy !== undefined || stricter.length < 2)
    return <ValueRow {...words} value={t(TAINT_WORDS[taintPolicy ?? stored])} details={details} />;
  return (
    <ChoiceRow {...words} setting={setting} details={details}>
      {stricter.map((mode) => (
        <option key={mode} value={mode}>
          {t(TAINT_WORDS[mode])}
        </option>
      ))}
    </ChoiceRow>
  );
}

const DETECTOR_WORDS: Readonly<Record<InjectionDetectorMode, UiKey>> = {
  off: "settings.permissions.detector.off",
  patterns: "settings.permissions.detector.patterns",
  model: "settings.permissions.detector.model",
};

/**
 * `security.injectionDetector`: reads what came from outside and flags a call made after a likely trick. A hit adds a
 * warning and high risk to the call's approval, and never allows, refuses or lowers anything.
 */
function Tricks(held: HeldSettings) {
  const t = useT();
  const save = useSaveSetting(held);
  const setting = useSetting<string>(held.answer.effective.securityInjectionDetector ?? "off", (mode) =>
    save("securityInjectionDetector", mode),
  );
  return (
    <ChoiceRow label={t("settings.permissions.detector")} help={t("settings.permissions.detectorHelp")} setting={setting}>
      {INJECTION_DETECTOR_MODES.map((mode) => (
        <option key={mode} value={mode}>
          {t(DETECTOR_WORDS[mode])}
        </option>
      ))}
    </ChoiceRow>
  );
}

/** Covering what looks like a key in a tool's answer: on by default, and the mark it leaves is never written back. */
function HideSecrets(held: HeldSettings) {
  const t = useT();
  const save = useSaveSetting(held);
  // On is the default, so turning it on clears the key.
  const setting = useSetting(held.answer.effective.redactToolResults !== false, (on) => save("redactToolResults", on ? undefined : "off"));
  return (
    <SwitchRow
      label={t("settings.redact.title")}
      help={t("settings.redact.help")}
      setting={setting}
      details={
        <Details of={t("settings.redact.title")}>
          {withParts(t("settings.redact.more"), {
            placeholder: <code>[redacted:&lt;kind&gt;]</code>,
            command: <Command>tavi config set tools.redactResults off</Command>,
          })}
        </Details>
      }
    />
  );
}
