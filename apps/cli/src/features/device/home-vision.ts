import { cameraGlanceBudgetMsOf, type ModelTarget, type PersistencePort } from "@tavi/contracts";

import type { TaviRuntime } from "../../runtime/types.js";
import { visionBenchOf } from "../models/vision-bench.js";
import { OWN_DEVICE } from "./holder.js";
import { glanceEdgeOf, predictedGlanceMs, type VisionBench } from "./glance.js";

/**
 * What a workspace's camera glance is sized from: the model now of the Home that Tavi's own device talks in (its own
 * when that Home has one, else the default), whether it runs here, what `tavi models bench --vision` measured of it, and `camera.glanceBudgetMs`. One reading,
 * so the owner's glance and `tavi doctor`'s Vision line say the same.
 */
export interface HomeVision {
  readonly target: ModelTarget | undefined;
  readonly local: boolean;
  /** Whether the model reads images, by its name or what its endpoint reported. */
  readonly readsImages: boolean;
  readonly bench: VisionBench | undefined;
  readonly budgetMs: number;
  /** Whether Home has a model of its own, not the default's: `set-default` then leaves it, and `/model` in Home changes it. */
  readonly own: boolean;
}

/** A workspace's `camera.glanceBudgetMs`: what its glance, and a bench's report of it, are sized within. */
export async function glanceBudgetMsOf(
  repositories: Pick<PersistencePort["repositories"], "workspaceSettings">,
  workspace: string,
): Promise<number> {
  return cameraGlanceBudgetMsOf((await repositories.workspaceSettings.get(workspace)).settings);
}

export async function homeVisionOf(
  runtime: Pick<TaviRuntime, "store" | "holders" | "localChats" | "dataDirectory">,
  workspace: string,
): Promise<HomeVision> {
  const repositories = runtime.store.asPort().repositories;
  const principal = runtime.holders.of(OWN_DEVICE);
  const home = principal === undefined ? undefined : await repositories.tasks.homeOf(workspace, principal);
  const target = await runtime.localChats.chatModelOf(workspace, home);
  const fallback = home === undefined ? undefined : await runtime.localChats.chatModelOf(workspace, undefined);
  return {
    own: home !== undefined && target !== undefined && (fallback?.connectionId !== target.connectionId || fallback.model !== target.model),
    target,
    local: target !== undefined && (await runtime.localChats.locality(target.connectionId)) === "local",
    readsImages: target !== undefined && (await runtime.localChats.targetReadsImages(target)),
    bench: target === undefined ? undefined : visionBenchOf(runtime.dataDirectory, target.connectionId, target.model),
    budgetMs: await glanceBudgetMsOf(repositories, workspace),
  };
}

/** What `tavi doctor` says of vision: Home's model, whether it reads images here, and the glance it would be sent. */
export interface VisionReport {
  readonly model: string;
  readonly readsImages: boolean;
  readonly local: boolean;
  readonly measured: boolean;
  readonly glanceEdge: number;
  readonly glanceMs?: number;
  /** Home's own model, not the default's: `set-default` does not move it, `/model` in Home does. */
  readonly homeOwn: boolean;
}

/** The doctor's vision section, at the board's ease; undefined with no model. */
export function visionReport(vision: HomeVision): VisionReport | undefined {
  if (vision.target === undefined) return undefined;
  const glanceEdge = glanceEdgeOf(vision.bench, vision.budgetMs);
  const glanceMs = vision.bench === undefined ? undefined : predictedGlanceMs(vision.bench, glanceEdge);
  return {
    model: `${vision.target.connectionId}/${vision.target.model}`,
    readsImages: vision.readsImages,
    local: vision.local,
    measured: glanceMs !== undefined,
    glanceEdge,
    ...(glanceMs === undefined ? {} : { glanceMs }),
    homeOwn: vision.own,
  };
}
