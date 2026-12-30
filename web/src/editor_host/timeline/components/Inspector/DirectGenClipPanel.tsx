/** @jsxImportSource @emotion/react */
/**
 * DirectGenClipPanel
 *
 * AI panel content for a direct-generation clip (text-to-image /
 * image-to-image / text-to-video / image-to-video / text-to-audio). Mirrors the sketch
 * editor's `DirectGenLayerPanel`: prompt + model + (optional) source-clip
 * picker, with Generate/Cancel driven by the same `useGenerateClip` API
 * used elsewhere in the timeline.
 *
 * Workflow-bound clips render `GeneratedClipPanel` instead — dispatch
 * happens in `TimelineAiPanel`.
 */

import React, { memo, useCallback, useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";
import { useShallow } from "zustand/react/shallow";
import { css } from "@emotion/react";
import { useTheme } from "@mui/material/styles";
import type { Theme } from "@mui/material/styles";

import { useTimelineStore } from "../../TimelineStore";
import { findClipById } from "@nodetool-ai/timeline-editor/stores/clipLookup";
import { useTimelineHistoryBatch } from "@nodetool-ai/timeline-editor/stores/useTimelineHistoryBatch";
import { useNotificationStore } from "../../../../stores/NotificationStore";
import { useGenerateClip } from "../../useGenerateClip";
import { useClipCostEstimate } from "../../hooks/useClipCostEstimate";
import CostEstimateLine from "../../../../components/costs/CostEstimateLine";
import { generationCostLine } from "../../../../components/costs/costLine";
import ImageModelSelect from "../../../../components/properties/ImageModelSelect";
import VideoModelSelect from "../../../../components/properties/VideoModelSelect";
import MusicModelSelect from "../../../../components/properties/MusicModelSelect";
import TTSModelSelect from "../../../../components/properties/TTSModelSelect";
import type {
  ImageModelValue,
  TTSModelValue,
  MusicModelValue
} from "../../../../stores/ApiTypes";
import AutoAwesomeOutlinedIcon from "@mui/icons-material/AutoAwesomeOutlined";
import StopRoundedIcon from "@mui/icons-material/StopRounded";
import TvIcon from "@mui/icons-material/Tv";
import AccessTimeIcon from "@mui/icons-material/AccessTime";
import TuneIcon from "@mui/icons-material/Tune";
import LayersIcon from "@mui/icons-material/Layers";

import {
  MediaAspectChip,
  MediaOptionChip
} from "../../../../components/chat/composer/MediaSettingChips";
import {
  buildImageEditOptions,
  buildImageModelOptions
} from "../../../../components/chat/composer/imageModelOptions";
import { buildVideoModelOptions } from "../../../../components/chat/composer/videoModelOptions";
import {
  deriveImageSizePreset,
  resolveImageSize,
  type ImageResolution,
  type VideoModelSelection,
  type VideoResolution
} from "../../../../stores/MediaGenerationStore";
import { useMediaOptions } from "../../../../hooks/useModelsByProvider";

import ErrorBanner from "../../../../components/support/ErrorBanner";
import EntityMentionTextArea from "../../../../components/entities/EntityMentionTextArea";
import {
  SPACING,
  CollapsibleSection,
  EditorButton,
  EmptyState,
  FlexColumn,
  FlexRow,
  Panel,
  SelectField,
  TextArea,
  ToggleGroup,
  ToggleOption
} from "../../../../components/ui_primitives";
import { GeneratedClipTopBar } from "./GeneratedClipTopBar";
import { InspectorSectionTitle } from "@nodetool-ai/timeline-editor/inspector";
import { usePersistedFold } from "@nodetool-ai/timeline-editor/components/Inspector/usePersistedFold";

interface VideoModelChange {
  type: "video_model";
  id: string;
  provider: string;
  name: string;
}

interface DirectGenClipPanelProps {
  clipId: string;
  additionalSections?: React.ReactNode;
}

const sectionStyles = (theme: Theme) =>
  css({
    padding: theme.spacing(SPACING.sm)
  });

const panelSx = {
  width: "100%",
  height: "100%",
  maxHeight: "100%",
  minHeight: 0,
  overflow: "auto"
};

// Source-clip dropdown is only rendered in image-to-image and image-to-video
// mode. Sharing one
// empty array (rather than `[]` inline in the selector) keeps the selector's
// result referentially stable outside that mode, so `useShallow` bails out
// without a re-render.
const EMPTY_SOURCE_ENTRIES: readonly string[] = [];
// Encodes id + SEP + label as one primitive per eligible clip so the array
// compares element-wise under useShallow (an array of fresh {value, label}
// objects would never compare equal across renders). Clip ids never contain
// this separator, so splitting on its first occurrence is unambiguous.
const SOURCE_ENTRY_SEP = "\u0000";

// Defaults for the setting chips when the clip has no explicit value yet —
// same as the media chat composer's per-mode defaults.
const DEFAULT_STRENGTH = 0.65;
const DEFAULT_STEPS = 30;
const DEFAULT_VIDEO_RESOLUTION: VideoResolution = "720p";
const DEFAULT_VIDEO_ASPECT = "16:9";

const DirectGenClipPanelInner: React.FC<DirectGenClipPanelProps> = ({
  clipId,
  additionalSections
}) => {
  const { t } = useTranslation();
  const theme = useTheme();
  const [promptOpen, setPromptOpen] = usePersistedFold("direct-gen-prompt", true);

  const clip = useTimelineStore((s) => findClipById(s.clips, clipId));
  const setClipPrompt = useTimelineStore((s) => s.setClipPrompt);
  const setClipDirectGenModel = useTimelineStore(
    (s) => s.setClipDirectGenModel
  );
  const patchClipBinding = useTimelineStore((s) => s.patchClipBinding);
  const trimClipEnd = useTimelineStore((s) => s.trimClipEnd);
  const trackLocked = useTimelineStore(
    (s) => s.tracks.find((track) => track.id === clip?.trackId)?.locked ?? false
  );
  const timingLocked = !!clip?.locked || trackLocked;
  const addNotification = useNotificationStore((s) => s.addNotification);

  const {
    generateClip,
    cancelClipGeneration,
    isActive,
    isFailed,
    canGenerate
  } = useGenerateClip(clipId);

  const kind: "image" | "video" | "audio" | "music" =
    clip?.bindingKind === "text-to-video" ||
    clip?.bindingKind === "image-to-video"
      ? "video"
      : clip?.bindingKind === "text-to-music"
        ? "music"
        : clip?.bindingKind === "text-to-audio"
          ? "audio"
          : "image";
  // `@` picks an entity in an image or video prompt. Sound prompts have no
  // use for one.
  const PromptField =
    kind === "audio" || kind === "music" ? TextArea : EntityMentionTextArea;
  const isImageToImage = clip?.bindingKind === "image-to-image";
  const isImageToVideo = clip?.bindingKind === "image-to-video";
  const hasSourceClip = isImageToImage || isImageToVideo;

  // What pressing Generate spends, at the model and settings picked above.
  const costEstimate = useClipCostEstimate(clip);

  // Per-model option constraints from the provider manifest — the same source
  // the media chat composer uses, so both surfaces offer identical choices.
  // Audio clips have no size/duration options, so their query stays disabled.
  const mediaOptions = useMediaOptions({
    provider: clip?.provider,
    model: kind === "audio" || kind === "music" ? null : clip?.model,
    task: kind === "video" ? "video" : "image"
  });

  const { aspectOptions: imageAspectOptions, resolutionOptions } = useMemo(
    () =>
      buildImageModelOptions({
        aspectRatios: mediaOptions.data?.aspectRatios,
        resolutions: mediaOptions.data?.resolutions
      }),
    [mediaOptions.data]
  );
  const { strengthOptions, stepsOptions } = useMemo(buildImageEditOptions, []);
  const videoSelection = useMemo<VideoModelSelection | null>(
    () =>
      kind === "video" && clip?.model
        ? {
            type: "video_model",
            id: clip.model,
            provider: clip.provider ?? "",
            name: clip.model,
            durations: mediaOptions.data?.durations ?? undefined,
            resolutions: mediaOptions.data?.resolutions ?? undefined,
            aspectRatios: mediaOptions.data?.aspectRatios ?? undefined
          }
        : null,
    [kind, clip?.model, clip?.provider, mediaOptions.data]
  );
  const {
    durationOptions,
    resolutionOptions: videoResolutionOptions,
    aspectOptions: videoAspectOptions
  } = useMemo(() => buildVideoModelOptions(videoSelection), [videoSelection]);

  // Image size chips: derive the nearest preset from width/height for clips
  // created before aspect/resolution were stored on the binding.
  const imageSizeSeed = useMemo(
    () => deriveImageSizePreset(clip?.width ?? 1024, clip?.height ?? 1024),
    [clip?.width, clip?.height]
  );
  const imageResolution =
    (clip?.resolution as ImageResolution | undefined) ??
    imageSizeSeed.resolution;
  const imageAspect = clip?.aspectRatio ?? imageSizeSeed.aspectRatio;

  const applyImageSize = useCallback(
    (nextResolution: ImageResolution, nextAspect: string) => {
      const { width, height } = resolveImageSize(nextResolution, nextAspect);
      patchClipBinding(clipId, {
        resolution: nextResolution,
        aspectRatio: nextAspect,
        width,
        height
      });
    },
    [clipId, patchClipBinding]
  );

  // The direct-gen job derives the requested video duration from the clip's
  // timeline length, so the duration chip resizes the clip itself.
  const videoDuration = Math.max(
    1,
    Math.round((clip?.durationMs ?? 4000) / 1000)
  );
  const currentDurationMs = clip?.durationMs;
  const handleDurationChange = useCallback(
    (seconds: number) => {
      if (timingLocked || currentDurationMs === undefined) return;
      trimClipEnd(clipId, seconds * 1000 - currentDurationMs);
    },
    [clipId, currentDurationMs, timingLocked, trimClipEnd]
  );

  // Eligible source clips: any other image/overlay clip with a rendered
  // asset in the sequence. Gated on `hasSourceClip` so clips in
  // every other mode never subscribe to the full `clips` array; the selector
  // returns primitive strings (not fresh {value, label} objects) so
  // `useShallow` can actually bail out the re-render when nothing eligible
  // changed.
  const sourceEntries = useTimelineStore(
    useShallow((s) =>
      hasSourceClip
        ? s.clips
            .filter(
              (c) =>
                c.id !== clipId &&
                (c.mediaType === "image" || c.mediaType === "overlay") &&
                !!c.currentAssetId
            )
            .map(
              (c) => `${c.id}${SOURCE_ENTRY_SEP}${c.name || c.id.slice(0, 8)}`
            )
        : EMPTY_SOURCE_ENTRIES
    )
  );

  const sourceOptions = useMemo(
    () =>
      sourceEntries.map((entry) => {
        const sepIndex = entry.indexOf(SOURCE_ENTRY_SEP);
        return { value: entry.slice(0, sepIndex), label: entry.slice(sepIndex + 1) };
      }),
    [sourceEntries]
  );

  const handleModelChange = useCallback(
    (v: ImageModelValue) => {
      setClipDirectGenModel(clipId, v.provider, v.id);
    },
    [clipId, setClipDirectGenModel]
  );

  const handleVideoModelChange = useCallback(
    (v: VideoModelChange) => {
      setClipDirectGenModel(clipId, v.provider, v.id);
    },
    [clipId, setClipDirectGenModel]
  );

  const handleMusicModelChange = useCallback(
    (v: MusicModelValue) => {
      setClipDirectGenModel(clipId, v.provider, v.id);
    },
    [clipId, setClipDirectGenModel]
  );

  const handleTTSModelChange = useCallback(
    (v: TTSModelValue) => {
      const nextVoice =
        v.selected_voice || (v.voices && v.voices[0]) || undefined;
      patchClipBinding(clipId, {
        provider: v.provider,
        model: v.id,
        voice: nextVoice
      });
    },
    [clipId, patchClipBinding]
  );

  // Typing in the prompt field would otherwise push one undo entry per
  // keystroke. Batch the whole focused-editing session into a single entry:
  // begin on focus, mark per keystroke, end on blur (a stray unmount mid-edit
  // is covered by useTimelineHistoryBatch's own unmount safety net).
  const promptHistory = useTimelineHistoryBatch();
  const promptGestureActiveRef = useRef(false);

  const handlePromptFocus = useCallback(() => {
    promptGestureActiveRef.current = true;
    promptHistory.begin();
  }, [promptHistory]);

  const handlePromptBlur = useCallback(() => {
    if (promptGestureActiveRef.current) {
      promptGestureActiveRef.current = false;
      promptHistory.end();
    }
  }, [promptHistory]);

  const handlePromptChange = useCallback(
    (value: string) => {
      setClipPrompt(clipId, value);
      promptHistory.mark();
    },
    [clipId, setClipPrompt, promptHistory]
  );

  const handleSourceChange = useCallback(
    (value: string) => {
      patchClipBinding(clipId, { sourceClipId: value || null });
    },
    [clipId, patchClipBinding]
  );

  // Exclusive toggle group deselects to null when the active option is
  // clicked again — ignore it so the clip always keeps a binding kind.
  const handleKindToggle = useCallback(
    (target: "text-to-image" | "image-to-image" | null) => {
      if (!clip || !target || clip.bindingKind === target) return;
      patchClipBinding(clipId, { bindingKind: target });
    },
    [clip, clipId, patchClipBinding]
  );

  const handleGenerateClick = useCallback(() => {
    const action = isActive ? cancelClipGeneration() : generateClip();
    action.catch((err: unknown) => {
      addNotification({
        content: t("pass3_27.directGenClip.generationFailedWithReason", {
          error: err instanceof Error ? err.message : String(err)
        }),
        type: "error",
        alert: true,
        dedupeKey: "timeline-clip-generate-failed",
        replaceExisting: true
      });
    });
  }, [isActive, cancelClipGeneration, generateClip, addNotification, t]);

  if (!clip) {
    return null;
  }

  const promptPlaceholder =
    kind === "video"
      ? t("pass3_27.directGenClip.prompt.video")
      : kind === "music"
        ? t("pass3_27.directGenClip.prompt.music")
        : kind === "audio"
          ? t("pass3_27.directGenClip.prompt.audio")
          : t("pass3_27.directGenClip.prompt.image");

  const generateLabel = clip.currentAssetId ? t("pass3_27.directGenClip.regenerate") : t("pass3_27.directGenClip.generate");

  return (
    <Panel background="default" bordered={false} sx={panelSx}>
      <FlexColumn gap={0}>
        <GeneratedClipTopBar clip={clip} />

        <CollapsibleSection
          title={
            <InspectorSectionTitle
              title={t("pass3_27.directGenClip.prompt.title")}
              icon={<AutoAwesomeOutlinedIcon />}
            />
          }
          open={promptOpen}
          onToggle={setPromptOpen}
        >
          <FlexColumn gap={SPACING.sm} css={sectionStyles(theme)}>
            {kind === "image" && (
              <ToggleGroup
                exclusive
                size="small"
                value={clip.bindingKind ?? null}
                onChange={(_, v) =>
                  handleKindToggle(
                    v as "text-to-image" | "image-to-image" | null
                  )
                }
              >
                <ToggleOption
                  value="text-to-image"
                  data-testid="direct-gen-mode-t2i"
                >
                  {t("pass3_27.directGenClip.mode.textToImage")}
                </ToggleOption>
                <ToggleOption
                  value="image-to-image"
                  data-testid="direct-gen-mode-i2i"
                >
                  {t("pass3_27.directGenClip.mode.imageToImage")}
                </ToggleOption>
              </ToggleGroup>
            )}

            {kind === "video" ? (
              <VideoModelSelect
                value={clip.model ?? ""}
                provider={clip.provider}
                task={isImageToVideo ? "image_to_video" : "text_to_video"}
                onChange={handleVideoModelChange}
              />
            ) : kind === "music" ? (
              <MusicModelSelect
                value={
                  clip.model
                    ? {
                        type: "music_model",
                        id: clip.model,
                        name: clip.model,
                        provider: clip.provider ?? ""
                      }
                    : ""
                }
                onChange={handleMusicModelChange}
              />
            ) : kind === "audio" ? (
              <TTSModelSelect
                value={
                  clip.model
                    ? {
                        type: "tts_model",
                        id: clip.model,
                        provider: clip.provider ?? "",
                        name: clip.model,
                        voices: clip.voice ? [clip.voice] : [],
                        selected_voice: clip.voice ?? ""
                      }
                    : ""
                }
                onChange={handleTTSModelChange}
              />
            ) : (
              <ImageModelSelect
                value={clip.model ?? ""}
                provider={clip.provider}
                task={isImageToImage ? "image_to_image" : "text_to_image"}
                onChange={handleModelChange}
              />
            )}

            <PromptField
              value={clip.prompt ?? ""}
              onChange={handlePromptChange}
              onFocus={handlePromptFocus}
              onBlur={handlePromptBlur}
              placeholder={promptPlaceholder}
              minRows={2}
              maxRows={10}
              compact
              fullWidth
              inputProps={{
                "aria-label": t("pass3_27.directGenClip.prompt.title"),
                "data-testid": "direct-gen-prompt"
              }}
            />

            {hasSourceClip && (
              sourceOptions.length === 0 ? (
                <EmptyState
                  variant="empty"
                  size="small"
                  description={t("pass3_27.directGenClip.noSourceClips")}
                />
              ) : (
                <SelectField
                  label={isImageToVideo ? t("pass3_27.directGenClip.sourceImage") : t("pass3_27.directGenClip.sourceClip")}
                  value={clip.sourceClipId ?? ""}
                  onChange={handleSourceChange}
                  options={sourceOptions}
                  size="small"
                />
              )
            )}

            {/* Output settings — the same fields as the header generation
                panel (media chat composer) for the matching mode. */}
            {kind === "image" && (
              <FlexRow gap={0.5} align="center" sx={{ flexWrap: "wrap" }}>
                <MediaOptionChip
                  icon={<TvIcon fontSize="small" />}
                  header={t("pass3_27.directGenClip.resolution")}
                  value={imageResolution}
                  options={resolutionOptions}
                  onChange={(r) => applyImageSize(r, imageAspect)}
                />
                <MediaAspectChip
                  value={imageAspect}
                  options={imageAspectOptions}
                  onChange={(a) => applyImageSize(imageResolution, a)}
                />
                {isImageToImage && (
                  <>
                    <MediaOptionChip
                      icon={<TuneIcon fontSize="small" />}
                      label={t("pass3_27.directGenClip.strengthValue", { value: (clip.strength ?? DEFAULT_STRENGTH).toFixed(2) })}
                      header={t("pass3_27.directGenClip.editStrength")}
                      value={clip.strength ?? DEFAULT_STRENGTH}
                      options={strengthOptions}
                      onChange={(s) =>
                        patchClipBinding(clipId, { strength: s })
                      }
                    />
                    <MediaOptionChip
                      icon={<LayersIcon fontSize="small" />}
                      label={t("pass3_27.directGenClip.stepsValue", { count: clip.numInferenceSteps ?? DEFAULT_STEPS })}
                      header={t("pass3_27.directGenClip.inferenceSteps")}
                      value={clip.numInferenceSteps ?? DEFAULT_STEPS}
                      options={stepsOptions}
                      onChange={(n) =>
                        patchClipBinding(clipId, { numInferenceSteps: n })
                      }
                    />
                  </>
                )}
              </FlexRow>
            )}
            {kind === "video" && (
              <FlexRow gap={0.5} align="center" sx={{ flexWrap: "wrap" }}>
                <MediaOptionChip
                  icon={<AccessTimeIcon fontSize="small" />}
                  label={t("pass3_27.directGenClip.durationValue", { count: videoDuration })}
                  header={t("pass3_27.directGenClip.duration")}
                  value={videoDuration}
                  options={durationOptions}
                  onChange={handleDurationChange}
                  disabled={timingLocked}
                />
                <MediaOptionChip
                  icon={<TvIcon fontSize="small" />}
                  header={t("pass3_27.directGenClip.videoResolution")}
                  value={
                    (clip.resolution as VideoResolution | undefined) ??
                    DEFAULT_VIDEO_RESOLUTION
                  }
                  options={videoResolutionOptions}
                  onChange={(r) =>
                    patchClipBinding(clipId, { resolution: r })
                  }
                />
                <MediaAspectChip
                  value={clip.aspectRatio ?? DEFAULT_VIDEO_ASPECT}
                  options={videoAspectOptions}
                  onChange={(a) =>
                    patchClipBinding(clipId, { aspectRatio: a })
                  }
                />
              </FlexRow>
            )}

            <FlexRow justify="flex-end" fullWidth>
              <CostEstimateLine
                estimate={generationCostLine(costEstimate)}
                title={t("pass3_27.directGenClip.estimatedCost")}
              />
            </FlexRow>

            <EditorButton
              fullWidth
              variant={isActive ? "outlined" : "contained"}
              color={isActive ? "warning" : "primary"}
              startIcon={
                isActive ? <StopRoundedIcon /> : <AutoAwesomeOutlinedIcon />
              }
              disabled={!isActive && !canGenerate}
              onClick={handleGenerateClick}
              data-testid="direct-gen-generate"
            >
              {isActive ? t("pass3_27.directGenClip.cancel") : generateLabel}
            </EditorButton>
            {isFailed && (
              <ErrorBanner
                report={{
                  source: "job-failure",
                  summary: t("pass3_27.directGenClip.generationFailed")
                }}
              >
                {t("pass3_27.directGenClip.generationFailed")}
              </ErrorBanner>
            )}
          </FlexColumn>
        </CollapsibleSection>

        {additionalSections}
      </FlexColumn>
    </Panel>
  );
};

export const DirectGenClipPanel = memo(DirectGenClipPanelInner);
DirectGenClipPanel.displayName = "DirectGenClipPanel";
