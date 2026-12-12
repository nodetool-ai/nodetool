import React from "react";
import isEqual from "../../utils/isEqual";
import ASRModelMenuDialog from "../model_menu/ASRModelMenuDialog";
import type { ModelPack, UnifiedModel } from "../../stores/ApiTypes";
import { useProviderModelLookup } from "../../hooks/useModelsByProvider";
import ModelSelectButton from "./shared/ModelSelectButton";
import useModelSelectMenu from "./shared/useModelSelectMenu";
import { modelLabelFromId } from "../../utils/modelNormalization";
import { getProviderDisplayName } from "../../utils/providerDisplay";
interface ASRModelSelection {
  type: "asr_model";
  id: string;
  provider: string;
  name: string;
}

interface ASRModelSelectProps {
  /** Only these providers' models are offered. */
  allowedProviders?: string[];
  onChange: (value: ASRModelSelection) => void;
  value: string;
  provider?: string;
  recommendedModels?: UnifiedModel[];
  modelPacks?: ModelPack[];
}

const ASRModelSelect: React.FC<ASRModelSelectProps> = ({
  allowedProviders,
  onChange,
  value,
  provider,
  recommendedModels,
  modelPacks
}) => {
  const { anchorEl, buttonRef, handleClick, handleClose, handleSelect } =
    useModelSelectMenu("asr_model", onChange);

  // Only the selected model's provider is fetched, to show its details.
  const currentSelectedModelDetails = useProviderModelLookup(
    "asr",
    provider,
    value
  );

  return (
    <>
      <ModelSelectButton
        ref={buttonRef}
        active={!!value}
        label={
          currentSelectedModelDetails?.name ||
          (value ? modelLabelFromId(value) : "Select model")
        }
        secondaryLabel={getProviderDisplayName(
          currentSelectedModelDetails?.provider ?? provider
        )}
        subLabel="Select ASR model"
        onClick={handleClick}
      />
      <ASRModelMenuDialog
        allowedProviders={allowedProviders}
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

export default React.memo(ASRModelSelect, isEqual);
