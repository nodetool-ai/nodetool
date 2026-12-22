/**
 * SceneClipBracket
 *
 * One shot cell's share of the bracket under a run of shots that render as one
 * scene clip. The storyboard grid and the canvas row both lay these out under
 * their cards: the run's ends are capped and carry the handles, the first cell
 * names the run, and every cell but the last asks how its shot leads into the
 * next. Where the grid wraps, the line runs past the card without a cap and
 * says it continues.
 *
 * Presentational: state comes in as props and every change goes out through a
 * callback.
 */

import React, { memo, useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import MoreHorizIcon from "@mui/icons-material/MoreHoriz";
import PlayArrowIcon from "@mui/icons-material/PlayArrow";
import StopIcon from "@mui/icons-material/Stop";
import LinkOutlinedIcon from "@mui/icons-material/LinkOutlined";

import {
  BORDER_RADIUS,
  Box,
  Caption,
  EditorButton,
  EditorMenu,
  FlexColumn,
  FlexRow,
  MenuItemPrimitive,
  MOTION,
  SPACING,
  SPACING_PX,
  TextInput,
  ToolbarIconButton,
  Z_INDEX,
  reducedMotion
} from "../ui_primitives";
import type { SceneClipEdge } from "./sceneClipRunEdits";

export type SceneClipBracketStatus =
  "automatic" | "planned" | "rendering" | "rendered" | "broken";

export interface SceneClipBracketAction {
  key: string;
  label: string;
  onSelect: () => void;
}

export interface SceneClipBracketProps {
  groupId: string;
  status: SceneClipBracketStatus;
  statusLabel: string;
  /** `3 shots · 9s` for the run. */
  lengthLabel: string;
  /** This cell's shot number within its scene. */
  shotNumber: number;
  first: boolean;
  last: boolean;
  /** The row above holds the start of this run. */
  continuedBefore?: boolean;
  /** The row below holds the rest of this run. */
  continuedAfter?: boolean;
  /** How far the line reaches into the gap beside the card, in px. */
  overhang: number;
  /** Share of this cell's window already played, or null when idle. */
  progress: number | null;
  playing: boolean;
  /** This shot's window is the one playing. */
  current: boolean;
  /** How this shot leads into the next one (`end_state`). */
  transition: string;
  readOnly?: boolean;
  actions: readonly SceneClipBracketAction[];
  onTransitionChange: (value: string) => void;
  onResizeStart: (edge: SceneClipEdge, event: React.PointerEvent) => void;
  onResizeStep: (edge: SceneClipEdge, delta: number) => void;
  /** Present once the run has a clip. */
  onTogglePlay?: () => void;
  onOpenClip?: () => void;
}

/** The height every cell of a bracketed row reserves. */
export const SCENE_CLIP_BRACKET_HEIGHT = 80;

const TRACK_HEIGHT = 12;

const STATUS_COLOR: Record<SceneClipBracketStatus, string> = {
  automatic: "text.secondary",
  planned: "text.primary",
  rendering: "info.main",
  rendered: "primary.main",
  broken: "error.main"
};

const handleSx = {
  position: "absolute",
  top: 0,
  width: SPACING_PX.lg,
  height: TRACK_HEIGHT + SPACING_PX.sm,
  p: 0,
  border: 1,
  borderColor: "divider",
  borderRadius: BORDER_RADIUS.xs,
  bgcolor: "background.paper",
  cursor: "ew-resize",
  touchAction: "none",
  zIndex: Z_INDEX.raised,
  "&:hover": { borderColor: "primary.main" },
  "&:focus-visible": {
    outline: "2px solid",
    outlineColor: "primary.main"
  }
} as const;

// Quiet until hovered, focused or filled. The doubled `&` outranks the input
// theme's own background and placeholder rules.
const transitionSx = {
  "&& .MuiInputBase-root": { bgcolor: "transparent" },
  "&& .MuiOutlinedInput-notchedOutline": { borderColor: "transparent" },
  "&& input": {
    typography: "caption",
    textAlign: "right",
    textOverflow: "ellipsis"
  },
  "&& input::placeholder": {
    opacity: 0,
    transition: MOTION.opacity,
    ...reducedMotion({ transition: MOTION.none })
  },
  "&&:hover input::placeholder, && .Mui-focused input::placeholder": {
    opacity: 0.6
  },
  "&&:hover .MuiOutlinedInput-notchedOutline": { borderColor: "divider" },
  "&& .Mui-focused .MuiOutlinedInput-notchedOutline": {
    borderColor: "primary.main"
  },
  "@media (pointer: coarse)": { "&& input::placeholder": { opacity: 0.6 } }
} as const;

const Transition = ({
  value,
  shotNumber,
  onChange
}: {
  value: string;
  shotNumber: number;
  onChange: (value: string) => void;
}): React.ReactElement => {
  const { t } = useTranslation();
  const [draft, setDraft] = useState<string | null>(null);
  const commit = (): void => {
    if (draft !== null && draft !== value) {
      onChange(draft);
    }
    setDraft(null);
  };
  return (
    <TextInput
      compact
      size="small"
      hideLabel
      label={t("sceneClipBracket.leadsToLabel", { number: shotNumber })}
      placeholder={t("sceneClipBracket.leadsTo")}
      value={draft ?? value}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === "Enter") {
          commit();
        } else if (event.key === "Escape") {
          setDraft(null);
        }
      }}
      sx={transitionSx}
    />
  );
};

