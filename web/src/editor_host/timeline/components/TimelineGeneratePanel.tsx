/**
 * The timeline's generation form: a video, speech or music clip at the
 * playhead. The Generate dialog shows it.
 */

import React, {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState
} from "react";
import { useTranslation } from "react-i18next";
import type { Entity } from "@nodetool-ai/protocol";
import { AutoAwesomeIcon, AudiotrackIcon, GraphicEqIcon, MovieIcon, AccessTimeIcon, CropOriginalIcon as AspectRatioIcon, TvIcon } from "@nodetool-ai/ui/icons";
import ModelChip from "../../../components/chat/composer/ModelChip";
import { MUSIC_DURATIONS } from "../../../stores/MediaGenerationStore";

import {
  useTimelineStore,
  useTimelineStoreApi
} from "../TimelineStore";
import { useTimelineUIStore } from "../TimelineUIStore";
import { useTimelinePlaybackStoreApi } from "../TimelineInstance";
import { useTimelineDirectGenJob } from "../useTimelineDirectGenJob";
import { useLastDirectGenModel } from "../hooks/useLastDirectGenModel";
import { useClipCostEstimate } from "../hooks/useClipCostEstimate";
import { useAccountSpendNotice } from "../../../hooks/useAccountSpendNotice";
import CostEstimateLine from "../../../components/costs/CostEstimateLine";
import { generationCostLine } from "../../../components/costs/costLine";
import {
  EditorButton,
  FlexColumn,
  FlexRow,
  TextArea,
  SPACING
} from "../../../components/ui_primitives";
import ModeSelectChip from "../../../components/chat/composer/ModeSelectChip";
import OptionChip from "../../../components/chat/composer/OptionChip";
import VoiceChip from "../../../components/chat/composer/VoiceChip";
import { audioModelPatch } from "../../../components/chat/composer/modelSelection";
import TTSModelMenuDialog from "../../../components/model_menu/TTSModelMenuDialog";
import MediaControlChip from "../../../components/chat/composer/MediaControlChip";
import MediaOptionMenu from "../../../components/chat/composer/MediaOptionMenu";
import MediaAspectRatioMenu from "../../../components/chat/composer/MediaAspectRatioMenu";
import VideoModelMenuDialog from "../../../components/model_menu/VideoModelMenuDialog";
import EntityMentionTextArea from "../../../components/entities/EntityMentionTextArea";
import TimelineReferencesField, {
  EMPTY_TIMELINE_REFERENCES,
  type TimelineReferences
} from "./TimelineReferencesField";
import {
  buildVideoModelOptions,
  clampToAllowed,
  normalizeVideoModel
} from "../../../components/chat/composer/videoModelOptions";
import type {
  VideoModelSelection,
  VideoResolution
} from "../../../stores/MediaGenerationStore";
import type { MusicModel, TTSModel, VideoModel } from "../../../stores/ApiTypes";
import { useInStudio } from "../../../studio/StudioContext";
import { useCatalogVideoModel } from "../../../hooks/useMediaModelConstraints";
import {
  forTasks,
  STUDIO_CLIP_MODELS,
  STUDIO_VOICES,
  STUDIO_VOICE
} from "../../../studio/curatedModels";
import { useAlertNotifier } from "../../../hooks/useAlertNotifier";
import "./TimelineGeneratePanel.css";

const GENERATION_MODES = ["video", "audio", "music"] as const;
type GenerationMode = (typeof GENERATION_MODES)[number];

interface AudioSelection {
  model: { id: string; provider: string; name: string; voices: string[] };
  voice: string;
}

interface TimelineGeneratePanelProps {
  /** Called once a generation starts, so the dialog can close. */
  onGenerated?: () => void;
}

