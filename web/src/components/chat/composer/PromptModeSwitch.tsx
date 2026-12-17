/**
 * PromptModeSwitch — the shared Chat / Image / Video / Audio kind switcher and
 * minimal sub-mode toggle used by `PromptBar` across Home, Create, Chat and
 * every editor assistant.
 *
 * Attachment-driven modes (Image Edit, Image-to-Video, Reference-to-Video) are
 * inferred from attached media instead of shown as a permanent second strip.
 * Only choices that cannot be inferred from attachments appear as a secondary
 * toggle: Speech / Music in Audio, and Change / Extend in Video when a video
 * clip is attached.
 */
import React, { memo, useCallback } from "react";
import { useTranslation } from "react-i18next";
import ChatBubbleOutlineIcon from "@mui/icons-material/ChatBubbleOutline";

import {
  CREATE_KIND_MODES,
  CREATE_KINDS,
  createKindOf,
  type CreateKind,
  type CreateMode
} from "../../../stores/CreateViewStore";
import { MEDIA_MODES } from "./mediaModes";
import {
  CONTROL,
  FlexRow,
  SPACING,
  ToggleGroup,
  ToggleOption
} from "../../ui_primitives";

export type PromptMode = "chat" | CreateMode;
export type PromptKind = "chat" | CreateKind;

const KIND_ICON_MODE: Record<CreateKind, CreateMode> = {
  image: "image",
  video: "video",
  audio: "audio"
};

export const promptKindIcon = (kind: PromptKind): React.ReactNode => {
  if (kind === "chat") {
    return <ChatBubbleOutlineIcon fontSize="small" />;
  }
  return MEDIA_MODES.find((item) => item.id === KIND_ICON_MODE[kind])?.icon;
};

export const promptKindOf = (mode: PromptMode): PromptKind =>
  mode === "chat" ? "chat" : createKindOf(mode);

const VIDEO_CLIP_MODES: readonly CreateMode[] = ["retake", "extend"];

const visibleSubModes = (
  kind: PromptKind,
  hasVideoAttachment: boolean
): readonly CreateMode[] => {
  if (kind === "audio") {
    return CREATE_KIND_MODES.audio;
  }
  if (kind === "video" && hasVideoAttachment) {
    return VIDEO_CLIP_MODES;
  }
  return [];
};

interface PromptModeSwitchProps {
  mode: PromptMode;
  allowChat: boolean;
  /** True when at least one video clip is attached (shows Change / Extend in Video). */
  hasVideoAttachment?: boolean;
  /** Compact narrow-host styling (side docks < 520px) so controls scroll instead of clipping. */
  compact?: boolean;
  onKindChange: (kind: PromptKind) => void;
  onModeChange: (mode: CreateMode) => void;
}

const PromptModeSwitch = ({
  mode,
  allowChat,
  hasVideoAttachment = false,
  compact = false,
  onKindChange,
  onModeChange
}: PromptModeSwitchProps) => {
  const { t } = useTranslation();
  const kind = promptKindOf(mode);
  const subModes = visibleSubModes(kind, hasVideoAttachment);
  const kinds: readonly PromptKind[] = allowChat
    ? ["chat", ...CREATE_KINDS]
    : CREATE_KINDS;

  const handleKind = useCallback(
    (_event: React.MouseEvent<HTMLElement>, next: PromptKind | null) => {
      if (next) {
        onKindChange(next);
      }
    },
    [onKindChange]
  );

  const handleMode = useCallback(
    (_event: React.MouseEvent<HTMLElement>, next: CreateMode | null) => {
      if (next) {
        onModeChange(next);
      }
    },
    [onModeChange]
  );

  const kindLabel = (item: PromptKind): string =>
    item === "chat"
      ? t("i18n-next54.composer.mode.chat")
      : t(`create_view.kinds.${item}`);

  return (
    <FlexRow
      gap={SPACING.sm}
      align="center"
      className="create-mode-row"
      sx={(theme) => ({
        minHeight: CONTROL.height.md,
        flexWrap: compact ? "wrap" : "nowrap",
        rowGap: compact ? SPACING.xs : 0,
        [theme.breakpoints.down("sm")]: {
          flexWrap: "wrap",
          rowGap: SPACING.xs
        }
      })}
    >
      <ToggleGroup
        segmented
        exclusive
        size="small"
        value={kind}
        onChange={handleKind}
        aria-label={t("create_view.kindLabel")}
        sx={(theme) => ({
          flexShrink: 0,
          maxWidth: "100%",
          overflowX: "auto",
          scrollbarWidth: "none",
          "&::-webkit-scrollbar": { display: "none" },
          "& > *": { flexShrink: 0, whiteSpace: "nowrap" },
          // On a phone the kind switch spans the bar like the mode switch
          // below it.
          [theme.breakpoints.down("sm")]: {
            flexBasis: "100%",
            "& > *": { flex: "1 0 auto" }
          }
        })}
      >
        {kinds.map((item) => (
          <ToggleOption key={item} value={item} icon={promptKindIcon(item)}>
            {kindLabel(item)}
          </ToggleOption>
        ))}
      </ToggleGroup>
      {subModes.length > 1 && (
        <ToggleGroup
          segmented
          exclusive
          size="small"
          value={mode}
          onChange={handleMode}
          aria-label={t("create_view.modeLabel")}
          sx={(theme) => ({
            minWidth: 0,
            maxWidth: "100%",
            overflowX: "auto",
            scrollbarWidth: "none",
            "&::-webkit-scrollbar": { display: "none" },
            "& > *": { flexShrink: 0, whiteSpace: "nowrap" },
            flexBasis: compact ? "100%" : "auto",
            [theme.breakpoints.down("sm")]: {
              flexBasis: "100%"
            }
          })}
        >
          {subModes.map((item) => (
            <ToggleOption key={item} value={item}>
              {t(`create_view.modes.${item}`)}
            </ToggleOption>
          ))}
        </ToggleGroup>
      )}
    </FlexRow>
  );
};

export default memo(PromptModeSwitch);