const stop = (event: React.SyntheticEvent): void => event.stopPropagation();

const SceneClipBracketInner: React.FC<SceneClipBracketProps> = ({
  groupId,
  status,
  statusLabel,
  lengthLabel,
  shotNumber,
  first,
  last,
  continuedBefore,
  continuedAfter,
  overhang,
  progress,
  playing,
  current,
  transition,
  readOnly,
  actions,
  onTransitionChange,
  onResizeStart,
  onResizeStep,
  onTogglePlay,
  onOpenClip
}) => {
  const { t } = useTranslation();
  const [menuAnchor, setMenuAnchor] = useState<HTMLElement | null>(null);
  const color = STATUS_COLOR[status];
  const named = first || Boolean(continuedBefore);
  const label = t("sceneClipBracket.label", {
    length: lengthLabel,
    status: statusLabel
  });

  const handle = (edge: SceneClipEdge): React.ReactElement => (
    <Box
      component="button"
      type="button"
      className="nodrag nopan"
      data-bracket-handle={`${edge}:${groupId}`}
      aria-label={t(
        edge === "start"
          ? "sceneClipBracket.startHandle"
          : "sceneClipBracket.endHandle"
      )}
      onPointerDown={(event: React.PointerEvent) => {
        event.preventDefault();
        event.stopPropagation();
        onResizeStart(edge, event);
      }}
      onKeyDown={(event: React.KeyboardEvent) => {
        if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
          event.preventDefault();
          event.stopPropagation();
          onResizeStep(edge, event.key === "ArrowLeft" ? -1 : 1);
        }
      }}
      onClick={stop}
      sx={{ ...handleSx, [edge === "start" ? "left" : "right"]: 0 }}
    />
  );

  const trackStyle = {
    position: "absolute",
    top: 0,
    bottom: 0,
    left: first ? 0 : -overhang,
    right: last ? 0 : -overhang,
    borderBottom: "2px solid",
    borderBottomStyle: status === "automatic" ? "dashed" : "solid",
    borderLeft: first ? "2px solid" : 0,
    borderRight: last ? "2px solid" : 0,
    borderColor: color,
    borderBottomLeftRadius: first ? BORDER_RADIUS.sm : 0,
    borderBottomRightRadius: last ? BORDER_RADIUS.sm : 0,
    boxSizing: "border-box"
  } as const;

  return (
    <FlexColumn
      className="scene-clip-bracket nodrag nopan"
      data-testid="scene-clip-bracket"
      data-status={status}
      role="group"
      aria-label={label}
      onClick={stop}
      onDoubleClick={stop}
      sx={{ height: SCENE_CLIP_BRACKET_HEIGHT, pt: SPACING.xs, minWidth: 0 }}
    >
      <Box sx={{ position: "relative", height: TRACK_HEIGHT, flexShrink: 0 }}>
        <Box sx={trackStyle} />
        {progress !== null && progress > 0 && (
          <Box
            data-testid="scene-clip-progress"
            sx={{
              position: "absolute",
              left: first ? 0 : -overhang,
              bottom: 0,
              height: SPACING_PX.xs,
              width: `calc((100% + ${(first ? 0 : overhang) + (last ? 0 : overhang)}px) * ${progress})`,
              bgcolor: "primary.main"
            }}
          />
        )}
        {onOpenClip && (
          <Box
            component="button"
            type="button"
            aria-label={t("sceneClipBracket.openClip", { number: shotNumber })}
            onClick={(event: React.MouseEvent) => {
              event.stopPropagation();
              onOpenClip();
            }}
            sx={{
              position: "absolute",
              inset: 0,
              p: 0,
              border: 0,
              bgcolor: current ? "action.selected" : "transparent",
              cursor: "pointer",
              "&:hover": { bgcolor: "action.hover" },
              "&:focus-visible": {
                outline: "2px solid",
                outlineColor: "primary.main"
              }
            }}
          />
        )}
        {!readOnly && first && handle("start")}
        {!readOnly && last && handle("end")}
        {continuedBefore && (
          <Caption
            aria-label={t("sceneClipBracket.label", {
              length: lengthLabel,
              status: statusLabel
            })}
            sx={{ position: "absolute", left: -overhang, top: 0, color }}
          >
            …
          </Caption>
        )}
        {continuedAfter && (
          <Caption
            aria-hidden
            sx={{ position: "absolute", right: -overhang, top: 0, color }}
          >
            …
          </Caption>
        )}
      </Box>
      <FlexRow
        align="center"
        gap={SPACING.xs}
        sx={{ height: SPACING_PX.xxxl, flexShrink: 0, minWidth: 0 }}
      >
        {named && (
          <>
            {onTogglePlay && (
              <ToolbarIconButton
                size="small"
                nodrag
                icon={playing ? <StopIcon /> : <PlayArrowIcon />}
                tooltip={t(
                  playing ? "sceneClipBracket.stop" : "sceneClipBracket.play"
                )}
                onClick={onTogglePlay}
              />
            )}
            <Caption
              data-testid="scene-clip-bracket-label"
              sx={{ color, whiteSpace: "nowrap" }}
            >
              {`${lengthLabel} · ${statusLabel}`}
            </Caption>
            <ToolbarIconButton
              size="small"
              nodrag
              icon={<MoreHorizIcon />}
              tooltip={t("sceneClipBracket.menu")}
              aria-haspopup="menu"
              onClick={(event) => {
                event.stopPropagation();
                setMenuAnchor(event.currentTarget);
              }}
            />
            <EditorMenu
              open={menuAnchor !== null}
              anchorEl={menuAnchor}
              onClose={() => setMenuAnchor(null)}
            >
              {actions.map((action) => (
                <MenuItemPrimitive
                  key={action.key}
                  label={action.label}
                  onClick={() => {
                    setMenuAnchor(null);
                    action.onSelect();
                  }}
                />
              ))}
            </EditorMenu>
          </>
        )}
      </FlexRow>
      {!last && !readOnly && (
        <Box sx={{ mr: -overhang / SPACING_PX.md, minWidth: 0 }}>
          <Transition
            value={transition}
            shotNumber={shotNumber}
            onChange={onTransitionChange}
          />
        </Box>
      )}
    </FlexColumn>
  );
};

