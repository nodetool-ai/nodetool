import React, { memo, useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { CropOriginalIcon as AspectRatioIcon, AppsIcon, AccessTimeIcon, AutoAwesomeIcon, TvIcon, RecordVoiceOverIcon, SpeedIcon, TuneIcon, LayersIcon, AddPhotoAlternateIcon as AddToCanvasIcon, AutoAwesomeMotionOutlinedIcon } from "@nodetool-ai/ui/icons";
import {
  FlexColumn,
  FlexRow,
  MagicGenerationFill,
  Text,
  ToolbarIconButton,
  SPACING,
  AudioPlayback,
  VideoPlayer,
  Chip
} from "../../ui_primitives";
import ImageRefPreview from "../../node/ImageRefPreview";
import type {
  Message,
  MessageContent
} from "../../../stores/ApiTypes";
import type { MediaGenerationRequest } from "../../../stores/MediaGenerationStore";
import {
  isAudioContent,
  isImageContent,
  isVideoContent
} from "./MediaOutputGroup.helpers";
import {
  useAddMediaToCanvas,
  type MediaContentBlock
} from "../../../hooks/handlers/useGenerationToCanvas";
import { serializeDragData } from "../../../lib/dragdrop";
import { isString } from "../../../utils/typePredicates";
import { useNotificationStore } from "../../../stores/NotificationStore";
import { creationProjectId } from "../../../stores/WorkspaceTabsStore";
import { createSeedFromMedia, openCreateSession } from "../../create/openCreateSession";
import "./MediaOutputGroup.css";

type ChatMessageWithMedia = Message & {
  media_generation?: MediaGenerationRequest | null;
};

interface MediaOutputGroupProps {
  message: ChatMessageWithMedia;
  mediaContents: MessageContent[];
  /**
   * True while this turn's media is still being generated: renders the same
   * header + grid shell as a finished turn, but with shimmering tiles in
   * place of `mediaContents` (which is empty at this point).
   */
  isPending?: boolean;
}

/** `"16:9"` → `"16 / 9"` for the CSS `aspect-ratio` property. */
function cssAspectRatio(aspectRatio: string | null | undefined): string | undefined {
  if (!aspectRatio) return undefined;
  const [w, h] = aspectRatio.split(":");
  const wNum = Number(w);
  const hNum = Number(h);
  if (!wNum || !hNum) return undefined;
  return `${wNum} / ${hNum}`;
}

/** How many shimmering placeholder tiles to show, and their shape, for a
 * pending `media_generation` request — mirrors what the finished grid will
 * actually contain (one tile per variation for images, one for video/audio). */
function pendingTiles(gen: MediaGenerationRequest | null) {
  if (gen?.mode === "image" || gen?.mode === "image_edit") {
    return {
      count: Math.max(1, gen.variations ?? 1),
      aspectRatio: cssAspectRatio(gen.aspect_ratio),
      kind: "image"
    };
  }
  if (gen?.mode === "video" || gen?.mode === "image_to_video") {
    return { count: 1, aspectRatio: cssAspectRatio(gen.aspect_ratio), kind: "video" };
  }
  return { count: 1, aspectRatio: undefined, kind: "audio" };
}


function titleFromPrompt(prompt: string | null | undefined): string {
  if (!prompt) return "";
  const words = prompt.trim().split(/\s+/).slice(0, 4).join(" ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/**
 * Renders the grouped output of a media-generation turn: a header with model
 * name, variation count, and resolution/aspect metadata plus a responsive
 * grid of the generated image / video blocks.
 */
const MediaOutputGroup: React.FC<MediaOutputGroupProps> = ({
  message,
  mediaContents,
  isPending = false
}) => {
  const { t } = useTranslation();
  const gen = message.media_generation ?? null;
  const { isCanvasAvailable, addBlocksToCanvas } = useAddMediaToCanvas();

  const addOne = useCallback(
    (block: MediaContentBlock) => addBlocksToCanvas([block]),
    [addBlocksToCanvas]
  );
  const handleDragStart = useCallback(
    (e: React.DragEvent, block: MediaContentBlock) => {
      serializeDragData({ type: "chat-media", payload: block }, e.dataTransfer);
      e.dataTransfer.effectAllowed = "copy";
    },
    []
  );
  const addAll = useCallback(
    () =>
      addBlocksToCanvas(
        mediaContents.filter(
          (c): c is MediaContentBlock =>
            isImageContent(c) || isVideoContent(c) || isAudioContent(c)
        )
      ),
    [addBlocksToCanvas, mediaContents]
  );

  const prompt = useMemo(() => {
    const content = message.content;
    if (isString(content)) return content;
    if (Array.isArray(content)) {
      const text = content.find((c) => c && (c as MessageContent).type === "text");
      if (text && (text as { text?: string }).text) {
        return (text as { text?: string }).text as string;
      }
    }
    return null;
  }, [message.content]);

  const title = titleFromPrompt(prompt) || t("i18n-next54.message.generated");

  // A reply's media continues in a Create tab: pictures as sources to edit, a
  // clip to retake, the prompt to reuse.
  const addNotification = useNotificationStore((state) => state.addNotification);
  const hasStoredMedia = mediaContents.some(
    (c) =>
      (isImageContent(c) && Boolean(c.image?.asset_id)) ||
      (isVideoContent(c) && Boolean(c.video?.asset_id)) ||
      (isAudioContent(c) && Boolean(c.audio?.asset_id))
  );
  const openInCreate = useCallback(() => {
    openCreateSession(
      creationProjectId(),
      createSeedFromMedia(prompt ?? "", mediaContents, gen?.mode)
    ).catch((error: unknown) => {
      addNotification({
        type: "error",
        alert: true,
        content: t("create_view.openInCreateFailed", {
          reason: error instanceof Error ? error.message : String(error)
        })
      });
    });
  }, [addNotification, gen?.mode, mediaContents, prompt, t]);

  const pending = useMemo(() => pendingTiles(gen), [gen]);

  // The generation request is the only place the shape of a video is stated;
  // without one the tile stays square.
  const videoAspectRatio = cssAspectRatio(gen?.aspect_ratio);

  return (
    <div className="media-output-group">
      <div className="media-output-header">
        <FlexColumn gap={0.5} className="nt-web-media-output-group-f8877c-sx-1">
          <Text size="normal" weight={600} truncate>
            {title}
          </Text>
          {prompt && prompt !== title && (
            <Text size="small" color="secondary" truncate>
              {prompt}
            </Text>
          )}
        </FlexColumn>
        <FlexRow className="media-output-meta" align="center">
          {gen?.model && (
            <Chip
              compact
              icon={<AutoAwesomeIcon />}
              label={gen.model}
            />
          )}
          {gen?.resolution && (
            <Chip
              compact
              icon={<TvIcon />}
              label={gen.resolution}
            />
          )}
          {gen?.aspect_ratio && (
            <Chip
              compact
              icon={<AspectRatioIcon />}
              label={gen.aspect_ratio}
            />
          )}
          {(gen?.mode === "image" || gen?.mode === "image_edit") &&
            gen.variations != null && (
              <Chip
                compact
                icon={<AppsIcon />}
                label={gen.variations}
              />
            )}
          {(gen?.mode === "video" || gen?.mode === "image_to_video") &&
            gen.duration != null && (
              <Chip
                compact
                icon={<AccessTimeIcon />}
                label={`${gen.duration}s`}
              />
            )}
          {gen?.mode === "image_edit" &&
            gen.strength != null && (
              <Chip
                compact
                icon={<TuneIcon />}
                label={gen.strength.toFixed(2)}
              />
            )}
          {(gen?.mode === "image_edit" ||
            gen?.mode === "image_to_video") &&
            gen.num_inference_steps != null && (
              <Chip
                compact
                icon={<LayersIcon />}
                label={`${gen.num_inference_steps} steps`}
              />
            )}
          {gen?.mode === "audio" && gen.voice && (
            <Chip
              compact
              icon={<RecordVoiceOverIcon />}
              label={gen.voice}
            />
          )}
          {gen?.mode === "audio" && gen.speed != null && (
            <Chip
              compact
              icon={<SpeedIcon />}
              label={`${gen.speed}x`}
            />
          )}
          {!isPending && hasStoredMedia && (
            <ToolbarIconButton
              tooltip={t("create_view.openInCreate")}
              size="small"
              onClick={openInCreate}
            >
              <AutoAwesomeMotionOutlinedIcon fontSize="small" />
            </ToolbarIconButton>
          )}
          {!isPending && isCanvasAvailable && mediaContents.length > 1 && (
            <ToolbarIconButton
              className="add-all-button"
              tooltip={t("i18n-next54.message.addAllToCanvas")}
              size="small"
              onClick={addAll}
            >
              <AddToCanvasIcon fontSize="small" />
            </ToolbarIconButton>
          )}
        </FlexRow>
      </div>

      <div className="media-grid">
        {isPending
          ? Array.from({ length: pending.count }, (_, i) => (
              <div
                key={`pending-${i}`}
                className={`media-tile-shimmer${
                  pending.kind === "audio" ? " audio-shimmer audio-tile" : ""
                }${pending.kind === "video" ? " video-tile" : ""}`}
                style={
                  pending.kind !== "audio" && pending.aspectRatio
                    ? { aspectRatio: pending.aspectRatio }
                    : undefined
                }
                aria-hidden="true"
              >
                <MagicGenerationFill />
              </div>
            ))
          : mediaContents.map((c, i) => {
          if (isImageContent(c)) {
            const key = c.image?.asset_id || c.image?.uri || `media-${i}`;
            return (
              <div
                key={key}
                draggable
                onDragStart={(e) => handleDragStart(e, c)}
              >
                {/* A fixed-size tile paints the 512px thumbnail; copy,
                    download and the viewer still use the original. */}
                <ImageRefPreview value={c.image} preferThumbnail />
                {isCanvasAvailable && (
                  <ToolbarIconButton
                    className="add-to-canvas-button"
                    tooltip={t("i18n-next54.message.addToCanvas")}
                    size="small"
                    onClick={() => addOne(c)}
                  >
                    <AddToCanvasIcon />
                  </ToolbarIconButton>
                )}
              </div>
            );
          }
          if (isVideoContent(c)) {
            const key = c.video?.asset_id || c.video?.uri || `media-${i}`;
            return (
              <div
                key={key}
                className="video-tile"
                style={videoAspectRatio ? { aspectRatio: videoAspectRatio } : undefined}
                draggable
                onDragStart={(e) => handleDragStart(e, c)}
              >
                <VideoPlayer locator={c.video} label={t("i18n-next54.message.generatedVideo")} />
                {isCanvasAvailable && (
                  <ToolbarIconButton
                    className="add-to-canvas-button"
                    tooltip={t("i18n-next54.message.addToCanvas")}
                    size="small"
                    onClick={() => addOne(c)}
                  >
                    <AddToCanvasIcon />
                  </ToolbarIconButton>
                )}
              </div>
            );
          }
          if (isAudioContent(c)) {
            const key = c.audio?.asset_id || c.audio?.uri || `media-${i}`;
            return (
              <div
                key={key}
                className="audio-tile"
                draggable
                onDragStart={(e) => handleDragStart(e, c)}
              >
                <AudioPlayback
                  locator={c.audio}
                  label={t("i18n-next54.message.generatedAudio")}
                  className="media-output-audio"
                />
                {isCanvasAvailable && (
                  <ToolbarIconButton
                    className="add-to-canvas-button"
                    tooltip={t("i18n-next54.message.addToCanvas")}
                    size="small"
                    onClick={() => addOne(c)}
                  >
                    <AddToCanvasIcon />
                  </ToolbarIconButton>
                )}
              </div>
            );
          }
          return null;
        })}
      </div>
    </div>
  );
};

export default memo(MediaOutputGroup);
