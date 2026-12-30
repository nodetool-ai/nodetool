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
 * A rendered run is a player: the line becomes a seek bar over all its shots,
 * with a play button and the time under its first card.
 *
 * Presentational: state comes in as props and every change goes out through a
 * callback.
 */

import React, { memo, useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import MoreHorizIcon from "@mui/icons-material/MoreHoriz";
import PlayArrowIcon from "@mui/icons-material/PlayArrow";
import PauseIcon from "@mui/icons-material/Pause";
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
} from "../../components/ui_primitives";
import type { SceneClipEdge } from "./sceneClipRunEdits";

export type SceneClipBracketStatus =
  "automatic" | "planned" | "rendering" | "rendered" | "broken";

export interface SceneClipBracketAction {
  key: string;
  label: string;
  onSelect: () => void;
}

/** The transport of a rendered run, as one cell sees it. */
export interface SceneClipBracketPlayer {
  /** This shot's window in the clip. */
  startSeconds: number;
  endSeconds: number;
  totalSeconds: number;
  atSeconds: number;
  playing: boolean;
  /** The playhead is in this shot's window. */
  current: boolean;
  onToggle: () => void;
  onSeek: (seconds: number) => void;
  openLabel: string;
  onOpen: () => void;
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
  /** Present once the run has a clip. */
  player?: SceneClipBracketPlayer;
  /** How this shot leads into the next one (`end_state`). */
  transition: string;
  readOnly?: boolean;
  actions: readonly SceneClipBracketAction[];
  onTransitionChange: (value: string) => void;
  onResizeStart: (edge: SceneClipEdge, event: React.PointerEvent) => void;
  onResizeStep: (edge: SceneClipEdge, delta: number) => void;
}

/** The height every cell of a bracketed row reserves. */
export const SCENE_CLIP_BRACKET_HEIGHT = 80;

const TRACK_HEIGHT = SPACING_PX.lg;
const PLAYER_HEIGHT = SPACING_PX.xl;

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