export const SceneClipBracket = memo(SceneClipBracketInner);
SceneClipBracket.displayName = "SceneClipBracket";

/** Under a lone shot whose neighbor could render with it. */
export const SceneClipGroupHint = ({
  onGroup
}: {
  onGroup: () => void;
}): React.ReactElement => {
  const { t } = useTranslation();
  const handleClick = useCallback(
    (event: React.MouseEvent) => {
      event.stopPropagation();
      onGroup();
    },
    [onGroup]
  );
  return (
    <FlexRow
      className="scene-clip-group-hint nodrag nopan"
      justify="flex-end"
      onDoubleClick={stop}
      sx={{ height: SCENE_CLIP_BRACKET_HEIGHT, alignItems: "flex-start" }}
    >
      <EditorButton
        size="small"
        variant="text"
        startIcon={<LinkOutlinedIcon />}
        onClick={handleClick}
        sx={{
          opacity: 0,
          transition: MOTION.opacity,
          ...reducedMotion({ transition: MOTION.none }),
          "&:focus-visible": { opacity: 1 },
          ".scene-clip-group-hint:hover &": { opacity: 1 },
          "@media (pointer: coarse)": { opacity: 1 }
        }}
      >
        {t("sceneClipBracket.group")}
      </EditorButton>
    </FlexRow>
  );
};
