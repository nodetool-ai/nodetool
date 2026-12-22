/**
 * The creator's words for a scene clip blocker. The blockers themselves are
 * English, shared with the agent tools, so they are matched and translated.
 */

import type { TFunction } from "i18next";
import {
  SCENE_CLIP_NO_IMAGE_BLOCKER,
  SCENE_CLIP_PROTECTED_ISSUE
} from "@nodetool-ai/protocol";

import { SCENE_CLIP_NO_REFERENCE_BLOCKER } from "../../hooks/storyboard/useRenderSceneClip";

export const sceneClipBlockerText = (
  blocker: string,
  t: TFunction,
  locale: string
): string => {
  const formatNumber = (value: number): string =>
    new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(value);
  const seconds = (value: number): string =>
    t("screens4_14.storyboard.sceneClip.seconds", {
      value: formatNumber(value)
    });
  if (blocker === "A shot in this scene clip was deleted.") {
    return t("screens4_14.storyboard.sceneClip.blockers.shotDeleted");
  }
  if (blocker === "The shots in this scene clip are no longer next to each other.") {
    return t("screens4_14.storyboard.sceneClip.blockers.notAdjacent");
  }
  if (blocker === "The shots in this scene clip are no longer in one scene.") {
    return t("screens4_14.storyboard.sceneClip.blockers.differentScenes");
  }
  if (blocker === "Add a shot to the board first.") {
    return t("screens4_14.storyboard.sceneClip.blockers.addShot");
  }
  if (blocker === "Render a still for at least one shot.") {
    return t("screens4_14.storyboard.sceneClip.blockers.renderStill");
  }
  if (blocker === "Give an entity on the board a reference image first.") {
    return t("screens4_14.storyboard.sceneClip.blockers.addEntityImage");
  }
  if (blocker === SCENE_CLIP_NO_IMAGE_BLOCKER) {
    return t("sceneClipBracket.noImages");
  }
  if (blocker === SCENE_CLIP_PROTECTED_ISSUE) {
    return t("sceneClipBracket.protected");
  }
  if (blocker === SCENE_CLIP_NO_REFERENCE_BLOCKER) {
    return t("screens4_14.storyboard.sceneClip.blockers.noReference");
  }
  if (blocker === "No video model chosen.") {
    return t("screens4_14.storyboard.sceneClip.blockers.noVideoModel");
  }
  const countLimit = blocker.match(/^(\d+) images is over the limit of (\d+)\. Remove (\d+)\.$/);
  if (countLimit) {
    return t("screens4_14.storyboard.sceneClip.blockers.imageLimit", {
      imageCount: formatNumber(Number(countLimit[1])),
      limit: formatNumber(Number(countLimit[2])),
      remove: formatNumber(Number(countLimit[3]))
    });
  }
  const unavailableDuration = blocker.match(/^(.+) does not offer a (.+) clip\. Pick one of (.+)\.$/);
  if (unavailableDuration) {
    const choices = unavailableDuration[3]
      .split(", ")
      .map((choice) => {
        const value = Number(choice.replace(/s$/, ""));
        return Number.isFinite(value) ? seconds(value) : choice;
      })
      .join(", ");
    const durationValue = Number(unavailableDuration[2].replace(/s$/, ""));
    return t("screens4_14.storyboard.sceneClip.blockers.durationUnavailable", {
      model: unavailableDuration[1],
      duration: Number.isFinite(durationValue)
        ? seconds(durationValue)
        : unavailableDuration[2],
      choices
    });
  }
  const tooLong = blocker.match(/^The take runs (.+)\. One take renders at most (.+)\.$/);
  if (tooLong) {
    const durationValue = Number(tooLong[1].replace(/s$/, ""));
    const limitValue = Number(tooLong[2].replace(/s$/, ""));
    return t("screens4_14.storyboard.sceneClip.blockers.durationLimit", {
      duration: Number.isFinite(durationValue) ? seconds(durationValue) : tooLong[1],
      limit: Number.isFinite(limitValue) ? seconds(limitValue) : tooLong[2]
    });
  }
  const clipRange = blocker.match(/^A scene clip covers (\d+) to (\d+) shots\.$/);
  if (clipRange) {
    return t("screens4_14.storyboard.sceneClip.blockers.shotRange", {
      min: formatNumber(Number(clipRange[1])),
      max: formatNumber(Number(clipRange[2]))
    });
  }
  return blocker;
};
