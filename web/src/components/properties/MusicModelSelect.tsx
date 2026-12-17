import React, { useMemo } from "react";
import isEqual from "../../utils/isEqual";
import MusicModelMenuDialog from "../model_menu/MusicModelMenuDialog";
import type {
  MusicModelValue,
  ModelPack,
  UnifiedModel
} from "../../stores/ApiTypes";
import { useProviderModelLookup } from "../../hooks/useModelsByProvider";
import ModelSelectButton from "./shared/ModelSelectButton";
import useModelSelectMenu from "./shared/useModelSelectMenu";
import { isString } from "../../utils/typePredicates";

interface MusicModelSelectProps {
  onChange: (value: MusicModelValue) => void;
  value: string | MusicModelValue;
  recommendedModels?: UnifiedModel[];
  modelPacks?: ModelPack[];
}

const MusicModelSelect: React.FC<MusicModelSelectProps> = ({
  onChange,
  value,
  recommendedModels,
  modelPacks
}) => {
  const { anchorEl, buttonRef, handleClick, handleClose, handleSelect } =
    useModelSelectMenu("music_model", onChange);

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
    "music",
    modelProvider,
    modelId
  );

  return (
    <>
      <ModelSelectButton
        ref={buttonRef}
        active={!!modelId}
        label={
          currentSelectedModelDetails?.name || modelId || "Select music model"
        }
        subLabel="Select text-to-music model"
        onClick={handleClick}
      />
      <MusicModelMenuDialog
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

export default React.memo(MusicModelSelect, isEqual);
