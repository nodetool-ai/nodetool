import React, { useMemo } from "react";
import isEqual from "../../utils/isEqual";
import AudioToAudioModelMenuDialog from "../model_menu/AudioToAudioModelMenuDialog";
import type {
  AudioToAudioModelValue,
  ModelPack,
  UnifiedModel
} from "../../stores/ApiTypes";
import { useProviderModelLookup } from "../../hooks/useModelsByProvider";
import ModelSelectButton from "./shared/ModelSelectButton";
import useModelSelectMenu from "./shared/useModelSelectMenu";
import { isString } from "../../utils/typePredicates";

interface AudioToAudioModelSelectProps {
  onChange: (value: AudioToAudioModelValue) => void;
  value: string | AudioToAudioModelValue;
  recommendedModels?: UnifiedModel[];
  modelPacks?: ModelPack[];
}

const AudioToAudioModelSelect: React.FC<AudioToAudioModelSelectProps> = ({
  onChange,
  value,
  recommendedModels,
  modelPacks
}) => {
  const { anchorEl, buttonRef, handleClick, handleClose, handleSelect } =
    useModelSelectMenu("audio_to_audio_model", onChange);

  const modelId = useMemo(() => {
    if (isString(value)) {
      return value;
    }
    return value?.id || "";
  }, [value]);

  const modelProvider = useMemo(
    () => (typeof value === "object" ? value?.provider ?? "" : ""),
    [value]
  );

  // Only the selected model's provider is fetched, to show its details.
  const currentSelectedModelDetails = useProviderModelLookup(
    "audio_to_audio",
    modelProvider,
    modelId
  );

  return (
    <>
      <ModelSelectButton
        ref={buttonRef}
        active={!!modelId}
        label={
          currentSelectedModelDetails?.name ||
          modelId ||
          "Select audio-to-audio model"
        }
        subLabel="Select audio-to-audio model"
        onClick={handleClick}
      />
      <AudioToAudioModelMenuDialog
        open={!!anchorEl}
        anchorEl={anchorEl}
        onClose={handleClose}
        onModelChange={handleSelect}
        recommendedModels={recommendedModels}
        modelPacks={modelPacks}
      />
    </>
  );
};

export default React.memo(AudioToAudioModelSelect, isEqual);
