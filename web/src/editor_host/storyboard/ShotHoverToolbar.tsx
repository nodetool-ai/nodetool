/**
 * ShotHoverToolbar
 *
 * The compact hover actions on a shot card: up to two inline primary icons
 * (contextual render + edit) and one "Shot actions" ⋮ menu for everything else
 * (alternate render step, play, upload still, open as workflow, download,
 * duplicate, reorder, delete), with zero duplicates between inline and menu.
 *
 * On coarse pointers (touch), only the ⋮ trigger stays visible so cards stay
 * legible while every action stays reachable inside the menu.
 */

import React, { useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import AccountTreeOutlinedIcon from "@mui/icons-material/AccountTreeOutlined";
import ArrowBackIcon from "@mui/icons-material/ArrowBack";
import ArrowForwardIcon from "@mui/icons-material/ArrowForward";
import ContentCopyIcon from "@mui/icons-material/ContentCopy";
import DeleteOutlinedIcon from "@mui/icons-material/DeleteOutlined";
import DownloadIcon from "@mui/icons-material/Download";
import EditOutlinedIcon from "@mui/icons-material/EditOutlined";
import ImageOutlinedIcon from "@mui/icons-material/ImageOutlined";
import LastPageIcon from "@mui/icons-material/LastPage";
import MoreVertIcon from "@mui/icons-material/MoreVert";
import MovieOutlinedIcon from "@mui/icons-material/MovieOutlined";
import PlayArrowOutlinedIcon from "@mui/icons-material/PlayArrowOutlined";
import StopOutlinedIcon from "@mui/icons-material/StopOutlined";
import UploadOutlinedIcon from "@mui/icons-material/UploadOutlined";

import { useInStudio } from "../../studio/StudioContext";
import { SendToWorkflowMenu } from "../../components/workflows/SendToWorkflowMenu";
import {
  EditorMenu,
  FlexRow,
  FloatingToolbar,
  MenuItemPrimitive,
  ToolbarIconButton,
  MOTION,
  SPACING
} from "../../components/ui_primitives";
import type { WorkflowMediaItem } from "../../hooks/handlers/useGenerationToCanvas";

interface ShotHoverToolbarProps {
  /**
   * Renders the controls as a group inside a toolbar that is always on screen
   * (the fullscreen viewer's), without a surface of its own, rather than as a
   * card's hover row.
   */
  inline?: boolean;
  /** Opens the shot editor from the menu (used on coarse pointers). */
  onEditMenu?: () => void;
  /** Plays the storyboard slideshow starting from this shot. */
  onPlay?: () => void;
  /** Triggers file selection to upload a custom still. */
  onUploadStill?: () => void;
  /** Opens the shot's generation record as a workflow (only when available). */
  onOpenAsWorkflow?: () => void;
  /** Opens the still render dialog, where the model is picked. */
  onRenderStill?: () => void;
  /** Optional custom label for the still render menu item. */
  renderStillLabel?: string;
  /** Opens the clip render dialog, where the model is picked. */
  onRenderClip?: () => void;
  /** Optional custom label for the clip render menu item. */
  renderClipLabel?: string;
  /** Disables the clip render menu item independently (e.g., still required). */
  renderClipDisabled?: boolean;
  /** Disables render items while the shot is rendering. */
  renderDisabled?: boolean;
  /** Stops an in-flight render for this shot. */
  onStopGeneration?: () => void;
  /** Keeps the floating toolbar visible even without card hover (e.g. while rendering). */
  pinned?: boolean;
  /** Takes the previous shot's last frame as this shot's still. */
  useLastFrame?: { label: string; disabled: boolean; onSelect: () => void };
  /** Saves the still or clip. Omitted while there is nothing to save. */
  onDownload?: () => void;
  /** What the download saves, for the menu label: "still" or "clip". */
  downloadLabel?: string;
  /** The still and clip a workflow can take. Empty or omitted hides the item. */
  sendToWorkflowItems?: readonly WorkflowMediaItem[];
  onDuplicate?: () => void;
  /** Moves the shot one place within its scene. */
  move?: {
    earlierDisabled: boolean;
    laterDisabled: boolean;
    onEarlier: () => void;
    onLater: () => void;
  };
  onDelete?: () => void;
  /** The card's inline primary actions (hidden on coarse pointers). */
  children?: React.ReactNode;
}

/** Hidden until the card is hovered or focused; always on for touch. */
const rowSx = {
  position: "absolute",
  top: SPACING.xs,
  right: SPACING.xs,
  opacity: 0,
  transition: MOTION.opacity,
  ".shot-card:hover &": { opacity: 1 },
  "&:hover": { opacity: 1 },
  "&:focus-within": { opacity: 1 },
  // Touch devices cannot hover; keep the menu trigger reachable.
  "@media (pointer: coarse)": { opacity: 1 }
} as const;

/** A menu anchored to the row must not lose its anchor when the pointer leaves. */
const pinnedRowSx = { ...rowSx, opacity: 1 } as const;

/** On coarse pointers only the ⋮ menu stays visible on the card thumbnail. */
const coarseHiddenInlineSx = {
  "@media (pointer: coarse)": { display: "none" }
} as const;

const iconSx = { fontSize: "1em" } as const;

/** Selecting or opening the shot belongs to the card. These are their own actions. */
const swallowEvent = (event: React.SyntheticEvent): void => {
  event.stopPropagation();
};

export const ShotHoverToolbar: React.FC<ShotHoverToolbarProps> = ({
  inline,
  onEditMenu,
  onPlay,
  onUploadStill,
  onOpenAsWorkflow,
  onRenderStill,
  renderStillLabel,
  onRenderClip,
  renderClipLabel,
  renderClipDisabled,
  renderDisabled,
  onStopGeneration,
  pinned,
  useLastFrame,
  onDownload,
  downloadLabel,
  sendToWorkflowItems,
  onDuplicate,
  move,
  onDelete,
  children
}) => {
  const { t } = useTranslation();
  const inStudio = useInStudio();
  const [moreButton, setMoreButton] = useState<HTMLButtonElement | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [sendOpen, setSendOpen] = useState(false);

  const openMenu = useCallback(() => setMenuOpen(true), []);
  const closeMenu = useCallback(() => setMenuOpen(false), []);
  const closeSend = useCallback(() => setSendOpen(false), []);
  const runAndClose = (action: () => void) => () => {
    setMenuOpen(false);
    action();
  };
  const openSend = useCallback(() => {
    setMenuOpen(false);
    setSendOpen(true);
  }, []);

  const sendItems =
    !inStudio && sendToWorkflowItems?.length ? sendToWorkflowItems : null;
  const workflowAction = !inStudio ? onOpenAsWorkflow : undefined;
  const hasPrimary = Boolean(
    onEditMenu ||
      onPlay ||
      onStopGeneration ||
      onRenderStill ||
      onRenderClip ||
      onUploadStill ||
      useLastFrame
  );
  const hasMediaOrWorkflow = Boolean(
    onDownload || workflowAction || sendItems
  );
  const hasMenu = Boolean(
    hasPrimary || hasMediaOrWorkflow || onDuplicate || move || onDelete
  );
  // A row with nothing in it would still catch the eye as a scrim on hover.
  if (!children && !hasMenu) {
    return null;
  }
  const what =
    downloadLabel === "clip"
      ? t("screens4_17.storyboard.shotHoverToolbar.media.clip")
      : t("screens4_17.storyboard.shotHoverToolbar.media.still");
  const rowProps = {
    onClick: swallowEvent,
    onDoubleClick: swallowEvent,
    onKeyDown: swallowEvent,
    "data-testid": "shot-hover-toolbar"
  };
  const content = (
    <>
      {children &&
        (inline ? (
          children
        ) : (
          <FlexRow
            align="center"
            gap={SPACING.micro}
            sx={coarseHiddenInlineSx}
            data-testid="shot-hover-inline-actions"
          >
            {children}
          </FlexRow>
        ))}
      {hasMenu && (
        <ToolbarIconButton
          ref={setMoreButton}
          icon={<MoreVertIcon sx={iconSx} />}
          tooltip={t("screens4_17.storyboard.shotHoverToolbar.actions")}
          ariaLabel={t("screens4_17.storyboard.shotHoverToolbar.actions")}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          onClick={openMenu}
        />
      )}
      <EditorMenu
        anchorEl={moreButton}
        open={menuOpen}
        onClose={closeMenu}
        anchorOrigin={{ vertical: "bottom", horizontal: "right" }}
        transformOrigin={{ vertical: "top", horizontal: "right" }}
        slotProps={{
          list: {
            "aria-label": t("screens4_17.storyboard.shotHoverToolbar.actions")
          }
        }}
      >
        {onEditMenu && (
          <MenuItemPrimitive
            label={t("screens4_17.storyboard.shotHoverToolbar.editShot", {
              defaultValue: "Edit shot"
            })}
            icon={<EditOutlinedIcon fontSize="small" />}
            onClick={runAndClose(onEditMenu)}
          />
        )}
        {onPlay && (
          <MenuItemPrimitive
            label={t("screens4_17.storyboard.shotHoverToolbar.play", {
              defaultValue: "Play"
            })}
            icon={<PlayArrowOutlinedIcon fontSize="small" />}
            onClick={runAndClose(onPlay)}
          />
        )}
        {onStopGeneration && (
          <MenuItemPrimitive
            color="error"
            label={t("screens4_17.storyboard.shotHoverToolbar.stopGeneration", {
              defaultValue: "Stop generation"
            })}
            icon={<StopOutlinedIcon fontSize="small" />}
            onClick={runAndClose(onStopGeneration)}
          />
        )}
        {onRenderStill && (
          <MenuItemPrimitive
            label={
              renderStillLabel ??
              t("screens4_17.storyboard.shotHoverToolbar.renderStill")
            }
            icon={<ImageOutlinedIcon fontSize="small" />}
            disabled={renderDisabled}
            onClick={runAndClose(onRenderStill)}
          />
        )}
        {onRenderClip && (
          <MenuItemPrimitive
            label={
              renderClipLabel ??
              t("screens4_17.storyboard.shotHoverToolbar.renderClip")
            }
            icon={<MovieOutlinedIcon fontSize="small" />}
            disabled={renderDisabled || renderClipDisabled}
            onClick={runAndClose(onRenderClip)}
          />
        )}
        {onUploadStill && (
          <MenuItemPrimitive
            label={t("screens4_17.storyboard.shotHoverToolbar.uploadStill", {
              defaultValue: "Upload still"
            })}
            icon={<UploadOutlinedIcon fontSize="small" />}
            disabled={renderDisabled}
            onClick={runAndClose(onUploadStill)}
          />
        )}
        {useLastFrame && (
          <MenuItemPrimitive
            label={useLastFrame.label}
            icon={<LastPageIcon fontSize="small" />}
            disabled={useLastFrame.disabled}
            onClick={runAndClose(useLastFrame.onSelect)}
          />
        )}
        {onDownload && (
          <MenuItemPrimitive
            dividerBefore={hasPrimary}
            label={t("screens4_17.storyboard.shotHoverToolbar.download", {
              media: what
            })}
            icon={<DownloadIcon fontSize="small" />}
            onClick={runAndClose(onDownload)}
          />
        )}
        {workflowAction && (
          <MenuItemPrimitive
            dividerBefore={hasPrimary && !onDownload}
            label={t(
              "screens4_17.storyboard.shotHoverToolbar.openAsWorkflow",
              { defaultValue: "Open as workflow" }
            )}
            icon={<AccountTreeOutlinedIcon fontSize="small" />}
            onClick={runAndClose(workflowAction)}
          />
        )}
        {sendItems && (
          <MenuItemPrimitive
            dividerBefore={hasPrimary && !onDownload && !workflowAction}
            label={t("screens4_17.storyboard.shotHoverToolbar.sendToWorkflow")}
            icon={<AccountTreeOutlinedIcon fontSize="small" />}
            onClick={openSend}
          />
        )}
        {onDuplicate && (
          <MenuItemPrimitive
            dividerBefore={hasPrimary && !hasMediaOrWorkflow}
            label={t("screens4_17.storyboard.shotHoverToolbar.duplicateShot")}
            icon={<ContentCopyIcon fontSize="small" />}
            onClick={runAndClose(onDuplicate)}
          />
        )}
        {move && (
          <MenuItemPrimitive
            dividerBefore={
              (hasPrimary || hasMediaOrWorkflow) && !onDuplicate
            }
            label={t("screens4_17.storyboard.shotHoverToolbar.moveEarlier")}
            icon={<ArrowBackIcon fontSize="small" />}
            disabled={move.earlierDisabled}
            onClick={runAndClose(move.onEarlier)}
          />
        )}
        {move && (
          <MenuItemPrimitive
            label={t("screens4_17.storyboard.shotHoverToolbar.moveLater")}
            icon={<ArrowForwardIcon fontSize="small" />}
            disabled={move.laterDisabled}
            onClick={runAndClose(move.onLater)}
          />
        )}
        {onDelete && (
          <MenuItemPrimitive
            color="error"
            dividerBefore={Boolean(
              hasPrimary || hasMediaOrWorkflow || onDuplicate || move
            )}
            label={t("screens4_17.storyboard.shotHoverToolbar.deleteShot")}
            icon={<DeleteOutlinedIcon fontSize="small" />}
            onClick={runAndClose(onDelete)}
          />
        )}
      </EditorMenu>
      {sendOpen && sendItems && (
        <SendToWorkflowMenu
          items={sendItems}
          anchorEl={moreButton}
          onClose={closeSend}
        />
      )}
    </>
  );
  // The viewer's toolbar is the surface; a second one inside it would read as
  // a separate bar.
  return inline ? (
    <FlexRow
      {...rowProps}
      role="group"
      aria-label={t("screens4_17.storyboard.shotHoverToolbar.actions")}
      align="center"
      gap={SPACING.xs}
      sx={{ flexShrink: 0 }}
    >
      {content}
    </FlexRow>
  ) : (
    <FloatingToolbar
      {...rowProps}
      sx={menuOpen || sendOpen || pinned ? pinnedRowSx : rowSx}
    >
      {content}
    </FloatingToolbar>
  );
};

export default ShotHoverToolbar;
