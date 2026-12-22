/**
 * sceneClipBatch — what the batch clip action renders as scene clips.
 *
 * The board's groups come from `sceneClipGroups`. A rendered or rendering
 * saved clip is skipped, a blocked one is reported, and every shot in a group
 * is left out of the single-shot renders.
 */

import {
  sceneClipDurationFor,
  sceneClipGroups
} from "@nodetool-ai/protocol";
import type {
  Entity,
  SceneClipDirection,
  SceneClipGroup,
  ShotModelRef
} from "@nodetool-ai/protocol";

import type { StoryboardBoard } from "../../stores/storyboard/StoryboardStore";
import { sceneClipStatus } from "../../components/storyboard/sceneClips";
import { priceRenderStep } from "./shotCostPricing";
import {
  planSceneClip,
  resolveSceneClipSettings,
  sceneClipBlockers,
  sceneClipPlanEntities
} from "./useRenderSceneClip";
import { oneTakeMaxSeconds, type OneTakeCatalogModel } from "./useRenderOneTake";

export interface SceneClipBatchItem {
  group: SceneClipGroup;
  /** What to save on the board. An automatic group has an empty id. */
  saved: SceneClipDirection;
  /** What to send: `saved` with the batch's model and a duration it offers. */
  send: SceneClipDirection;
  ownerShotId: string;
  cost: number | null;
}

export interface SceneClipBatch {
  render: SceneClipBatchItem[];
  blocked: { group: SceneClipGroup; blockers: string[] }[];
  /** Shots a scene clip accounts for, rendered, blocked or skipped. */
  groupedShotIds: ReadonlySet<string>;
  /** Why some groups have no price. */
  reasons: string[];
  notes: string[];
}

export interface SceneClipBatchInput {
  board: StoryboardBoard | undefined;
  library: readonly Entity[] | undefined;
  catalog: readonly OneTakeCatalogModel[];
  remembered: readonly ShotModelRef[];
  /** The video model for groups that name none. */
  model: ShotModelRef | null;
  /** The shots the batch was asked to give a clip. */
  targetIds: ReadonlySet<string>;
  /** True when the creator picked the targets, so their clips are replaced. */
  selection: boolean;
}

/** The longest clip `model` renders, for grouping. */
export const sceneClipMaxSeconds = (
  model: ShotModelRef | null,
  catalog: readonly OneTakeCatalogModel[]
): number =>
  oneTakeMaxSeconds(
    catalog.find(
      (entry) => entry.id === model?.id && entry.provider === model.provider
    )
  );

export function planSceneClipBatch(input: SceneClipBatchInput): SceneClipBatch {
  const { board, library, catalog, remembered, model, targetIds, selection } =
    input;
  const batch: SceneClipBatch = {
    render: [],
    blocked: [],
    groupedShotIds: new Set(),
    reasons: [],
    notes: []
  };
  if (!board) {
    return batch;
  }
  const grouped = new Set<string>();
  const groups = sceneClipGroups(board.shots, board.sceneClips, {
    maxSeconds: sceneClipMaxSeconds(model, catalog),
    ...(selection && {
      replaceShotIds: targetIds,
      onlyShotIds: targetIds
    })
  });
  for (const group of groups) {
    group.shot_ids.forEach((id) => grouped.add(id));
    if (group.clip) {
      const status = sceneClipStatus(board.shots, group.clip);
      if (status === "rendered" || status === "rendering") {
        continue;
      }
    }
    if (!group.shot_ids.some((id) => targetIds.has(id))) {
      continue;
    }
    const saved: SceneClipDirection = group.clip ?? {
      id: "",
      prompt: "",
      shot_ids: group.shot_ids
    };
    const send: SceneClipDirection = {
      ...saved,
      model: saved.model ?? model
    };
    const offered = resolveSceneClipSettings(board, send, catalog, remembered);
    send.duration_seconds ??= sceneClipDurationFor(
      offered.shot_total_seconds,
      offered.catalogModel?.durations
    );
    const settings = resolveSceneClipSettings(board, send, catalog, remembered);
    const plan = planSceneClip(
      board,
      send,
      sceneClipPlanEntities(board, send, library)
    );
    const blockers = sceneClipBlockers(board, send, plan, settings);
    if (blockers.length > 0 || !plan || !settings.model) {
      batch.blocked.push({ group, blockers });
      continue;
    }
    const priced = priceRenderStep(
      "Clip",
      settings.model,
      "clip model",
      settings.resolution,
      plan.compiled.duration_seconds,
      batch.notes
    );
    if (priced.cost === null && priced.reason) {
      batch.reasons.push(priced.reason);
    }
    batch.render.push({
      group,
      saved,
      send,
      ownerShotId: plan.firstShot.id,
      cost: priced.cost
    });
  }
  return { ...batch, groupedShotIds: grouped };
}
