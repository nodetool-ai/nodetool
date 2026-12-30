/** @jsxImportSource @emotion/react */
import React, { useCallback, useRef, useEffect, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { css } from "@emotion/react";
import { AddPhotoAlternateIcon as AddToCanvasIcon } from "@nodetool-ai/ui/icons";
import { MessageContent } from "../../../stores/ApiTypes";
import ImageView from "../../node/ImageView";
import AudioPlayer from "../../audio/AudioPlayer";
import { MessageDocumentAttachment } from "./MessageDocumentAttachment";
import {
  BORDER_RADIUS,
  MOTION,
  SPACING,
  ToolbarIconButton,
  Z_INDEX,
  getSpacingPx,
  ICON_SIZE
} from "../../ui_primitives";
import {
  useAddMediaToCanvas,
  type MediaContentBlock
} from "../../../hooks/handlers/useGenerationToCanvas";
import { serializeDragData } from "../../../lib/dragdrop";
import { useResolvedMediaUri } from "../../../hooks/useResolvedMediaUri";
import {
  parseHarmonyContent,
  hasHarmonyTokens,
  getDisplayContent
} from "../utils/harmonyUtils";
import { isString } from "../../../utils/typePredicates";
import { resolveInlineMediaSource } from "../../../utils/resolveMediaUri";
import type { ResolvedMediaUrl } from "../../../utils/resolveMediaUri";

interface MessageContentRendererProps {
  content: MessageContent;
  renderTextContent: (text: string, index: number) => React.ReactNode;
  index: number;
}

const wrapperStyles = css({
  position: "relative",
  ".add-to-canvas-button": {
    position: "absolute",
    top: getSpacingPx(SPACING.xs),
    left: getSpacingPx(SPACING.xs),
    zIndex: Z_INDEX.dropdown,
    opacity: 0,
    transition: `opacity ${MOTION.normal}`,
    backgroundColor: "var(--palette-c_scrim)",
    color: "var(--palette-grey-0)",
    borderRadius: BORDER_RADIUS.sm,
    width: 24,
    height: 24,
    padding: getSpacingPx(SPACING.xs),
    "&:hover": {
      backgroundColor: "var(--palette-c_scrim_strong)"
    },
    "& svg": {
      fontSize: ICON_SIZE.xs,
      "--nt-icon-size": `${ICON_SIZE.xs}px`
    }
  },
  "&:hover .add-to-canvas-button": {
    opacity: 1
  },
  // No hover on touch, so the button would stay invisible while still
  // catching taps over the media.
  "@media (hover: none)": {
    ".add-to-canvas-button": { opacity: 1 }
  }
});

export const MessageContentRenderer: React.FC<MessageContentRendererProps> = React.memo(({
  content,
  renderTextContent,
  index
}) => {
  const objectUrlRef = useRef<string | null>(null);
  const { isCanvasAvailable, addBlocksToCanvas } = useAddMediaToCanvas();
  const { t } = useTranslation();

  // Persisted chat media is sanitized to `asset://<asset_id>`, which no
  // renderer can fetch — resolve each branch's ref to the asset's own
  // `get_url`. Hooks run unconditionally, so all three resolve here and the
  // branch below picks the one it needs.
  const resolvedVideoUri = useResolvedMediaUri(
    content.type === "video" ? content.video : undefined
  );
  const resolvedImageUri = useResolvedMediaUri(
    content.type === "image_url" ? content.image : undefined
  );
  const resolvedAudioUri = useResolvedMediaUri(
    content.type === "audio" ? content.audio : undefined
  );

  // Resolve the video source once, at the top level, so the blob URL below can
  // be memoized on the actual source (Uint8Array/string) identity. A byte
  // payload uses the inline `data`; otherwise the resolved URL is used.
  const videoSource: string | Uint8Array | undefined =
    content.type === "video"
      ? content.video?.uri || content.video?.asset_id
        ? resolvedVideoUri
        : (content.video?.data as Uint8Array)
      : undefined;

  // Mint the blob URL only when the source actually changes. Doing this in the
  // render body (as before) revoked and re-created the URL on every render,
  // resetting the <video> element to 0:00 on any parent re-render. A string uri
  // passes through untouched — no blob is created or revoked for it.
  const videoObjectUrl = useMemo<string | undefined>(() => {
    if (objectUrlRef.current) {
      URL.revokeObjectURL(objectUrlRef.current);
      objectUrlRef.current = null;
    }
    if (!videoSource) {
      return undefined;
    }
    if (isString(videoSource)) {
      return videoSource;
    }
    const url = URL.createObjectURL(
      new Blob([videoSource as BlobPart], { type: "video/mp4" })
    );
    objectUrlRef.current = url;
    return url;
  }, [videoSource]);

  useEffect(() => {
    return () => {
      if (objectUrlRef.current) {
        URL.revokeObjectURL(objectUrlRef.current);
        objectUrlRef.current = null;
      }
    };
  }, []);

  const videoRef = useRef<HTMLVideoElement>(null);

  const videoStyle = useMemo(() => ({ width: "100%" }), []);

  const handleAddToCanvas = useCallback(() => {
    addBlocksToCanvas([content as MediaContentBlock]);
  }, [addBlocksToCanvas, content]);

  const handleDragStart = useCallback(
    (e: React.DragEvent) => {
      serializeDragData(
        { type: "chat-media", payload: content as MediaContentBlock },
        e.dataTransfer
      );
      e.dataTransfer.effectAllowed = "copy";
    },
    [content]
  );

  const dragProps = isCanvasAvailable
    ? { draggable: true, onDragStart: handleDragStart }
    : {};

  const addButton = isCanvasAvailable ? (
    <ToolbarIconButton
      className="add-to-canvas-button"
      tooltip={t("i18n-next54.message.addToCanvas")}
      size="small"
      onClick={handleAddToCanvas}
    >
      <AddToCanvasIcon />
    </ToolbarIconButton>
  ) : null;

  switch (content.type) {
    case "text": {
      const textContent = content.text ?? "";

      if (hasHarmonyTokens(textContent)) {
        const { messages, rawText } = parseHarmonyContent(textContent);

        if (messages.length > 0) {
          return (
            <>
              {messages.map((message, i) => {
                const messageKey = `${index}-${i}-${message.role}-${message.content.length}`;
                return (
                  <React.Fragment key={messageKey}>
                    {renderTextContent(getDisplayContent(message), index + i)}
                  </React.Fragment>
                );
              })}
              {rawText && renderTextContent(rawText, index + messages.length)}
            </>
          );
        }
      }

      return renderTextContent(textContent, index);
    }
    case "image_url": {
      // Handle image content. MessageImageContent uses "image_url" type
      // (Python-style) and carries an ImageRef under `image`. Both the
      // user-uploaded images and images produced by the media-generation
      // pipeline arrive through this branch.
      let imageSource: ResolvedMediaUrl | "" | Uint8Array | undefined;

      if (content.image?.data) {
        imageSource = resolveInlineMediaSource(
          content.image.data as Uint8Array
        );
      } else if (content.image?.uri || content.image?.asset_id) {
        imageSource = resolvedImageUri;
      } else {
        return <div>{t("i18n-next54.message.noImageSource")}</div>;
      }

      return (
        <div css={wrapperStyles} {...dragProps}>
          <ImageView source={imageSource} />
          {addButton}
        </div>
      );
    }
    case "audio":
      return (
        <div css={wrapperStyles} {...dragProps}>
          <AudioPlayer
            source={
              content.audio?.uri || content.audio?.asset_id
                ? resolvedAudioUri
                : (content.audio?.data as Uint8Array)
            }
          />
          {addButton}
        </div>
      );
    case "video": {
      return (
        <div css={wrapperStyles} {...dragProps}>
          <video
            ref={videoRef}
            controls
            playsInline
            preload="metadata"
            style={videoStyle}
            src={videoObjectUrl}
            aria-label={t("i18n-next54.message.videoContent")}
          />
          {addButton}
        </div>
      );
    }
    case "document":
      return <MessageDocumentAttachment document={content.document} />;
    default:
      return null;
  }
});

MessageContentRenderer.displayName = "MessageContentRenderer";
