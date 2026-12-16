/**
 * One generation in the Create grid: its result (or a fill while it runs), the
 * prompt, and the actions a result can take. The tile opens the result; the
 * buttons beneath it carry the rest, so no action hides behind a gesture. The
 * actions that start a new take from this one (edit, animate, extend, …) sit
 * in its More menu, so a narrow tile keeps one row of buttons.
 *
 * An audio take plays in place: there is no picture to open.
 */
import { memo, useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import { useMediaQuery } from "@mui/material";
import { useTheme, type Theme } from "@mui/material/styles";
import AccountTreeOutlinedIcon from "@mui/icons-material/AccountTreeOutlined";
import AutoAwesomeOutlinedIcon from "@mui/icons-material/AutoAwesomeOutlined";
import DownloadOutlinedIcon from "@mui/icons-material/DownloadOutlined";
import ErrorOutlineIcon from "@mui/icons-material/ErrorOutline";
import ExtensionOutlinedIcon from "@mui/icons-material/ExtensionOutlined";
import ImageOutlinedIcon from "@mui/icons-material/ImageOutlined";
import MoreHorizIcon from "@mui/icons-material/MoreHoriz";
import MovieOutlinedIcon from "@mui/icons-material/MovieOutlined";
import ReplayIcon from "@mui/icons-material/Replay";
import StopIcon from "@mui/icons-material/Stop";
import VideoLibraryOutlinedIcon from "@mui/icons-material/VideoLibraryOutlined";

import {
  BORDER_RADIUS,
  Box,
  Caption,
  ContextMenu,
  EditorButton,
  FlexColumn,
  FlexRow,
  MagicGenerationFill,
  MediaThumbnail,
  MenuItemPrimitive,
  MOTION,
  reducedMotion,
  SPACING,
  StatusPill,
  Text,
  ToolbarIconButton,
  Tooltip,
  selectableTileStyles,
  type StatusPillTone
} from "../ui_primitives";
import type { GenerationActivityStatus } from "../../stores/GenerationActivityStore";
import {
  isChromeExtensionError,
  openBrowserExtensionSettings
} from "../../lib/chromeExtensionProvider";
import {
  canEditFeedItem,
  canOpenAsWorkflow,
  canUseFeedItem
} from "./createActions";
import { canRetake, isRejectedKeyError, type CreateFeedItem } from "./createFeed";

/**
 * The pill behind a compact tile's prompt and buttons, so they read on a
 * white picture as on a dark one.
 */
const overlayPillSx = (theme: Theme) => ({
  bgcolor: `rgb(${theme.vars.palette.background.defaultChannel} / 0.8)`,
  color: theme.vars.palette.text.primary,
  borderRadius: BORDER_RADIUS.pill,
  px: SPACING.xs,
  "& .MuiIconButton-root, & .MuiTypography-root": { color: theme.vars.palette.text.primary }
});

/**
 * A touch screen keeps a compact tile's buttons in view on every tile, so
 * only More sits on the picture there, as a 32px disc inside its 44px touch
 * target. More then also carries Use and Edit.
 */
const touchMorePillSx = (theme: Theme) => ({
  bgcolor: `rgb(${theme.vars.palette.background.defaultChannel} / 0.8)`,
  color: theme.vars.palette.text.primary,
  borderRadius: BORDER_RADIUS.circle,
  backgroundClip: "content-box",
  p: SPACING.sm
});

const PILL_TONE: Record<GenerationActivityStatus, StatusPillTone> = {
  generating: "rendering",
  generated: "done",
  failed: "failed",
  cancelled: "neutral"
};

export interface CreateGridItemActions {
  onOpen: (item: CreateFeedItem) => void;
  onUse: (item: CreateFeedItem) => void;
  onEdit: (item: CreateFeedItem) => void;
  onDownload: (item: CreateFeedItem) => void;
  onRetake: (item: CreateFeedItem) => void;
  onSendToTimeline: (item: CreateFeedItem) => void;
  onOpenAsWorkflow: (item: CreateFeedItem) => void;
  onStop: (item: CreateFeedItem) => Promise<void>;
  /** Attach the result to the prompt as a reference. */
  onUseAsReference: (item: CreateFeedItem) => void;
  /** Start a new take from the result in `mode`, with it as the only input. */
  onStartFrom: (item: CreateFeedItem, mode: CreateFollowUpMode) => void;
  onOpenInSketch: (item: CreateFeedItem) => void;
  /** Put the result's prompt back in the composer. */
  onReusePrompt: (item: CreateFeedItem) => void;
}

/** The modes a result can seed: an image is edited or animated, a clip changed or extended. */
export type CreateFollowUpMode = "image_edit" | "image_to_video" | "retake" | "extend";

const FOLLOW_UPS: Record<"image" | "video", readonly CreateFollowUpMode[]> = {
  image: ["image_edit", "image_to_video"],
  video: ["retake", "extend"]
};

interface CreateGridItemProps {
  item: CreateFeedItem;
  actions: CreateGridItemActions;
  /**
   * Home feed: the picture is the tile. No caption or
   * button row; Edit and More sit on the picture, revealed on hover or focus
   * (always shown on touch screens), and More carries every other action.
   */
  compact?: boolean;
}

const CreateGridItem = memo(function CreateGridItem({
  item,
  actions,
  compact = false
}: CreateGridItemProps) {
  const { t } = useTranslation();
  const [stopping, setStopping] = useState(false);
  const [moreAnchor, setMoreAnchor] = useState<HTMLElement | null>(null);
  const theme = useTheme();
  const touch = useMediaQuery("(hover: none)");
  const running = item.status === "generating";
  const done = item.assetId !== null && item.status === "generated";
  const audio = item.kind === "audio";
  // An audio take's tile is its player, so the tile itself opens nothing.
  const opens = done && !audio;
  const title =
    item.prompt ||
    t("generations.untitled", { kind: t(`generations.kind.${item.kind}`) });
  const canStop = running && item.generation?.channel === "rpc";
  const isExtensionFailure =
    item.status === "failed" && isChromeExtensionError(item.error);

  const handleOpen = useCallback(() => {
    if (opens) {
      actions.onOpen(item);
    }
  }, [actions, opens, item]);

  const closeMore = useCallback(() => setMoreAnchor(null), []);
  const runMore = useCallback(
    (run: () => void) => () => {
      setMoreAnchor(null);
      run();
    },
    []
  );

  const handleKeyDown = useCallback(
    (event: React.KeyboardEvent) => {
      if (event.target === event.currentTarget && (event.key === "Enter" || event.key === " ")) {
        event.preventDefault();
        handleOpen();
      }
    },
    [handleOpen]
  );

  const handleStop = useCallback(async () => {
    setStopping(true);
    try {
      await actions.onStop(item);
    } finally {
      setStopping(false);
    }
  }, [actions, item]);

  const fallbackIcon =
    item.status === "failed" ? (
      <ErrorOutlineIcon color="error" />
    ) : item.kind === "video" ? (
      <MovieOutlinedIcon />
    ) : item.kind === "image" ? (
      <ImageOutlinedIcon />
    ) : audio ? undefined : (
      <AutoAwesomeOutlinedIcon />
    );

  return (
    <FlexColumn
      gap={SPACING.xs}
      data-testid="create-grid-item"
      sx={(tileTheme) =>
        compact
          ? {
              minWidth: 0,
              // Audio tiles keep their title visible at rest so generated and
              // uploaded clips are identifiable without hovering; images and
              // videos reveal theirs on hover or focus.
              "& .media-thumbnail-label": {
                opacity: item.status === "generated" && !audio ? 0 : 1,
                transition: MOTION.opacity,
                ...reducedMotion({ transition: MOTION.none })
              },
              "&:hover .media-thumbnail-label, &:focus-within .media-thumbnail-label": { opacity: 1 },
              ...(isExtensionFailure && {
                "& .media-thumbnail-actions": { opacity: 1 }
              }),
              // Touch screens have no hover: keep Edit and More in view.
              "@media (hover: none)": {
                "& .media-thumbnail-actions": { opacity: 1 }
              }
            }
          : { ...selectableTileStyles(tileTheme), p: SPACING.xs, minWidth: 0 }
      }
    >
      <Box
        role={opens ? "button" : undefined}
        tabIndex={opens ? 0 : undefined}
        aria-label={opens ? t("create_view.item.open", { title }) : undefined}
        onClick={opens ? handleOpen : undefined}
        onKeyDown={opens ? handleKeyDown : undefined}
        sx={{ position: "relative", cursor: opens ? "pointer" : "default" }}
      >
        <MediaThumbnail
          {...(item.asset
            ? { asset: item.asset }
            : item.assetId
              ? { locator: { asset_id: item.assetId } }
              : {})}
          kind={item.assetId ? item.kind : undefined}
          alt={title}
          aspectRatio="16/10"
          borderRadius={BORDER_RADIUS.md}
          interactive={audio && done}
          playVideoOnHover={done && !item.asset?.offline}
          icon={fallbackIcon}
          label={
            item.status === "generated" ? (
              compact ? (
                <Box sx={[overlayPillSx, { display: "inline-flex", maxWidth: "100%" }]}>
                  <Caption noWrap>{title}</Caption>
                </Box>
              ) : undefined
            ) : (
              <StatusPill tone={PILL_TONE[item.status]}>
                {t(`generations.status.${item.status}`)}
              </StatusPill>
            )
          }
          actions={
            canStop ? (
              <ToolbarIconButton
                icon={<StopIcon fontSize="inherit" />}
                tooltip={t("generations.stop")}
                ariaLabel={t("generations.stop")}
                loading={stopping}
                onClick={handleStop}
              />
            ) : compact && done && touch ? (
              <ToolbarIconButton
                icon={<MoreHorizIcon fontSize="inherit" />}
                tooltip={t("create_view.item.more")}
                ariaLabel={t("create_view.item.moreLabel", { title })}
                onClick={(event) => {
                  event.stopPropagation();
                  setMoreAnchor(event.currentTarget);
                }}
                sx={touchMorePillSx(theme)}
              />
            ) : compact && done ? (
              <FlexRow gap={SPACING.micro} align="center" sx={overlayPillSx}>
                {canUseFeedItem(item) && (
                  <EditorButton
                    size="small"
                    variant="text"
                    color="inherit"
                    density="compact"
                    aria-label={t("simple_entry.take.useLabel", {
                      title,
                      defaultValue: `Use ${title}`
                    })}
                    onClick={(event) => {
                      event.stopPropagation();
                      actions.onUse(item);
                    }}
                  >
                    {t("simple_entry.modes.use")}
                  </EditorButton>
                )}
                {canEditFeedItem(item) && (
                  <EditorButton
                    size="small"
                    variant="text"
                    color="inherit"
                    density="compact"
                    aria-label={
                      canOpenAsWorkflow(item)
                        ? t("create_view.item.openAsWorkflowLabel", { title })
                        : t("simple_entry.take.editLabel", {
                            title,
                            defaultValue: `Edit ${title}`
                          })
                    }
                    onClick={(event) => {
                      event.stopPropagation();
                      actions.onEdit(item);
                    }}
                  >
                    {t("simple_entry.modes.edit")}
                  </EditorButton>
                )}
                <ToolbarIconButton
                  icon={<DownloadOutlinedIcon fontSize="inherit" />}
                  tooltip={t("create_view.item.download")}
                  ariaLabel={t("create_view.item.downloadLabel", { title })}
                  onClick={(event) => {
                    event.stopPropagation();
                    actions.onDownload(item);
                  }}
                />
                <ToolbarIconButton
                  icon={<MoreHorizIcon fontSize="inherit" />}
                  tooltip={t("create_view.item.more")}
                  ariaLabel={t("create_view.item.moreLabel", { title })}
                  onClick={(event) => {
                    event.stopPropagation();
                    setMoreAnchor(event.currentTarget);
                  }}
                />
              </FlexRow>
            ) : compact && isExtensionFailure ? (
              <FlexRow gap={SPACING.micro} sx={overlayPillSx}>
                <EditorButton
                  size="small"
                  variant="text"
                  color="inherit"
                  startIcon={<ExtensionOutlinedIcon />}
                  onClick={(event) => {
                    event.stopPropagation();
                    openBrowserExtensionSettings();
                  }}
                >
                  {t("screens4_6.settings.sidebar.items.browserExtension")}
                </EditorButton>
              </FlexRow>
            ) : undefined
          }
        />
        {running && <MagicGenerationFill borderRadius={BORDER_RADIUS.md} />}
      </Box>
      {!compact && (
      <FlexColumn sx={{ minWidth: 0, px: SPACING.micro }}>
        <Text size="small" weight={500} truncate>
          {title}
        </Text>
        {item.status === "failed" && item.error ? (
          <FlexColumn gap={SPACING.micro} align="flex-start">
            <Tooltip title={item.error}>
              <Caption color="error" noWrap sx={{ maxWidth: "100%" }}>
                {isRejectedKeyError(item.error)
                  ? t("create_view.item.keyRejected")
                  : item.error}
              </Caption>
            </Tooltip>
            {isExtensionFailure && (
              <EditorButton
                size="small"
                variant="text"
                color="inherit"
                startIcon={<ExtensionOutlinedIcon />}
                onClick={openBrowserExtensionSettings}
              >
                {t("screens4_6.settings.sidebar.items.browserExtension")}
              </EditorButton>
            )}
          </FlexColumn>
        ) : (
          <Caption color="secondary" noWrap>
            {[item.model, new Date(item.createdAt).toLocaleString()]
              .filter(Boolean)
              .join(" · ")}
          </Caption>
        )}
      </FlexColumn>
      )}
      {!compact && (done || canRetake(item) || canUseFeedItem(item)) && (
        <FlexRow gap={SPACING.xs} align="center" sx={{ px: SPACING.micro }}>
          {canUseFeedItem(item) && (
            <EditorButton
              size="small"
              variant="outlined"
              color="inherit"
              density="compact"
              aria-label={t("simple_entry.take.useLabel", {
                title,
                defaultValue: `Use ${title}`
              })}
              onClick={() => actions.onUse(item)}
            >
              {t("simple_entry.modes.use")}
            </EditorButton>
          )}
          {done && canEditFeedItem(item) && (
            <EditorButton
              size="small"
              variant="outlined"
              color="inherit"
              density="compact"
              startIcon={<AccountTreeOutlinedIcon fontSize="inherit" />}
              aria-label={
                canOpenAsWorkflow(item)
                  ? t("create_view.item.openAsWorkflowLabel", { title })
                  : t("simple_entry.take.editLabel", {
                      title,
                      defaultValue: `Edit ${title}`
                    })
              }
              onClick={() => actions.onEdit(item)}
            >
              {t("simple_entry.modes.edit")}
            </EditorButton>
          )}
          {done && (
            <ToolbarIconButton
              icon={<DownloadOutlinedIcon fontSize="inherit" />}
              tooltip={t("create_view.item.download")}
              ariaLabel={t("create_view.item.downloadLabel", { title })}
              onClick={() => actions.onDownload(item)}
            />
          )}
          {canRetake(item) && (
            <ToolbarIconButton
              icon={<ReplayIcon fontSize="inherit" />}
              tooltip={t("create_view.item.retake")}
              ariaLabel={t("create_view.item.retakeLabel", { title })}
              onClick={() => actions.onRetake(item)}
            />
          )}
          {done && item.kind === "video" && (
            <ToolbarIconButton
              icon={<VideoLibraryOutlinedIcon fontSize="inherit" />}
              tooltip={t("create_view.item.sendToTimeline")}
              ariaLabel={t("create_view.item.sendToTimelineLabel", { title })}
              onClick={() => actions.onSendToTimeline(item)}
            />
          )}
          {done && (
            <ToolbarIconButton
              icon={<MoreHorizIcon fontSize="inherit" />}
              tooltip={t("create_view.item.more")}
              ariaLabel={t("create_view.item.moreLabel", { title })}
              onClick={(event) => setMoreAnchor(event.currentTarget)}
            />
          )}
        </FlexRow>
      )}
      {done && (
        <ContextMenu open={moreAnchor !== null} anchorEl={moreAnchor} onClose={closeMore}>
          {compact && [
            touch && canUseFeedItem(item) && (
              <MenuItemPrimitive
                key="use"
                label={t("simple_entry.modes.use")}
                onClick={runMore(() => actions.onUse(item))}
              />
            ),
            touch && canEditFeedItem(item) && (
              <MenuItemPrimitive
                key="edit"
                label={t("simple_entry.modes.edit")}
                onClick={runMore(() => actions.onEdit(item))}
              />
            ),
            <MenuItemPrimitive
              key="download"
              label={t("create_view.item.download")}
              onClick={runMore(() => actions.onDownload(item))}
            />,
            canRetake(item) && (
              <MenuItemPrimitive
                key="retake"
                label={t("create_view.item.retake")}
                onClick={runMore(() => actions.onRetake(item))}
              />
            ),
            item.kind === "video" && (
              <MenuItemPrimitive
                key="timeline"
                label={t("create_view.item.sendToTimeline")}
                onClick={runMore(() => actions.onSendToTimeline(item))}
              />
            )
          ]}
          {!audio && (
            <MenuItemPrimitive
              label={t("create_view.item.useAsReference")}
              onClick={runMore(() => actions.onUseAsReference(item))}
            />
          )}
          {(item.kind === "image" || item.kind === "video") &&
            FOLLOW_UPS[item.kind].map((mode) => (
              <MenuItemPrimitive
                key={mode}
                label={t(`create_view.item.startFrom.${mode}`)}
                onClick={runMore(() => actions.onStartFrom(item, mode))}
              />
            ))}
          {item.kind === "image" && (
            <MenuItemPrimitive
              label={t("create_view.item.openInSketch")}
              onClick={runMore(() => actions.onOpenInSketch(item))}
            />
          )}
          {item.prompt && (
            <MenuItemPrimitive
              label={t("create_view.item.reusePrompt")}
              onClick={runMore(() => actions.onReusePrompt(item))}
            />
          )}
        </ContextMenu>
      )}
    </FlexColumn>
  );
});

CreateGridItem.displayName = "CreateGridItem";

export default CreateGridItem;
