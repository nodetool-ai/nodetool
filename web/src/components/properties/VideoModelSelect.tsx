import React from "react";
import { useTranslation } from "react-i18next";
import isEqual from "../../utils/isEqual";
import VideoModelMenuDialog from "../model_menu/VideoModelMenuDialog";
import type {
  ModelPack,
  UnifiedModel,
  VideoModelValue
} from "../../stores/ApiTypes";
import {
  useProviderModelLookup,
  type VideoModelTask
} from "../../hooks/useModelsByProvider";
import ModelSelectButton from "./shared/ModelSelectButton";
import useModelSelectMenu from "./shared/useModelSelectMenu";
import CuratedModelSelect from "./curated/CuratedModelSelect";
import { useInStudio } from "../../studio/StudioContext";
import {
  forAllTasks,
  forTasks,
  STUDIO_CLIP_MODELS
} from "../../studio/curatedModels";

interface VideoModelSelectProps {
  /** Only these providers' models are offered. */
  allowedProviders?: string[];
  onChange: (value: VideoModelValue) => void;
  value: string;
  provider?: string;
  task?: VideoModelTask | VideoModelTask[];
  recommendedModels?: UnifiedModel[];
  modelPacks?: ModelPack[];
}

const VideoModelSelect: React.FC<VideoModelSelectProps> = ({
  allowedProviders,
  onChange,
  value,
  provider,
  task,
  recommendedModels,
  modelPacks
}) => {
  const { t } = useTranslation();
  const { anchorEl, buttonRef, handleClick, handleClose, handleSelect } =
    useModelSelectMenu("video_model", onChange);
  const inStudio = useInStudio();

  // Only the selected model's provider is fetched, to show its name.
  const currentSelectedModelDetails = useProviderModelLookup(
    "video",
    provider,
    value
  );

  if (inStudio) {
    return (
      <CuratedModelSelect
        capability="text_to_video"
        label={t("i18n-next119.properties.videoModel")}
        options={
          Array.isArray(task)
            ? forAllTasks(STUDIO_CLIP_MODELS, task)
            : forTasks(STUDIO_CLIP_MODELS, task)
        }
        value={value}
        onChange={onChange}
      />
    );
  }

  return (
    <>
      <ModelSelectButton
        ref={buttonRef}
        active={!!value}
        label={currentSelectedModelDetails?.name || value || t("i18n-next119.properties.selectModel")}
        subLabel="Select video model"
        onClick={handleClick}
      />
      <VideoModelMenuDialog
        allowedProviders={allowedProviders}
        open={!!anchorEl}
        anchorEl={anchorEl}
        onClose={handleClose}
        onModelChange={handleSelect}
        task={task}
        recommendedModels={recommendedModels}
        modelPacks={modelPacks}
      />
    </>
  );
};

export default React.memo(VideoModelSelect, isEqual);
