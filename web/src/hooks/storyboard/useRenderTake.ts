/**
 * useRenderTake
 *
 * What the next take of a shot's clip is rendered with, and how to send it.
 * A shot that other shots play from owns a scene clip, so the whole run is
 * rendered again. Any other shot renders alone. Both use the settings and the
 * references of the shots as they are now, plus the take's direction.
 */

import { useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import {
  clipPromptFor,
  sceneForShot,
  shotRenderMode,
  type ClipTakeOrigin,
  type SceneClipDirection,
  type Shot
} from "@nodetool-ai/protocol";

import {
  useStoryboardStore,
  type StoryboardBoard
} from "../../stores/storyboard/StoryboardStore";
import { sceneClipBlockerText } from "../../components/storyboard/sceneClipBlockerText";
import { useGenerateShot } from "./useGenerateShot";
import { useRenderSceneClip } from "./useRenderSceneClip";
import { CLIP_RESOLUTION } from "./renderSpec";
import { priceRenderStep } from "./shotCostPricing";
import { useShotDuration } from "./useShotDuration";

const NO_CLIP: SceneClipDirection = { id: "", prompt: "", shot_ids: [] };

/**
 * The run of shots that plays from this shot's clip, with the settings saved
 * for it, or null when the shot plays alone.
 */
export const sceneClipOfOwner = (
  board: Pick<StoryboardBoard, "shots" | "sceneClips"> | undefined,
  ownerShotId: string
): SceneClipDirection | null => {
  const covered = (board?.shots ?? [])
    .filter((shot) => shot.covered_by?.shot_id === ownerShotId)
    .sort(
      (a, b) =>
        (a.covered_by?.start_seconds ?? 0) - (b.covered_by?.start_seconds ?? 0)
    );
  if (covered.length === 0) {
    return null;
  }
  const saved = board?.sceneClips?.find(
    (clip) => clip.shot_ids[0] === ownerShotId
  );
  return {
    ...(saved ?? { id: ownerShotId, prompt: "" }),
    shot_ids: [ownerShotId, ...covered.map((shot) => shot.id)]
  };
};

export interface TakeRender {
  /** The clip's prompt, without a take's direction. */
  prompt: string;
  modelName: string | null;
  seconds: number;
  /** USD, or null when no price is published. */
  cost: number | null;
  /** Why the take cannot render, or null. */
  blocker: string | null;
  send: (origin: ClipTakeOrigin) => Promise<void>;
}

/** A still starts one shot, so a shot in a scene clip cannot use it alone. */
const IN_SCENE_CLIP =
  "This shot plays in a scene clip. Take it out of the scene clip in the storyboard first.";

export const useRenderTake = (
  boardId: string,
  shot: Shot,
  /** Start the clip from this still, not from the shot's own settings. */
  stillAssetId?: string
): TakeRender => {
  const { t, i18n } = useTranslation();
  const board = useStoryboardStore((state) => state.boards[boardId]);
  const clip = useMemo(() => sceneClipOfOwner(board, shot.id), [board, shot.id]);
  const scene = useRenderSceneClip(boardId, clip ?? NO_CLIP);
  const { generateClip } = useGenerateShot();
  const shotDuration = useShotDuration(boardId, shot);

  const model = clip
    ? scene.settings.model
    : (shot.clip_model ?? board?.videoModel ?? null);
  const seconds = clip
    ? scene.settings.duration_seconds
    : (shotDuration.seconds ?? shot.duration_seconds ?? 0);
  const resolution = clip ? scene.settings.resolution : CLIP_RESOLUTION;

  const cost = useMemo(
    () =>
      model && seconds > 0
        ? priceRenderStep(
            "Clip",
            { id: model.id, provider: model.provider ?? null, name: model.name },
            "clip model",
            resolution,
            seconds,
            []
          ).cost
        : null,
    [model, seconds, resolution]
  );

  const prompt = useMemo(
    () =>
      clip
        ? (scene.plan?.compiled.prompt ?? "")
        : clipPromptFor(
            shot,
            {
              scene: sceneForShot(shot, board?.screenplay?.scenes),
              style: board?.style ?? ""
            },
            stillAssetId ? "keyframe" : shotRenderMode(shot)
          ),
    [clip, scene.plan, shot, board?.screenplay?.scenes, board?.style, stillAssetId]
  );

  const blocker = stillAssetId && (clip || shot.covered_by)
    ? IN_SCENE_CLIP
    : clip
    ? scene.blockers[0]
      ? sceneClipBlockerText(scene.blockers[0], t, i18n.language)
      : null
    : model
      ? null
      : "Pick a video model for this shot in the storyboard.";

  const { renderSceneClip } = scene;
  const send = useCallback(
    async (take: ClipTakeOrigin): Promise<void> => {
      const store = useStoryboardStore.getState();
      const now = store.getBoard(boardId);
      const run = sceneClipOfOwner(now, shot.id);
      if (run && !take.still_asset_id) {
        await renderSceneClip(run, take);
        return;
      }
      const current = now?.shots.find((candidate) => candidate.id === shot.id);
      if (!current) {
        throw new Error("This shot no longer exists.");
      }
      await generateClip(boardId, current, undefined, undefined, {
        take,
        ...(take.still_asset_id && {
          inputOverride: { mode: "still", stillAssetId: take.still_asset_id }
        })
      });
    },
    [boardId, shot.id, renderSceneClip, generateClip]
  );

  return {
    prompt,
    modelName: model ? (model.name ?? model.id) : null,
    seconds,
    cost: cost !== null && cost > 0 ? cost : null,
    blocker,
    send
  };
};

export default useRenderTake;
