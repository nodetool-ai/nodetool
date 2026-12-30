import { useModelProviderSetup } from "../../hooks/useModelProviderSetup";
import { useTranslation } from "react-i18next";
import useSelect from "../../hooks/nodes/useSelect";
import { Text, FlexColumn } from "../ui_primitives";
import { InferenceProvider, InferenceProviderModelValue } from "../../stores/ApiTypes";
import { memo, useCallback, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import isEqual from "../../utils/isEqual";
import Select from "../inputs/Select";
import type { PropertyProps } from "../node/PropertyInput";
import "./InferenceProviderModelSelect.css";

interface HuggingFaceModel {
  id: string;
  author?: string;
  sha?: string;
  pipeline_tag?: string;
  tags?: string[];
  private?: boolean;
  gated?: boolean;
  inference?: string;
  lastModified?: string;
  likes?: number;
  downloads?: number;
  library_name?: string;
}

const fetchModelsForProvider = async (provider: InferenceProvider, pipelineTag: string): Promise<HuggingFaceModel[]> => {
  const response = await fetch(`https://huggingface.co/api/models?inference_provider=${provider}&pipeline_tag=${pipelineTag}&limit=100`);
  if (!response.ok) {
    throw new Error(`Failed to fetch models: ${response.statusText}`);
  }
  return response.json();
};

const providerOptions = [
    { label: "Cerebras", value: "cerebras" },
    { label: "Cohere", value: "cohere" },
    { label: "Fal AI", value: "fal-ai" },
    { label: "Featherless AI", value: "featherless-ai" },
    { label: "Fireworks AI", value: "fireworks-ai" },
    { label: "Groq", value: "groq" },
    { label: "HF Inference", value: "hf-inference" },
    { label: "Hyperbolic", value: "hyperbolic" },
    { label: "Nebius", value: "nebius" },
    { label: "Novita", value: "novita" },
    { label: "Nscale", value: "nscale" },
    { label: "OpenAI", value: "openai" },
    { label: "Replicate", value: "replicate" },
    { label: "Sambanova", value: "sambanova" },
    { label: "Together", value: "together" },
    { label: "Z.AI", value: "zai-org" }
];

const InferenceProviderModelSelect = ({
  property,
  onChange,
  value: rawValue
}: PropertyProps) => {
    const { t } = useTranslation("translation", { keyPrefix: "i18n-next40" });
    const [providerOpen, setProviderOpen] = useState(false);
    const [modelOpen, setModelOpen] = useState(false);
    const closeSelect = useSelect((s) => s.close);
    const { openSetup } = useModelProviderSetup({
      open: providerOpen || modelOpen,
      onClose: closeSelect,
      providerIds: ["huggingface"],
      highlightSecretKey: "HF_TOKEN"
    });
    const value = rawValue as { provider: InferenceProvider; model_id: string };
    const [provider, setProvider] = useState<InferenceProvider>(value.provider);
    const pipelineTag = useMemo(() => {
        switch (property.type.type) {
        case "inference_provider_automatic_speech_recognition_model":
            return "automatic-speech-recognition";
        case "inference_provider_audio_classification_model":
            return "audio-classification";
        case "inference_provider_image_classification_model":
            return "image-classification";
        case "inference_provider_text_classification_model":
            return "text-classification";
        case "inference_provider_summarization_model":
            return "summarization";
        case "inference_provider_text_to_image_model":
            return "text-to-image";
        case "inference_provider_translation_model":
            return "translation";
        case "inference_provider_text_to_text_model":
            return "text-to-text";
        case "inference_provider_text_to_speech_model":
            return "text-to-speech";
        case "inference_provider_text_to_audio_model":
            return "text-to-audio";
        case "inference_provider_text_generation_model":
            return "text-generation";
        case "inference_provider_image_to_image_model":
            return "image-to-image";
        case "inference_provider_image_segmentation_model":
            return "image-segmentation";
        default:
            return "";
        }
    }, [property.type.type]);

    const { data: models, isLoading: isLoadingModels, error: modelsError } = useQuery({
        queryKey: ['inference-models', value.provider, pipelineTag],
        queryFn: () => fetchModelsForProvider(value.provider, pipelineTag),
        enabled: !!value.provider && !!pipelineTag,
        staleTime: 5 * 60 * 1000, // 5 minutes
        gcTime: 10 * 60 * 1000, // 10 minutes
    });

    const handleChangeProvider = useCallback((selectedValue: string) => {
        if (selectedValue === "__add_providers") { openSetup(); return; }
        setProvider(selectedValue);
        onChange({
            type: property.type.type as InferenceProviderModelValue["type"],
            provider: selectedValue,
            model_id: ""
        });
    }, [onChange, property.type, openSetup]);

    const handleChangeModel = useCallback((selectedValue: string) => {
        if (selectedValue === "__add_providers") { openSetup(); return; }
        onChange({
            type: property.type.type as InferenceProviderModelValue["type"],
            model_id: selectedValue,
            provider: provider
        });
    }, [onChange, property.type, provider, openSetup]);

    const modelOptions = useMemo(() => {
        if (!models) {return [];}
        return models.map((model) => ({
            value: model.id,
            label: model.id
        })).sort((a, b) => a.label.localeCompare(b.label));
    }, [models]);

    return (
        <FlexColumn gap={2}>
            <div>
                <Text size="small" className="nt-web-inference-provider-model-select-6f522a-sx-1">
                    {t("inference.provider")}
                </Text>
                <Select
                    onOpenChange={setProviderOpen}
                    options={[
                      ...providerOptions,
                      { value: "__add_providers", label: t("modelSelect.addProvidersEllipsis") }
                    ]}
                    value={value.provider}
                    onChange={handleChangeProvider}
                    placeholder={t("inference.selectProvider")}
                />
            </div>

            {value.provider && (
                <div>
                    <Text size="small" className="nt-web-inference-provider-model-select-6f522a-sx-1">
                        {t("inference.model")}
                    </Text>
                    <Select
                        onOpenChange={setModelOpen}
                        options={[...modelOptions, { value: "__add_providers", label: t("modelSelect.addProvidersEllipsis") }]}
                        value={value.model_id}
                        onChange={handleChangeModel}
                        placeholder={
                            isLoadingModels
                                ? t("modelSelect.loadingModels")
                                : modelsError
                                    ? t("modelSelect.errorLoadingModels")
                                    : t("modelSelect.selectModel")
                        }
                    />
                </div>
            )}
        </FlexColumn>
    );
};

export default memo(InferenceProviderModelSelect, isEqual);