export const TimelineGeneratePanel: React.FC<TimelineGeneratePanelProps> = memo(({ onGenerated }) => {
  const { t } = useTranslation();
  const inStudio = useInStudio();
  const timeline = useTimelineStoreApi();
  const playback = useTimelinePlaybackStoreApi();
  const [mode, setMode] = useState<GenerationMode>("video");
  const [audioSelection, setAudioSelection] = useState<AudioSelection>();
  const [musicSelection, setMusicSelection] = useState<MusicModel>();
  const [musicDuration, setMusicDuration] = useState(30);
  const lastMusicModel = useLastDirectGenModel("music");
  const musicModel =
    musicSelection ??
    (lastMusicModel.model && lastMusicModel.provider
      ? {
          id: lastMusicModel.model,
          name: lastMusicModel.model,
          provider: lastMusicModel.provider
        }
      : undefined);
  const lastAudioModel = useLastDirectGenModel("audio");
  const studioVoice =
    STUDIO_VOICES.find(
      (option) =>
        option.modelId === lastAudioModel.model &&
        option.id === lastAudioModel.voice
    )?.value ?? STUDIO_VOICE;
  const audio =
    audioSelection ??
    (inStudio
      ? studioVoice
        ? { model: studioVoice, voice: studioVoice.selected_voice }
        : undefined
      : lastAudioModel.model && lastAudioModel.provider
        ? {
            model: {
              id: lastAudioModel.model,
              provider: lastAudioModel.provider,
              name: lastAudioModel.model,
              // Remembered bindings have no catalog. Offer only their known voice.
              voices: lastAudioModel.voice ? [lastAudioModel.voice] : []
            },
            voice: lastAudioModel.voice ?? ""
          }
        : undefined);
  const audioModelAnchorRef = useRef<HTMLButtonElement>(null);
  const [audioModelOpen, setAudioModelOpen] = useState(false);
  const [prompt, setPrompt] = useState("");
  const reportError = useAlertNotifier("error");
  const [busy, setBusy] = useState(false);
  // User-picked model wins over the auto-derived default. We track whether the
  // user has explicitly chosen something so the picker stops following the
  // "last used" default once they engage with it.
  const [userPicked, setUserPicked] = useState(false);
  const [selectedModel, setSelectedModel] = useState<
    VideoModelSelection | undefined
  >(undefined);
  const [aspect, setAspect] = useState("16:9");
  const [resolution, setResolution] = useState<VideoResolution>("720p");
  const [duration, setDuration] = useState(4);
  const [references, setReferences] = useState<TimelineReferences>(
    EMPTY_TIMELINE_REFERENCES
  );
  const lastModel = useLastDirectGenModel("video");

  // Chip popover anchors.
  const videoModelAnchorRef = useRef<HTMLButtonElement>(null);
  const [videoModelOpen, setVideoModelOpen] = useState(false);
  const [durationAnchor, setDurationAnchor] = useState<HTMLElement | null>(
    null
  );
  const [resolutionAnchor, setResolutionAnchor] =
    useState<HTMLElement | null>(null);
  const [aspectAnchor, setAspectAnchor] = useState<HTMLElement | null>(null);

  const { durationOptions, resolutionOptions, aspectOptions } = useMemo(
    () => buildVideoModelOptions(selectedModel),
    [selectedModel]
  );

  // The remembered model is only a provider and an id. Its catalog entry
  // carries the durations, resolutions and aspect ratios it accepts.
  const rememberedModel = useCatalogVideoModel(
    lastModel.provider ?? undefined,
    lastModel.model ?? undefined
  );

  // Sync the model from the most recent direct-gen clip until the user picks
  // one themselves, so "type → generate" stays fluid across sequence loads.
  // Until its catalog entry loads, the full option sets show.
  useEffect(() => {
    if (userPicked) return;
    if (rememberedModel) {
      setSelectedModel(normalizeVideoModel(rememberedModel));
    } else if (lastModel.provider && lastModel.model) {
      setSelectedModel({
        type: "video_model",
        id: lastModel.model,
        provider: lastModel.provider,
        name: lastModel.model
      });
    } else {
      setSelectedModel(undefined);
    }
  }, [lastModel.provider, lastModel.model, rememberedModel, userPicked]);

  // Snap each setting to what the model accepts, whenever the model or its
  // constraints change.
  useEffect(() => {
    if (!selectedModel) return;
    setAspect((a) => clampToAllowed(a, selectedModel.aspectRatios));
    setResolution((r) => clampToAllowed(r, selectedModel.resolutions));
    setDuration((d) => clampToAllowed(d, selectedModel.durations));
  }, [selectedModel]);

  const addDirectGenClip = useTimelineStore((s) => s.addDirectGenClip);
  const selectClip = useTimelineUIStore((s) => s.selectClip);
  const directGen = useTimelineDirectGenJob();

  const model =
    mode === "music"
      ? musicModel
      : mode === "audio"
        ? audio?.model
        : selectedModel;
  const mediaType = mode === "video" ? "video" : "audio";
  const generationDuration = mode === "music" ? musicDuration : duration;
  const bindingKind =
    mode === "music"
      ? "text-to-music"
      : mode === "audio"
        ? "text-to-audio"
        : "text-to-video";
  const canSubmit = prompt.trim().length > 0 && !!model?.id && !busy;

  const handleSubmit = useCallback(async () => {
    if (!canSubmit || !model) return;
    const tracks = timeline
      .getState()
      .tracks.filter((track) => track.type === mediaType);
    if (tracks.length === 0) {
      timeline
        .getState()
        .addTrack(mediaType, mediaType === "audio" ? t("timeline.generate.audio") : t("timeline.generate.video"));
    }
    const trackId = timeline
      .getState()
      .tracks.find((track) => track.type === mediaType && !track.locked)?.id;
    if (!trackId) {
      reportError(
        t("timeline.generate.unlockTrack", { mediaType: mediaType === "audio" ? t("timeline.generate.audio") : t("timeline.generate.video") })
      );
      return;
    }
    const startMs = playback.getState().getTimeMs();
    setBusy(true);
    try {
      const clipOptions: Parameters<typeof addDirectGenClip>[0] = {
        trackId,
        startMs,
        durationMs: generationDuration * 1000,
        mediaType,
        bindingKind,
        prompt: prompt.trim(),
        provider: model.provider,
        model: model.id
      };
      if (mode === "video") {
        clipOptions.aspectRatio = aspect;
        clipOptions.resolution = resolution;
        clipOptions.referenceImageIds = references.imageIds;
        clipOptions.referenceEntityIds = references.entities.map(
          (entity) => entity.id
        );
      } else if (mode === "audio" && audio?.voice) {
        clipOptions.voice = audio.voice;
      }
      const clipId = addDirectGenClip(clipOptions);
      selectClip(clipId);
      await directGen.start(clipId);
      setPrompt("");
      onGenerated?.();
    } catch (err) {
      reportError(err instanceof Error ? err.message : t("timeline.generate.failed"));
    } finally {
      setBusy(false);
    }
  }, [
    canSubmit,
    addDirectGenClip,
    prompt,
    model,
    mode,
    mediaType,
    bindingKind,
    audio?.voice,
    timeline,
    playback,
    aspect,
    resolution,
    references,
    generationDuration,
    selectClip,
    directGen,
    onGenerated,
    reportError,
    t
  ]);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (
        e.key === "Enter" &&
        !e.shiftKey &&
        !e.nativeEvent.isComposing &&
        e.nativeEvent.keyCode !== 229
      ) {
        e.preventDefault();
        void handleSubmit();
      }
    },
    [handleSubmit]
  );

  // Inside the Studio shell the chip opens the curated list instead of the
  // provider browser — same chip, three options, no API keys.
  const curatedClipOptions = useMemo(
    () =>
      forTasks(STUDIO_CLIP_MODELS, "text_to_video").map((option) => ({
        id: option.id,
        label: option.label,
        description: option.blurb
      })),
    []
  );

  const handlePickVideoModel = useCallback((model: VideoModel) => {
    const normalized = normalizeVideoModel(model);
    setUserPicked(true);
    setSelectedModel(normalized);
    setVideoModelOpen(false);
  }, []);

  // An entity picked with `@` joins the clip's references, where the field
  // below the prompt lists it. Only a video clip has references to carry it.
  const addReferenceEntity = useCallback((entity: Entity) => {
    setReferences((current) =>
      current.entities.some((item) => item.id === entity.id)
        ? current
        : { ...current, entities: [...current.entities, entity] }
    );
  }, []);

  const promptFieldProps = {
    value: prompt,
    onChange: setPrompt,
    onKeyDown: handleKeyDown,
    placeholder:
      mode === "music"
        ? t("timeline.generate.musicPlaceholder")
        : mode === "audio"
          ? t("timeline.generate.audioPlaceholder")
          : t("timeline.generate.videoPlaceholder"),
    minRows: 4,
    maxRows: 12,
    fullWidth: true,
    autoFocus: true,
    disabled: busy,
    inputAriaLabel: t("timeline.generate.promptAria", { kind: bindingKind }),
    inputDataAttributes: {
      "data-testid": "topbar-prompt-input"
    }
  };
  const promptField =
    mode === "video" ? (
      <EntityMentionTextArea
        {...promptFieldProps}
        onMentionEntity={addReferenceEntity}
      />
    ) : (
      <TextArea {...promptFieldProps} />
    );

  // Price the same binding that Generate will create.
  const costEstimate = useClipCostEstimate({
    bindingKind,
    provider: model?.provider,
    model: model?.id,
    resolution,
    aspectRatio: aspect,
    durationMs: generationDuration * 1000
  });
  const accountSpendNotice = useAccountSpendNotice(model?.provider);

  const costLine = (
    <CostEstimateLine
      estimate={generationCostLine(costEstimate)}
      accountSpendNotice={accountSpendNotice}
      title={t("timeline.generate.estimatedCost")}
    />
  );

  const generateButton = (
    <EditorButton
      variant="contained"
      disabled={!canSubmit}
      loading={busy}
      onClick={() => void handleSubmit()}
      startIcon={<AutoAwesomeIcon />}
      data-testid="topbar-generate"
      aria-label={t("timeline.generate.generateMode", { mode: t(`timeline.generate.mode.${mode}`) })}
      // Native tooltip still fires on a disabled button: say why it is off.
      tooltip={
        canSubmit || busy ? undefined : t("timeline.generate.disabledTooltip")
      }
      className="nt-web-timeline-generate-panel-443223-sx-1"
    >
      {t("timeline.generate.generate")}
    </EditorButton>
  );

  const videoSettingChips = (
    <>
      <MediaControlChip
        ref={videoModelAnchorRef}
        icon={<MovieIcon fontSize="small" />}
        label={selectedModel?.name || t("timeline.generate.selectModel")}
        active={videoModelOpen}
        onClick={() => setVideoModelOpen(true)}
        truncate
        showChevron={false}
      />
      {videoModelOpen &&
        (inStudio ? (
          <MediaOptionMenu
            anchorEl={videoModelAnchorRef.current}
            open
            onClose={() => setVideoModelOpen(false)}
            header={t("timeline.generate.videoModel")}
            value={selectedModel?.id ?? ""}
            options={curatedClipOptions}
            onChange={(id) => {
              const picked = STUDIO_CLIP_MODELS.find((o) => o.id === id);
              if (picked) handlePickVideoModel(picked.value);
              setVideoModelOpen(false);
            }}
          />
        ) : (
          <VideoModelMenuDialog
            open
            anchorEl={videoModelAnchorRef.current}
            onClose={() => setVideoModelOpen(false)}
            onModelChange={handlePickVideoModel}
            task="text_to_video"
          />
        ))}

      <MediaControlChip
        icon={<AccessTimeIcon fontSize="small" />}
        label={t("timeline.generate.seconds", { count: duration })}
        active={!!durationAnchor}
        onClick={(e) => setDurationAnchor(e.currentTarget)}
        showChevron={false}
      />
      <MediaOptionMenu
        anchorEl={durationAnchor}
        open={!!durationAnchor}
        onClose={() => setDurationAnchor(null)}
        header={t("timeline.generate.duration")}
        value={duration}
        options={durationOptions.map((option) => ({
          ...option,
          label: t("timeline.generate.seconds", { count: option.id })
        }))}
        onChange={(d) => setDuration(d)}
      />

      <MediaControlChip
        icon={<TvIcon fontSize="small" />}
        label={resolution}
        active={!!resolutionAnchor}
        onClick={(e) => setResolutionAnchor(e.currentTarget)}
        showChevron={false}
      />
      <MediaOptionMenu
        anchorEl={resolutionAnchor}
        open={!!resolutionAnchor}
        onClose={() => setResolutionAnchor(null)}
        header={t("timeline.generate.videoResolution")}
        value={resolution}
        options={resolutionOptions}
        onChange={(r) => setResolution(r)}
      />

      <MediaControlChip
        icon={<AspectRatioIcon fontSize="small" />}
        label={aspect}
        active={!!aspectAnchor}
        onClick={(e) => setAspectAnchor(e.currentTarget)}
        showChevron={false}
      />
      <MediaAspectRatioMenu
        anchorEl={aspectAnchor}
        open={!!aspectAnchor}
        onClose={() => setAspectAnchor(null)}
        value={aspect}
        options={aspectOptions}
        onChange={(v) => setAspect(v)}
      />
    </>
  );

  const handlePickAudioModel = useCallback((picked: TTSModel) => {
    // A typed voice id carries over to the picked model.
    setAudioSelection(
      audioModelPatch(picked, audio?.voice ?? "", audio?.model.voices ?? [])
    );
    setAudioModelOpen(false);
  }, [audio?.voice, audio?.model.voices]);
  const openAudioModel = useCallback(() => setAudioModelOpen(true), []);
  const closeAudioModel = useCallback(() => setAudioModelOpen(false), []);

  const audioSettingChips = (
    <>
      <MediaControlChip
        ref={audioModelAnchorRef}
        icon={<GraphicEqIcon fontSize="small" />}
        label={
          inStudio
            ? (STUDIO_VOICES.find((option) => option.id === audio?.voice)
                ?.label ?? t("timeline.generate.voice"))
            : audio?.model.name || t("timeline.generate.selectTtsModel")
        }
        active={audioModelOpen}
        onClick={openAudioModel}
        truncate
      />
      {audioModelOpen &&
        (inStudio ? (
          <MediaOptionMenu
            anchorEl={audioModelAnchorRef.current}
            open
            onClose={closeAudioModel}
            header={t("timeline.generate.voice")}
            value={audio?.voice ?? ""}
            options={STUDIO_VOICES.map((option) => ({
              id: option.id,
              label: option.label
            }))}
            onChange={(id) => {
              const picked = STUDIO_VOICES.find((option) => option.id === id);
              if (picked)
                setAudioSelection({ model: picked.value, voice: id });
              setAudioModelOpen(false);
            }}
          />
        ) : (
          <TTSModelMenuDialog
            open
            anchorEl={audioModelAnchorRef.current}
            onClose={closeAudioModel}
            onModelChange={handlePickAudioModel}
          />
        ))}
      {!inStudio && audio && (
        <VoiceChip
          header={t("timeline.generate.voice")}
          value={audio.voice}
          voices={audio.model.voices}
          onChange={(voice) => setAudioSelection({ ...audio, voice })}
        />
      )}
    </>
  );

  const musicSettingChips = (
    <>
      <ModelChip
        icon={<AudiotrackIcon fontSize="small" />}
        label={musicModel?.name || t("timeline.generate.selectMusicModel")}
        picker={{ kind: "music", onPick: setMusicSelection }}
      />
      <OptionChip
        menu="option"
        icon={<AccessTimeIcon fontSize="small" />}
        label={t("timeline.generate.seconds", { count: musicDuration })}
        header={t("timeline.generate.targetDuration")}
        title={t("timeline.generate.targetDurationTitle", { count: musicDuration })}
        value={musicDuration}
        options={MUSIC_DURATIONS.map((id) => ({ id, label: t("timeline.generate.seconds", { count: id }) }))}
        onChange={setMusicDuration}
      />
    </>
  );

  const modeChip = (
    <ModeSelectChip
      mode={mode}
      modes={GENERATION_MODES}
      onChange={(nextMode) => {
        if (
          nextMode !== "video" &&
          nextMode !== "audio" &&
          nextMode !== "music"
        )
          return;
        setMode(nextMode);
        setVideoModelOpen(false);
        setAudioModelOpen(false);
        setDurationAnchor(null);
        setResolutionAnchor(null);
        setAspectAnchor(null);
      }}
    />
  );

  const settingChips =
    mode === "music"
      ? musicSettingChips
      : mode === "audio"
        ? audioSettingChips
        : videoSettingChips;

  return (
    <>
      <FlexColumn gap={SPACING.lg} data-testid="topbar-prompt">
        <FlexRow gap={SPACING.sm} align="center" wrap>
          {modeChip}
          {settingChips}
        </FlexRow>
        {promptField}
        {mode === "video" && (
          <TimelineReferencesField
            value={references}
            onChange={setReferences}
            disabled={busy}
          />
        )}
        <FlexRow gap={SPACING.md} align="center" justify="flex-end">
          {costLine}
          {generateButton}
        </FlexRow>
      </FlexColumn>
    </>
  );
});

TimelineGeneratePanel.displayName = "TimelineGeneratePanel";
