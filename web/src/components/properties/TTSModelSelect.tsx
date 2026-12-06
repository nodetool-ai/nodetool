import React, { memo, useState, useCallback, useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";
import isEqual from "../../utils/isEqual";
import TTSModelMenuDialog from "../model_menu/TTSModelMenuDialog";
import useModelPreferencesStore from "../../stores/ModelPreferencesStore";
import type {
  ModelPack,
  TTSModel,
  TTSModelValue,
  UnifiedModel
} from "../../stores/ApiTypes";
import { trpc } from "../../lib/trpc";
import { useQuery } from "@tanstack/react-query";
import ModelSelectButton from "./shared/ModelSelectButton";
import CuratedModelSelect from "./curated/CuratedModelSelect";
import { useInStudio } from "../../studio/StudioContext";
import { STUDIO_VOICES } from "../../studio/curatedModels";
import { Autocomplete, SPACING, getSpacingPx } from "../ui_primitives";
import { isString } from "../../utils/typePredicates";

interface TTSModelSelectProps {
  /** Only these providers' models are offered. */
  allowedProviders?: string[];
  onChange: (value: TTSModelValue) => void;
  value: string | TTSModelValue; // Can be string (legacy) or TTSModelValue object
  recommendedModels?: UnifiedModel[];
  modelPacks?: ModelPack[];
  /** Names the voice control; a form with several of these tells them apart. */
  voiceLabel?: string;
}

/**
 * The voice to keep when the model changes. A voice the new model lists stays.
 * A typed voice id (one the old model did not list) stays too, so a voice id
 * seeded from a script's cast survives picking the model it belongs to.
 * Otherwise the new model's first preset, or nothing.
 */
export function voiceForNewModel(
  current: string,
  currentPresets: readonly string[],
  nextPresets: readonly string[]
): string {
  if (current) {
    if (nextPresets.includes(current)) return current;
    if (!currentPresets.includes(current)) return current;
  }
  return nextPresets[0] ?? "";
}

const TTSModelSelect: React.FC<TTSModelSelectProps> = ({
  allowedProviders,
  onChange,
  value,
  recommendedModels,
  modelPacks,
  voiceLabel
}) => {
  const { t } = useTranslation("translation", { keyPrefix: "i18n-next40" });
  const resolvedVoiceLabel = voiceLabel ?? t("tts.voice");
  const [anchorEl, setAnchorEl] = useState<HTMLElement | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const addRecent = useModelPreferencesStore((s) => s.addRecent);
  const inStudio = useInStudio();
  const { data: models } = useQuery({
    queryKey: ["tts-models"],
    queryFn: () => trpc.models.tts.query() as Promise<TTSModel[]>
  });

  // Extract model ID from value (can be string or TTSModel object)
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

  const currentSelectedModelDetails = useMemo(() => {
    if (!models || !modelId) {
      return null;
    }
    // Prefer (provider, id) match — same model id can exist across providers.
    return models.find(
      (m) =>
        m.id === modelId && (!modelProvider || m.provider === modelProvider)
    ) ?? null;
  }, [models, modelId, modelProvider]);

  // Voices come from the live model list when available, otherwise fall back
  // to the voices stored on the value object (e.g. provider not configured
  // in this session, or the model list hasn't loaded yet).
  const availableVoices = useMemo(() => {
    const live = currentSelectedModelDetails?.voices;
    if (live && live.length > 0) return live;
    if (typeof value === "object" && Array.isArray(value?.voices)) {
      return value.voices;
    }
    return [] as string[];
  }, [currentSelectedModelDetails, value]);

  const selectedVoice = useMemo(() => {
    if (typeof value === "object" && value?.selected_voice) {
      return value.selected_voice;
    }
    return "";
  }, [value]);

  const handleClick = useCallback((event: React.MouseEvent<HTMLElement>) => {
    setAnchorEl(event.currentTarget);
  }, []);

  const handleClose = useCallback(() => {
    setAnchorEl(null);
  }, []);

  const handleDialogModelSelect = useCallback(
    (model: TTSModel) => {
      const nextVoices = model.voices ?? [];
      const modelToPass = {
        type: "tts_model" as const,
        id: model.id,
        provider: model.provider,
        name: model.name || "",
        voices: model.voices || [],
        capabilities: model.capabilities ?? undefined,
        languages: model.languages ?? undefined,
        sample_rate: model.sample_rate ?? null,
        requires_reference_text: model.requires_reference_text ?? false,
        // With no model chosen yet, the voice is a seeded id (a script cast
        // entry's voice_id), never a preset of some other model.
        selected_voice: voiceForNewModel(
          selectedVoice,
          modelId ? availableVoices : [],
          nextVoices
        )
      };
      onChange(modelToPass);
      addRecent({
        provider: model.provider || "",
        id: model.id || "",
        name: model.name || ""
      });
      setAnchorEl(null);
    },
    [onChange, addRecent, selectedVoice, availableVoices, modelId]
  );

  const handleVoiceChange = useCallback(
    (newVoice: string) => {
      const baseProvider =
        currentSelectedModelDetails?.provider ||
        modelProvider ||
        "empty";
      const baseName =
        currentSelectedModelDetails?.name ||
        (typeof value === "object" ? value?.name ?? "" : "");
      const voiceUpdate = {
        type: "tts_model" as const,
        id: modelId,
        provider: baseProvider,
        name: baseName,
        voices: availableVoices,
        selected_voice: newVoice
      };
      const modelToPass = { ...voiceUpdate };
      if (typeof value === "object") {
        Object.assign(modelToPass, value, voiceUpdate);
      }
      onChange(modelToPass);
    },
    [
      onChange,
      modelId,
      modelProvider,
      currentSelectedModelDetails,
      availableVoices,
      value
    ]
  );
  const handleVoiceInput = useCallback(
    (_event: React.SyntheticEvent, newValue: string | null) => {
      const next = (newValue ?? "").trim();
      if (next !== selectedVoice) handleVoiceChange(next);
    },
    [handleVoiceChange, selectedVoice]
  );

  const containerStyle = useMemo(() => ({
    display: "flex" as const,
    flexDirection: "column" as const,
    gap: getSpacingPx(SPACING.xs)
  }), []);

  // A curated voice is one model plus one voice, so Studio picks a voice
  // directly instead of a model picker followed by a voice picker.
  if (inStudio) {
    return (
      <CuratedModelSelect
        capability="text_to_speech"
        label={resolvedVoiceLabel}
        options={STUDIO_VOICES}
        value={selectedVoice}
        onChange={onChange}
      />
    );
  }

  return (
    <div style={containerStyle}>
      <ModelSelectButton
        ref={buttonRef}
        active={!!modelId}
        label={
            currentSelectedModelDetails?.name || modelId || t("tts.selectModel")
        }
        subLabel={t("tts.selectModelDescription")}
        onClick={handleClick}
      />

      {/* Every model takes a voice: a preset from its list, or any voice id
          the provider accepts (a cloned or voice-library voice), typed in. */}
      {modelId && (
        <Autocomplete<string, false, true>
          freeSolo
          autoSelect
          options={availableVoices}
          value={selectedVoice || availableVoices[0] || ""}
          onChange={handleVoiceInput}
          placeholder={
            availableVoices.length > 0
              ? t("tts.selectVoice")
              : t("tts.voiceIdHint")
          }
          helperText={
            availableVoices.length > 0 ? t("tts.voiceIdHint") : undefined
          }
          label={resolvedVoiceLabel}
          compact
        />
      )}

      <TTSModelMenuDialog
        allowedProviders={allowedProviders}
        open={!!anchorEl}
        anchorEl={anchorEl}
        onClose={handleClose}
        onModelChange={handleDialogModelSelect}
        recommendedModels={recommendedModels}
        modelPacks={modelPacks}
      />
    </div>
  );
};

export default memo(TTSModelSelect, isEqual);
