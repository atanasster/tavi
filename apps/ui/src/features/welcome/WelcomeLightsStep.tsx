import { useState } from "react";

import { thingLines, titleOfThing } from "@tavi/contracts";

import { translateCore, useT } from "../../lib/i18n.js";
import { Button } from "../../ui/Button.js";
import { lazyModule } from "../../ui/lazy-module.js";
import { Notice, Pending } from "../../ui/Parts.js";
import { ViewBoundary } from "../../ui/ViewBoundary.js";
import { useThings } from "../settings/use-things.js";
import type { StepProps } from "./WelcomeStepParts.js";

const addThing = lazyModule(() => import("../settings/AddThing.js").then((module) => module.AddThing));

/** The home's lights and plugs, added one after the other by the same window that Home devices has. */
export function LightsStep({ onDone }: StepProps) {
  const t = useT();
  const { list, error, look, replace, askThings, dialog } = useThings({ withControls: false });
  const [isAdding, setAdding] = useState(false);
  if (list === undefined) return <Pending error={error} reload={look} status />;
  const placed = thingLines(list.things.filter(({ isNew }) => isNew !== true));
  return (
    <div className="welcome-voice">
      {placed.length === 0 ? null : <Notice>{placed.map(({ first }) => titleOfThing(first, translateCore)).join(", ")}</Notice>}
      <div className="actions">
        <Button variant={placed.length === 0 ? "primary" : "default"} onClick={() => setAdding(true)}>
          {translateCore("things.flow.title")}
        </Button>
        {placed.length === 0 ? null : (
          <Button variant="primary" onClick={onDone}>
            {t("welcome.action.continue")}
          </Button>
        )}
      </div>
      <p className="muted">{t("welcome.lights.later")}</p>
      {isAdding ? (
        <ViewBoundary resetKey="add-thing" what="panel" onRetry={addThing.retry}>
          <addThing.Route
            things={list.things}
            list={list}
            askThings={askThings}
            onList={replace}
            onClose={() => {
              setAdding(false);
              look();
            }}
          />
        </ViewBoundary>
      ) : null}
      {dialog}
    </div>
  );
}
