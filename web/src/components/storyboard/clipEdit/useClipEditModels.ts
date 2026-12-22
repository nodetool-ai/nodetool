/**
 * The two models of a range edit: the image editor for the fixed frame and the
 * video editor for the range. Both start on a usable model.
 */

import { useCallback, useState } from "react";
import type { ShotModelRef } from "@nodetool-ai/protocol";

import {
  useImageModelsByProvider,
  useVideoModelsByProvider
} from "../../../hooks/useModelsByProvider";
import {
  getRememberedModelForTask,
  useLastModelStore
} from "../../../stores/lastModelStore";
import type { ClipEditVideoModel } from "../../../stores/storyboard/clipEditActions";
import type { VideoModel } from "../../../stores/ApiTypes";

const same = (
  model: { id?: string; provider?: string },
  ref: { id?: string; provider?: string } | null | undefined
): boolean => model.id === ref?.id && model.provider === ref?.provider;

const remembered = (
  kind: "image" | "video",
  task: string
): { id: string; provider: string } | null => {
  const value = getRememberedModelForTask(kind, task);
  return value?.model && value.provider
    ? { id: value.model, provider: value.provider }
    : null;
};

/** Only models that edit video are offered. */
export const editsVideo = (model: VideoModel): boolean =>
  model.supported_tasks?.includes("video_to_video") === true;

export interface ClipEditModels {
  videoModel: ClipEditVideoModel | null;
  imageModel: ShotModelRef | null;
  pickVideoModel: (model: ShotModelRef) => void;
  pickImageModel: (model: ShotModelRef) => void;
}

export const useClipEditModels = (
  preferredVideo: readonly (ShotModelRef | null | undefined)[],
  preferredImage: readonly (ShotModelRef | null | undefined)[]
): ClipEditModels => {
  const { models: videoModels } = useVideoModelsByProvider({
    task: "video_to_video"
  });
  const { models: imageModels } = useImageModelsByProvider({
    task: "image_to_image"
  });
  const [videoChoice, setVideoChoice] = useState<ShotModelRef | null>(null);
  const [imageChoice, setImageChoice] = useState<ShotModelRef | null>(null);
  const rememberForTask = useLastModelStore((state) => state.rememberForTask);

  const editors = videoModels.filter(editsVideo);
  const videoModel =
    [videoChoice, ...preferredVideo, remembered("video", "video_to_video")]
      .map((ref) => editors.find((model) => same(model, ref)))
      .find((model) => model !== undefined) ??
    editors[0] ??
    null;

  const imageModel =
    [imageChoice, remembered("image", "image_to_image"), ...preferredImage]
      .map((ref) => imageModels.find((model) => same(model, ref)))
      .find((model) => model !== undefined) ??
    imageModels[0] ??
    null;

  const pickVideoModel = useCallback(
    (model: ShotModelRef) => {
      setVideoChoice(model);
      rememberForTask("video", "video_to_video", {
        provider: model.provider,
        model: model.id
      });
    },
    [rememberForTask]
  );
  const pickImageModel = useCallback(
    (model: ShotModelRef) => {
      setImageChoice(model);
      rememberForTask("image", "image_to_image", {
        provider: model.provider,
        model: model.id
      });
    },
    [rememberForTask]
  );

  return {
    videoModel: videoModel
      ? {
          id: videoModel.id ?? "",
          provider: videoModel.provider ?? "",
          name: videoModel.name,
          supported_tasks: videoModel.supported_tasks,
          durations: videoModel.durations
        }
      : null,
    imageModel: imageModel
      ? ({
          id: imageModel.id ?? "",
          provider: imageModel.provider ?? "",
          name: imageModel.name
        } as ShotModelRef)
      : null,
    pickVideoModel,
    pickImageModel
  };
};
