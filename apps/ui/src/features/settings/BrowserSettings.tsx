import { useState, type ReactNode } from "react";

import { DEFAULT_BROWSER_NO_THUMBNAIL_HOSTS, parseNoThumbnailHosts } from "@tavi/contracts";

import { useAction } from "../../hooks/use-action.js";
import { useLoaded } from "../../hooks/use-loaded.js";
import { useSetting } from "../../hooks/use-setting.js";
import { translateNow, useT } from "../../lib/i18n.js";
import { mapOutcome } from "../../lib/ipc.js";
import { shortDay } from "../../lib/time.js";
import { Command } from "../../ui/Command.js";
import { Confirm } from "../../ui/Confirm.js";
import { Details } from "../../ui/Details.js";
import { LoadError, PageHead, PageNote } from "../../ui/Parts.js";
import { SettingGroup } from "../../ui/SettingGroup.js";
import { ActionRow, TextRow } from "../../ui/SettingRow.js";
import { withParts } from "../../ui/with-parts.js";
import { browserRecipes, clearBrowserProfile, proposeSiteNote } from "../center/browser-api.js";
import { useAdmin, useWorkspace } from "../shell/Workspace.js";
import { CommandDetails } from "./CommandDetails.js";
import type { SettingActionProps } from "./types.js";
import { useSaveSetting, useWorkspaceSettings, type HeldSettings } from "./use-workspace-settings.js";

/** The list as the field shows it: comma-separated, `none` for an empty one. */
const hostsText = (hosts: readonly string[]): string => (hosts.length === 0 ? "none" : hosts.join(", "));

/** Settings → Abilities → Web browser: which pages leave no picture, what the browser keeps, and how it does what it did before. */
export function WebBrowserSettings({ household }: { /** Each clears their own browser under Account. */ readonly household: boolean }) {
  const t = useT();
  const { section, state, off, reload, replace } = useWorkspaceSettings();
  return (
    <section className="settings settings-column">
      <PageHead className="settings-head" title={t("settings.webBrowser.title")} description={t("settings.webBrowser.description")} />
      {state}
      {section === undefined ? null : off("tavi.browser") ? (
        <p>{t("settings.abilities.pluginOff")}</p>
      ) : (
        <>
          {section.answer.effective.browserNoThumbnailHosts === undefined ? null : (
            <PagePictures answer={section.answer} reload={reload} replace={replace} />
          )}
          {household ? null : <BrowserProfile busy={section.busy} run={section.run} />}
          <SiteRecipes />
        </>
      )}
    </section>
  );
}

/**
 * The reader's browser profile: the cookies, consent choices and sign-ins the
 * agent's browser keeps between their sessions, cleared here after a
 * confirmation. Clearing closes the sessions open on it first.
 */
export function BrowserProfile({ busy, run }: SettingActionProps) {
  const t = useT();
  const { client, workspaceId } = useWorkspace();
  const admin = useAdmin();
  const [confirming, setConfirming] = useState(false);
  return (
    <SettingGroup title={t("settings.browser.profile.group")}>
      <ActionRow
        label={t("settings.browser.profile.title")}
        help={t("settings.browser.profile.body")}
        busy={busy !== undefined}
        deeds={[
          {
            label: busy === "browser-profile" ? t("settings.browser.profile.clearing") : t("settings.browser.profile.clearShort"),
            name: t("settings.browser.profile.clear"),
            asks: true,
            onPress: () => setConfirming(true),
          },
        ]}
        details={admin ? <CommandDetails of={t("settings.browser.profile.title")} command="tavi browser clear-profile" /> : undefined}
      />
      {confirming ? (
        <Confirm
          title={t("settings.browser.profile.confirmTitle")}
          message={t("settings.browser.profile.confirmMessage")}
          action={t("settings.browser.profile.confirmAction")}
          onClose={() => setConfirming(false)}
          onConfirm={() =>
            run("browser-profile", async () => {
              const outcome = await clearBrowserProfile(client, workspaceId);
              if (!outcome.ok) return outcome;
              const { closed } = outcome.value;
              return {
                ok: true,
                value:
                  closed === 0
                    ? translateNow("settings.browser.profile.cleared")
                    : translateNow("settings.browser.profile.clearedClosed", { count: closed }),
              };
            })
          }
        />
      ) : null}
    </SettingGroup>
  );
}

/** A recipe step in words, as the agent is shown it: what was done, to which control, with the site's own value. */
function recipeStepText(step: {
  readonly kind: string;
  readonly role?: string | undefined;
  readonly label?: string | undefined;
  readonly value?: string | undefined;
}): string {
  const target =
    step.role === undefined && step.label === undefined
      ? translateNow("settings.browser.recipes.page")
      : `${step.role ?? translateNow("settings.browser.recipes.element")}${step.label === undefined ? "" : ` “${step.label}”`}`;
  return `${step.kind} ${target}${step.value === undefined ? "" : ` (${step.value})`}`;
}

/** The note that a recipe was saved as. */
interface SavedNote {
  readonly id: string;
  readonly file: string;
}

/**
 * The site recipes: the steps that last led to results on each site, which the agent is shown the next time it gets
 * there. Each can be forgotten, or saved as a site note of the operator's own, off until it is turned on in a terminal.
 */
