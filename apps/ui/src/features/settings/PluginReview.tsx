import { Fragment, useState, type ReactNode } from "react";

import type { PluginView } from "@tavi/contracts";

import { useT } from "../../lib/i18n.js";
import type { Outcome } from "../../lib/ipc.js";
import { Button } from "../../ui/Button.js";
import { Command } from "../../ui/Command.js";
import { Details } from "../../ui/Details.js";
import { Modal } from "../../ui/Modal.js";
import { Failure, Notice } from "../../ui/Parts.js";
import { withParts } from "../../ui/with-parts.js";
import { needsTerminal, newInVersion, pluginName, reviewParts, type PluginVersionView } from "./plugin-words.js";

/** Text whose `backticked` spans (a tool id, as a hook's reads name it) are shown as code, not as backticks. */
export function withCode(text: string): ReactNode {
  return text.split(/`([^`]+)`/).map((part, index) =>
    // Split on a captured group: every odd part was between backticks.
    index % 2 === 1 ? <code key={index}>{part}</code> : <Fragment key={index}>{part}</Fragment>,
  );
}

/** Lines of what a plugin declares: each a thing of its own. */
export function PluginLines({ lines, author = false }: { readonly lines: readonly string[]; readonly author?: boolean }) {
  return (
    <ul className="plugin-lines" {...(author ? { "data-source": "author" } : {})}>
      {lines.map((line) => (
        <li key={line}>{withCode(line)}</li>
      ))}
    </ul>
  );
}

/**
 * One proposed version, all that it declares, and the yes or no. What is new since the version that runs comes first. A
 * page's yes runs it apart from Tavi; a version that cannot run so is approved on Tavi's computer only.
 */
export function PluginReview({
  plugin,
  version,
  decide,
  onClose,
}: {
  readonly plugin: PluginView;
  readonly version: PluginVersionView;
  readonly decide: (approve: boolean) => Promise<Outcome<unknown>>;
  readonly onClose: () => void;
}) {
  const t = useT();
  const [deciding, setDeciding] = useState(false);
  const [failure, setFailure] = useState<string>();
  const name = pluginName(plugin);
  const fresh = newInVersion(plugin, version);
  const answer = (approve: boolean): void => {
    setDeciding(true);
    setFailure(undefined);
    void decide(approve).then((outcome) => {
      setDeciding(false);
      if (outcome.ok) onClose();
      else setFailure(outcome.message);
    });
  };
  return (
    <Modal title={t("settings.plugins.reviewTitle", { name, version: version.version })} wide busy={deciding} onClose={onClose}>
      {plugin.description === "" ? null : <p>{withCode(plugin.description)}</p>}
      <Notice>
        {plugin.enabled && plugin.activeVersion !== undefined
          ? t("settings.plugins.reviewUpdate", { version: plugin.activeVersion })
          : t("settings.plugins.reviewAbout")}
      </Notice>
      {fresh === undefined ? null : (
        <section className="plugin-review-part">
          <h3>{t("settings.plugins.review.new", { version: plugin.activeVersion ?? "" })}</h3>
          <PluginLines lines={fresh.length === 0 ? [t("settings.plugins.review.nothingNew")] : fresh} />
        </section>
      )}
      {reviewParts(version).map(({ title, lines, author }) => (
        <section key={title} className="plugin-review-part">
          <h3>{t(title)}</h3>
          <PluginLines lines={lines} author={author === true} />
        </section>
      ))}
      {plugin.directory === undefined ? null : (
        <Details of={t("settings.plugins.reviewTitle", { name, version: version.version })}>
          <p>{plugin.id}</p>
          {withParts(t("settings.plugins.review.files"), {
            path: (
              <code>
                {plugin.directory}/{version.version}
              </code>
            ),
          })}
        </Details>
      )}
      {needsTerminal(version) ? (
        <Notice as="div">
          <p>{t("settings.plugins.approveOnComputer")}</p>
          <Command>{`tavi plugins approve ${plugin.id} ${version.version} --in-process`}</Command>
        </Notice>
      ) : null}
      {failure === undefined ? null : <Failure>{failure}</Failure>}
      <div className="actions">
        <Button variant="ghost" disabled={deciding} onClick={onClose}>
          {t("ui.confirm.cancel")}
        </Button>
        <Button variant="danger" disabled={deciding} onClick={() => answer(false)}>
          {t("settings.plugins.reject")}
        </Button>
        {needsTerminal(version) ? null : (
          <Button variant="primary" disabled={deciding} onClick={() => answer(true)}>
            {t("settings.plugins.approve", { version: version.version })}
          </Button>
        )}
      </div>
    </Modal>
  );
}
