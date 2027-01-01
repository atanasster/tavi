import { thingLines, titleOfThing } from "@tavi/contracts";
import { useState } from "react";

import { translateCore, useT } from "../../lib/i18n.js";
import { Modal } from "../../ui/Modal.js";
import { LoadState, Notice, PageHead } from "../../ui/Parts.js";
import { RoomsOfThings } from "./HomeThings.js";
import { ThingCards } from "./ThingCards.js";
import { useThings } from "./use-things.js";

/** Settings → Home devices for a member: the lights and plugs that are theirs too, to switch and to set. */
export function MemberThings() {
  const t = useT();
  const { list, controls, error, loading, look } = useThings();
  const [opened, setOpened] = useState<string>();
  const line = thingLines(list?.things ?? []).find(({ all }) => all.some(({ id }) => id === opened));
  return (
    <section className="settings settings-column">
      <PageHead className="settings-head" title={t("settings.hardware.title")} description={t("settings.things.yours")} />
      <LoadState error={error} reload={look} loading={loading && list === undefined} />
      {list?.things.length === 0 ? <Notice>{t("settings.things.noneYours")}</Notice> : null}
      <RoomsOfThings list={list} controls={controls} onOpen={setOpened} />
      {line === undefined ? null : (
        <Modal
          title={titleOfThing(line.first, translateCore)}
          onClose={() => {
            setOpened(undefined);
            look();
          }}
        >
          <ThingCards line={line} controls={controls} />
        </Modal>
      )}
    </section>
  );
}