const clock = (seconds: number): string =>
  `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;

/** The clip time under the pointer, which may be over another shot's cell. */
const secondsUnder = (
  event: React.PointerEvent<HTMLElement>,
  groupId: string
): number => {
  const over = document
    .elementFromPoint(event.clientX, event.clientY)
    ?.closest<HTMLElement>("[data-seek-group]");
  const rail =
    over?.dataset.seekGroup === groupId ? over : event.currentTarget;
  const box = rail.getBoundingClientRect();
  const share = box.width > 0 ? (event.clientX - box.left) / box.width : 0;
  const start = Number(rail.dataset.seekStart);
  const end = Number(rail.dataset.seekEnd);
  return start + Math.max(0, Math.min(1, share)) * (end - start);
};

const SEEK_STEP_SECONDS = 1;

/** One cell's share of the seek bar. The first cell takes the keyboard. */
const SeekRail = ({
  groupId,
  player,
  first,
  last,
  overhang
}: {
  groupId: string;
  player: SceneClipBracketPlayer;
  first: boolean;
  last: boolean;
  overhang: number;
}): React.ReactElement => {
  const { t } = useTranslation();
  const { startSeconds, endSeconds, totalSeconds, atSeconds } = player;
  const played = Math.max(
    0,
    Math.min(1, (atSeconds - startSeconds) / (endSeconds - startSeconds || 1))
  );
  const seek = (event: React.PointerEvent<HTMLElement>): void =>
    player.onSeek(secondsUnder(event, groupId));
  const slider = first
    ? {
        role: "slider",
        tabIndex: 0,
        "aria-label": t("sceneClipBracket.seek"),
        "aria-valuemin": 0,
        "aria-valuemax": Math.round(totalSeconds),
        "aria-valuenow": Math.round(atSeconds),
        "aria-valuetext": `${clock(atSeconds)} / ${clock(totalSeconds)}`,
        onKeyDown: (event: React.KeyboardEvent) => {
          if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
            event.preventDefault();
            event.stopPropagation();
            player.onSeek(
              atSeconds +
                (event.key === "ArrowLeft"
                  ? -SEEK_STEP_SECONDS
                  : SEEK_STEP_SECONDS)
            );
          }
        }
      }
    : {};
  return (
    <Box
      data-testid="scene-clip-seek"
      data-seek-group={groupId}
      data-seek-start={startSeconds}
      data-seek-end={endSeconds}
      {...slider}
      onPointerDown={(event: React.PointerEvent<HTMLElement>) => {
        event.stopPropagation();
        event.currentTarget.setPointerCapture?.(event.pointerId);
        seek(event);
      }}
      onPointerMove={(event: React.PointerEvent<HTMLElement>) => {
        if (event.buttons === 1) {
          seek(event);
        }
      }}
      sx={{
        position: "absolute",
        top: 0,
        bottom: 0,
        left: first ? 0 : -overhang,
        right: last ? 0 : -overhang,
        display: "flex",
        alignItems: "center",
        cursor: "pointer",
        touchAction: "none",
        "&:focus-visible": {
          outline: "2px solid",
          outlineColor: "primary.main",
          borderRadius: BORDER_RADIUS.sm
        }
      }}
    >
      <Box
        sx={{
          position: "relative",
          width: "100%",
          height: SPACING_PX.sm,
          bgcolor: "action.disabled",
          // A gap marks where the next shot starts.
          borderLeft: first ? 0 : "2px solid",
          borderColor: "background.default",
          borderTopLeftRadius: first ? BORDER_RADIUS.sm : 0,
          borderBottomLeftRadius: first ? BORDER_RADIUS.sm : 0,
          borderTopRightRadius: last ? BORDER_RADIUS.sm : 0,
          borderBottomRightRadius: last ? BORDER_RADIUS.sm : 0
        }}
      >
        <Box
          data-testid="scene-clip-progress"
          sx={{
            height: "100%",
            width: `${played * 100}%`,
            bgcolor: "primary.main",
            borderRadius: "inherit"
          }}
        />
        {player.current && (
          <Box
            data-testid="scene-clip-playhead"
            sx={{
              position: "absolute",
              top: "50%",
              left: `${played * 100}%`,
              width: SPACING_PX.lg,
              height: SPACING_PX.lg,
              // The playhead stays inside the bar at both ends.
              transform: `translate(${first && last ? -100 * played : first ? -50 * played : last ? -50 - 50 * played : -50}%, -50%)`,
              borderRadius: BORDER_RADIUS.circle,
              bgcolor: "primary.main",
              border: "2px solid",
              borderColor: "background.paper",
              boxSizing: "border-box",
              zIndex: Z_INDEX.raised,
              pointerEvents: "none"
            }}
          />
        )}
      </Box>
    </Box>
  );
};

/** Both names share one grid cell, so the button keeps its width. */
const PlayLabel = ({ playing }: { playing: boolean }): React.ReactElement => {
  const { t } = useTranslation();
  return (
    <Box component="span" sx={{ display: "grid", whiteSpace: "nowrap" }}>
      {(["play", "pause"] as const).map((name) => (
        <Box
          key={name}
          component="span"
          sx={{
            gridArea: "1 / 1",
            visibility: (name === "pause") === playing ? "visible" : "hidden"
          }}
        >
          {t(`sceneClipBracket.${name}`)}
        </Box>
      ))}
    </Box>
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
  player,
  transition,
  readOnly,
  actions,
  onTransitionChange,
  onResizeStart,
  onResizeStep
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
      <Box
        sx={{
          position: "relative",
          height: player ? PLAYER_HEIGHT : TRACK_HEIGHT,
          flexShrink: 0
        }}
      >
        {player ? (
          // No resize handles here: they read as a second playhead. The menu
          // has the same actions.
          <SeekRail
            groupId={groupId}
            player={player}
            first={first}
            last={last}
            overhang={overhang}
          />
        ) : (
          <>
            <Box sx={trackStyle} />
            {!readOnly && first && handle("start")}
            {!readOnly && last && handle("end")}
          </>
        )}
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
        gap={SPACING.sm}
        sx={{ height: SPACING_PX.xxxl, flexShrink: 0, minWidth: 0 }}
      >
        {named &&
          (player ? (
            <>
              <EditorButton
                size="small"
                variant="contained"
                startIcon={player.playing ? <PauseIcon /> : <PlayArrowIcon />}
                onClick={player.onToggle}
                sx={{ flexShrink: 0 }}
              >
                <PlayLabel playing={player.playing} />
              </EditorButton>
              <Caption
                data-testid="scene-clip-time"
                sx={{ whiteSpace: "nowrap", fontVariantNumeric: "tabular-nums" }}
              >
                {`${clock(player.atSeconds)} / ${clock(player.totalSeconds)}`}
              </Caption>
            </>
          ) : (
            <Caption
              data-testid="scene-clip-bracket-label"
              sx={{ color, whiteSpace: "nowrap" }}
            >
              {`${lengthLabel} · ${statusLabel}`}
            </Caption>
          ))}
        {/* A rendered run has its transport on the left and the rest right. */}
        {(player ? last : named) && (
          <>
            {player && (
              <EditorButton
                size="small"
                variant="outlined"
                onClick={player.onOpen}
                sx={{ ml: "auto", flexShrink: 0 }}
              >
                {player.openLabel}
              </EditorButton>
            )}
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