function SiteRecipes() {
  const t = useT();
  const { client, workspaceId } = useWorkspace();
  const { data, error, reload } = useLoaded(() => browserRecipes(client, workspaceId));
  const { busy, note, tone, run } = useAction(reload);
  const [forgettingAll, setForgettingAll] = useState(false);
  /** By site. */
  const [saved, setSaved] = useState<Readonly<Record<string, SavedNote>>>({});
  if (error !== undefined) return <LoadError error={error} reload={reload} />;
  const said = <PageNote tone={tone} note={note} />;
  if (data === undefined || data.recipes.length === 0) return said;
  const forget = (host: string | true): Promise<void> =>
    run(`forget:${host}`, async () =>
      mapOutcome(await browserRecipes(client, workspaceId, host), () =>
        host === true
          ? translateNow("settings.browser.recipes.allForgotten")
          : translateNow("settings.browser.recipes.forgotten", { host }),
      ),
    );
  const save = (host: string): Promise<void> =>
    run(
      `save:${host}`,
      async () => {
        const outcome = await proposeSiteNote(client, workspaceId, host);
        if (!outcome.ok) return outcome;
        const { id, file } = outcome.value.proposed;
        setSaved((before) => ({ ...before, [host]: { id, file } }));
        return { ok: true, value: undefined };
      },
      { reload: false },
    );
  const savedWords = ({ id }: SavedNote): ReactNode =>
    withParts(t("settings.browser.recipes.saved"), {
      id: <strong>{id}</strong>,
      off: <strong>{t("settings.browser.recipes.off")}</strong>,
    });
  return (
    <>
      {said}
      <SettingGroup title={t("settings.browser.recipes.title")} about={t("settings.browser.recipes.about")}>
        {data.recipes.map(({ host, steps, uses, updatedAt }) => {
          const kept = saved[host];
          const action = busy === `save:${host}` ? t("ui.parts.saving") : t("settings.browser.recipes.save");
          return (
            <ActionRow
              key={host}
              label={host}
              help={t("settings.browser.recipes.meta", {
                steps: t("settings.browser.recipes.steps", { count: steps.length }),
                uses: t("settings.browser.recipes.uses", { count: uses }),
                day: shortDay(updatedAt.slice(0, 10)),
              })}
              busy={busy !== undefined}
              deeds={
                kept === undefined
                  ? [
                      {
                        label: action,
                        // The words it shows, then which site's: a name that holds its visible text (WCAG 2.5.3).
                        name: t("settings.browser.recipes.saveLabel", { action, host }),
                        onPress: () => void save(host),
                      },
                    ]
                  : []
              }
              more={[{ label: t("settings.browser.recipes.forget"), danger: true, onSelect: () => void forget(host) }]}
              details={
                <>
                  <span role="status" className="setting-help">
                    {kept === undefined ? null : savedWords(kept)}
                  </span>
                  <Details of={host}>
                    {kept === undefined ? null : (
                      <p>
                        {withParts(t("settings.browser.recipes.savedMore"), {
                          file: <code>site-notes/{kept.file}</code>,
                          command: <Command>{`tavi browser site-notes --on ${kept.id}`}</Command>,
                          serve: <Command>tavi serve</Command>,
                        })}
                      </p>
                    )}
                    <ol>
                      {steps.map((step, index) => (
                        <li key={index}>{recipeStepText(step)}</li>
                      ))}
                    </ol>
                  </Details>
                </>
              }
            />
          );
        })}
        <ActionRow
          label={t("settings.browser.recipes.forgetAll")}
          help={t("settings.browser.recipes.forgetAllHint")}
          busy={busy !== undefined}
          deeds={[{ label: t("settings.browser.recipes.forgetAllDeed"), asks: true, onPress: () => setForgettingAll(true) }]}
          details={<CommandDetails of={t("settings.browser.recipes.forgetAll")} command="tavi browser recipes --forget-all" />}
        />
      </SettingGroup>
      {forgettingAll ? (
        <Confirm
          title={t("settings.browser.recipes.forgetAllTitle")}
          message={t("settings.browser.recipes.forgetAllHint")}
          action={t("settings.browser.recipes.forgetAllAction")}
          onClose={() => setForgettingAll(false)}
          onConfirm={() => forget(true)}
        />
      ) : null}
    </>
  );
}

/**
 * The sites whose pages never leave a picture, as a list to edit (`*.example.com` for a domain and its subdomains,
 * `none` for no site) or the usual ones again. A page with a password, payment or one-time-code field leaves none
 * wherever it is.
 */
function PagePictures(held: HeldSettings) {
  const t = useT();
  const save = useSaveSetting(held);
  const { effective, settings } = held.answer;
  const hosts = useSetting(hostsText(effective.browserNoThumbnailHosts ?? []), async (typed) => {
    const parsed = parseNoThumbnailHosts(typed);
    return "invalid" in parsed
      ? { ok: false, message: translateNow("settings.browser.thumbnails.invalid", { host: parsed.invalid }) }
      : await save("browserNoThumbnailHosts", typed);
  });
  const { busy, note, tone, run } = useAction(() => undefined);
  return (
    <SettingGroup title={t("settings.browser.thumbnails.group")}>
      <TextRow
        label={t("settings.browser.thumbnails.title")}
        help={t("settings.browser.thumbnails.body")}
        setting={hosts}
        long
        details={
          <CommandDetails of={t("settings.browser.thumbnails.title")} command="tavi config set browser.noThumbnailHosts">
            {withParts(t("settings.browser.thumbnails.pattern"), { pattern: <code>*.example.com</code>, none: <code>none</code> })}
          </CommandDetails>
        }
      />
      {settings.browserNoThumbnailHosts === undefined ? null : (
        <ActionRow
          label={t("settings.browser.thumbnails.usual")}
          help={hostsText(DEFAULT_BROWSER_NO_THUMBNAIL_HOSTS)}
          busy={busy !== undefined}
          error={tone === "failure" ? note : undefined}
          deeds={[
            {
              label: t("settings.browser.thumbnails.reset"),
              onPress: () => void run("usual", async () => mapOutcome(await save("browserNoThumbnailHosts", undefined), () => undefined)),
            },
          ]}
        />
      )}
    </SettingGroup>
  );
}
