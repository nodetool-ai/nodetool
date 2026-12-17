/** @jsxImportSource @emotion/react */
/**
 * ToolToggle — compact editing toolbar for the timeline tracks region (T6).
 *
 * Left group: Select, Cut (blade), Hand, More tools ▾ (ripple, roll, slip,
 * slide, rate stretch, track select, zoom, plus Ripple mode), Snap,
 * Overwrite ▾ drop mode dropdown, View ▾ (Linked, Follow, Automation, Bars,
 * Script), and the musical grid division selector (only in bars mode).
 */
import React, { memo, useCallback, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { css } from "@emotion/react";
import { useTheme } from "@mui/material/styles";
import type { Theme } from "@mui/material/styles";
import ArrowDropDownIcon from "@mui/icons-material/ArrowDropDown";
import ContentCutOutlinedIcon from "@mui/icons-material/ContentCutOutlined";
import SwapHorizOutlinedIcon from "@mui/icons-material/SwapHorizOutlined";
import LayersOutlinedIcon from "@mui/icons-material/LayersOutlined";
import KeyboardTabOutlinedIcon from "@mui/icons-material/KeyboardTabOutlined";
import FlipToFrontOutlinedIcon from "@mui/icons-material/FlipToFrontOutlined";
import LinkOutlinedIcon from "@mui/icons-material/LinkOutlined";
import LinkOffOutlinedIcon from "@mui/icons-material/LinkOffOutlined";
import GridGoldenratioOutlinedIcon from "@mui/icons-material/GridGoldenratioOutlined";
import StraightenOutlinedIcon from "@mui/icons-material/StraightenOutlined";
import MyLocationOutlinedIcon from "@mui/icons-material/MyLocationOutlined";
import VisibilityOutlinedIcon from "@mui/icons-material/VisibilityOutlined";
import SubtitlesOutlinedIcon from "@mui/icons-material/SubtitlesOutlined";
import TuneOutlinedIcon from "@mui/icons-material/TuneOutlined";
import BuildOutlinedIcon from "@mui/icons-material/BuildOutlined";
import type { DropMode, TempoGridDivision } from "@nodetool-ai/timeline";

import { useTimelineStore } from "../../stores/timeline/TimelineStore";
import { useHasScript } from "../../hooks/timeline/useHasScript";
import {
  ContextMenu,
  FlexRow,
  MenuItemPrimitive,
  SelectField,
  ToolbarDivider,
  Tooltip,
  MOTION,
  CONTROL,
  ICON_SIZE,
  FONT_WEIGHT,
  SPACING,
  TYPOGRAPHY,
  getSpacingPx
} from "../ui_primitives";
import { useTimelineUIStore } from "../../stores/timeline/TimelineUIStore";
import type { TimelineTool } from "../../stores/timeline/TimelineUIStore";
import { useSettingsStore } from "../../stores/SettingsStore";
import { GRID_DIVISION_OPTIONS } from "./Tracks/tempoGrid";
import { formatActionShortcut } from "./timelineKeymap";
import type { TimelineAction } from "./timelineKeymap";

/** Custom pointer cursor — monoline, 1.6px stroke. */
const PointerIcon: React.FC = () => (
  <svg
    viewBox="0 0 24 24"
    width="1em"
    height="1em"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.6"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden
  >
    <path d="M5 3.5 5 19.5 9.2 15.2 11.7 21 14.5 19.8 12 14.2 18 14.2 Z" />
  </svg>
);

/** A monoline tool glyph drawn on the 24px grid PointerIcon uses. */
const ToolGlyph: React.FC<{ d: string }> = ({ d }) => (
  <svg
    viewBox="0 0 24 24"
    width="1em"
    height="1em"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.6"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden
  >
    <path d={d} />
  </svg>
);

/** Glyphs after Premiere's: a bar with the direction each edit moves. */
const TRACK_SELECT_GLYPH = "M5 5 V19 M9 12 H20 M16 8 L20 12 L16 16 M9 7 H14 M9 17 H14";
const RIPPLE_GLYPH = "M8 5 V19 M8 5 H5 M8 19 H5 M11 12 H20 M16 8 L20 12 L16 16";
const ROLL_GLYPH = "M12 4 V20 M3 12 H21 M6 9 L3 12 L6 15 M18 9 L21 12 L18 15";
const RATE_STRETCH_GLYPH =
  "M3 6 V18 M21 6 V18 M6 12 H18 M9 9 L6 12 L9 15 M15 9 L18 12 L15 15";
const SLIP_GLYPH =
  "M3 7 H21 V17 H3 Z M8 12 H16 M10 10 L8 12 L10 14 M14 10 L16 12 L14 14";
const TRACK_SELECT_BACKWARD_GLYPH =
  "M19 5 V19 M15 12 H4 M8 8 L4 12 L8 16 M15 7 H10 M15 17 H10";
const SLIDE_GLYPH =
  "M3 7 V17 M21 7 V17 M8 8 H16 V16 H8 Z M5 12 H8 M16 12 H19";
const HAND_GLYPH =
  "M8 13 V6.5 a1.5 1.5 0 0 1 3 0 V12 M11 11 V5 a1.5 1.5 0 0 1 3 0 V12 M14 11.5 V6.5 a1.5 1.5 0 0 1 3 0 V14 a6 6 0 0 1 -6 6 h-1 a6 6 0 0 1 -5 -2.7 L3.5 14 a1.5 1.5 0 0 1 2.4 -1.8 L8 14";
const ZOOM_GLYPH = "M10.5 4 a6.5 6.5 0 1 0 0.01 0 Z M15.2 15.2 L20 20 M8 10.5 H13 M10.5 8 V13";

interface SecondaryToolDef {
  readonly tool: TimelineTool;
  readonly action: TimelineAction;
  readonly key: string;
  readonly fallbackLabel: string;
  readonly glyph: string;
}

const SECONDARY_TOOLS: readonly SecondaryToolDef[] = [
  {
    tool: "ripple",
    action: "rippleTool",
    key: "ripple",
    fallbackLabel: "Ripple edit",
    glyph: RIPPLE_GLYPH
  },
  {
    tool: "roll",
    action: "rollTool",
    key: "roll",
    fallbackLabel: "Rolling edit",
    glyph: ROLL_GLYPH
  },
  {
    tool: "slip",
    action: "slipTool",
    key: "slip",
    fallbackLabel: "Slip",
    glyph: SLIP_GLYPH
  },
  {
    tool: "slide",
    action: "slideTool",
    key: "slide",
    fallbackLabel: "Slide",
    glyph: SLIDE_GLYPH
  },
  {
    tool: "rateStretch",
    action: "rateStretchTool",
    key: "rateStretch",
    fallbackLabel: "Rate stretch",
    glyph: RATE_STRETCH_GLYPH
  },
  {
    tool: "trackSelect",
    action: "trackSelectTool",
    key: "trackSelect",
    fallbackLabel: "Track select",
    glyph: TRACK_SELECT_GLYPH
  },
  {
    tool: "trackSelectBackward",
    action: "trackSelectBackwardTool",
    key: "trackSelectBackward",
    fallbackLabel: "Track select backward",
    glyph: TRACK_SELECT_BACKWARD_GLYPH
  },
  {
    tool: "zoom",
    action: "zoomTool",
    key: "zoom",
    fallbackLabel: "Zoom",
    glyph: ZOOM_GLYPH
  }
];

const buttonStyles = (
  theme: Theme,
  active: boolean,
  compact: boolean,
  iconOnly = false
) =>
  css({
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
    gap: getSpacingPx(SPACING.xs),
    height: CONTROL.height.sm,
    minWidth: CONTROL.height.sm,
    padding:
      compact || iconOnly ? 0 : theme.spacing(0, SPACING.md, 0, SPACING.sm),
    background: active ? theme.vars.palette.action.selected : "transparent",
    border: "none",
    color: active
      ? theme.vars.palette.primary.main
      : theme.vars.palette.text.secondary,
    cursor: "pointer",
    fontSize: theme.fontSizeSmall,
    fontWeight: FONT_WEIGHT.medium,
    fontFamily: theme.typography.fontFamily,
    borderRadius: CONTROL.radius,
    transition: `background-color ${MOTION.fast}, color ${MOTION.fast}`,
    "&:hover": {
      backgroundColor: active
        ? theme.vars.palette.action.selected
        : theme.vars.palette.action.hover,
      color: active
        ? theme.vars.palette.primary.main
        : theme.vars.palette.text.primary
    },
    "&:focus-visible": {
      outline: `2px solid ${theme.vars.palette.primary.main}`,
      outlineOffset: 2
    },
    "& svg": {
      fontSize: ICON_SIZE.sm
    }
  });

const dropdownButtonStyles = (
  theme: Theme,
  active: boolean,
  compact: boolean
) =>
  css({
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
    gap: getSpacingPx(SPACING.micro),
    height: CONTROL.height.sm,
    padding: compact
      ? theme.spacing(0, SPACING.xs)
      : theme.spacing(0, SPACING.xs, 0, SPACING.sm),
    background: active ? theme.vars.palette.action.selected : "transparent",
    border: "none",
    color: active
      ? theme.vars.palette.primary.main
      : theme.vars.palette.text.secondary,
    cursor: "pointer",
    fontSize: theme.fontSizeSmall,
    fontWeight: FONT_WEIGHT.medium,
    fontFamily: theme.typography.fontFamily,
    borderRadius: CONTROL.radius,
    transition: `background-color ${MOTION.fast}, color ${MOTION.fast}`,
    "&:hover": {
      backgroundColor: active
        ? theme.vars.palette.action.selected
        : theme.vars.palette.action.hover,
      color: active
        ? theme.vars.palette.primary.main
        : theme.vars.palette.text.primary
    },
    "&:focus-visible": {
      outline: `2px solid ${theme.vars.palette.primary.main}`,
      outlineOffset: 2
    },
    "& svg": {
      fontSize: ICON_SIZE.sm
    }
  });

const gridSelectStyles = css({
  minWidth: `calc(2 * ${getSpacingPx(SPACING.xxxl)} + ${getSpacingPx(SPACING.md)})`,
  "& .MuiInputBase-root": {
    height: CONTROL.height.sm
  }
});

const tooltipDescriptionStyles = css({
  ...TYPOGRAPHY.sans.caption,
  display: "block"
});

const compactRowStyles = (theme: Theme) =>
  css({
    minWidth: 0,
    flexShrink: 1,
    overflowX: "auto",
    overflowY: "hidden",
    scrollbarWidth: "none",
    "&::-webkit-scrollbar": { display: "none" },
    "& > *": { flexShrink: 0 },
    paddingRight: theme.spacing(SPACING.xs)
  });

interface ToolButtonProps {
  label: string;
  shortcut?: string | null;
  description?: string;
  active: boolean;
  compact: boolean;
  iconOnly?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}

const ToolButton: React.FC<ToolButtonProps> = memo(
  ({
    label,
    shortcut,
    description,
    active,
    compact,
    iconOnly = false,
    onClick,
    children
  }) => {
    const theme = useTheme();
    const heading = shortcut ? `${label} (${shortcut})` : label;
    const tooltip = description ? (
      <span>
        {heading}
        <span css={tooltipDescriptionStyles}>{description}</span>
      </span>
    ) : (
      heading
    );
    return (
      <Tooltip title={tooltip} describeChild>
        <button
          type="button"
          css={buttonStyles(theme, active, compact, iconOnly)}
          onClick={onClick}
          aria-pressed={active}
          aria-label={label}
        >
          {children}
          {!compact && !iconOnly && <span>{label}</span>}
        </button>
      </Tooltip>
    );
  }
);
ToolButton.displayName = "ToolButton";

interface ToolToggleProps {
  /** Narrow toolbar: drop text labels, keep icons and tooltips. */
  compact?: boolean;
}

export const ToolToggle: React.FC<ToolToggleProps> = memo(({ compact = false }) => {
  const { t } = useTranslation();
  const theme = useTheme();
  const preset = useSettingsStore((s) => s.settings.timelineKeyboardPreset);

  const activeTool = useTimelineUIStore((s) => s.activeTool);
  const setActiveTool = useTimelineUIStore((s) => s.setActiveTool);
  const rippleMode = useTimelineUIStore((s) => s.rippleMode);
  const toggleRippleMode = useTimelineUIStore((s) => s.toggleRippleMode);
  const dropMode = useTimelineUIStore((s) => s.dropMode);
  const setDropMode = useTimelineUIStore((s) => s.setDropMode);
  const snapEnabled = useTimelineUIStore((s) => s.snapEnabled);
  const toggleSnap = useTimelineUIStore((s) => s.toggleSnap);
  const rulerMode = useTimelineUIStore((s) => s.rulerMode);
  const toggleRulerMode = useTimelineUIStore((s) => s.toggleRulerMode);
  const gridDivision = useTimelineUIStore((s) => s.gridDivision);
  const setGridDivision = useTimelineUIStore((s) => s.setGridDivision);
  const followPlayhead = useTimelineUIStore((s) => s.followPlayhead);
  const toggleFollowPlayhead = useTimelineUIStore((s) => s.toggleFollowPlayhead);
  const showAutomation = useTimelineUIStore((s) => s.showAutomation);
  const setShowAutomation = useTimelineUIStore((s) => s.setShowAutomation);
  const linkedSelection = useTimelineStore((s) => s.linkedSelection);
  const setLinkedSelection = useTimelineStore((s) => s.setLinkedSelection);
  const hasScript = useHasScript();
  const setScriptEnabled = useTimelineStore((s) => s.setScriptEnabled);

  const moreToolsRef = useRef<HTMLButtonElement | null>(null);
  const dropModeRef = useRef<HTMLButtonElement | null>(null);
  const viewMenuRef = useRef<HTMLButtonElement | null>(null);
  const [moreToolsOpen, setMoreToolsOpen] = useState(false);
  const [dropModeOpen, setDropModeOpen] = useState(false);
  const [viewMenuOpen, setViewMenuOpen] = useState(false);

  const compactRowCss = useMemo(() => compactRowStyles(theme), [theme]);

  const handleGridChange = useCallback(
    (value: string) => setGridDivision(value as TempoGridDivision),
    [setGridDivision]
  );

  const activeSecondary = SECONDARY_TOOLS.find((item) => item.tool === activeTool);
  const moreToolsActive = Boolean(activeSecondary) || rippleMode;
  const moreToolsLabel = activeSecondary
    ? t(`i18n-next3.timeline.tools.${activeSecondary.key}.label`, {
        defaultValue: activeSecondary.fallbackLabel
      })
    : t("timelineRedesign.toolbar.moreTools", { defaultValue: "More tools" });

  const dropModeLabel =
    dropMode === "insert"
      ? t("i18n-next3.timeline.tools.insert")
      : dropMode === "overlap"
        ? t("i18n-next3.timeline.tools.overlap")
        : t("i18n-next3.timeline.tools.overwrite");
  const dropModeIcon =
    dropMode === "insert" ? (
      <KeyboardTabOutlinedIcon />
    ) : dropMode === "overlap" ? (
      <LayersOutlinedIcon />
    ) : (
      <FlipToFrontOutlinedIcon />
    );

  const viewActive = showAutomation || rulerMode === "bars";
  const viewLabel = t("timelineRedesign.toolbar.view", { defaultValue: "View" });

  const selectDropMode = (mode: DropMode) => {
    setDropMode(mode);
    setDropModeOpen(false);
  };

  return (
    <FlexRow
      gap={0.5}
      align="center"
      css={compact ? compactRowCss : undefined}
    >
      <ToolButton
        label={t("i18n-next3.timeline.tools.select")}
        shortcut={formatActionShortcut(preset, "selectTool")}
        active={activeTool === "select"}
        compact={compact}
        onClick={() => setActiveTool("select")}
      >
        <PointerIcon />
      </ToolButton>

      <ToolButton
        label={t("i18n-next3.timeline.tools.cut")}
        shortcut={formatActionShortcut(preset, "cutTool")}
        active={activeTool === "cut"}
        compact={compact}
        onClick={() => setActiveTool("cut")}
      >
        <ContentCutOutlinedIcon />
      </ToolButton>

      <ToolButton
        label={t("i18n-next3.timeline.tools.hand.label", { defaultValue: "Hand" })}
        shortcut={formatActionShortcut(preset, "handTool")}
        description={t("i18n-next3.timeline.tools.hand.description", {
          defaultValue: "Drag to scroll the timeline"
        })}
        active={activeTool === "hand"}
        compact={compact}
        iconOnly
        onClick={() => setActiveTool("hand")}
      >
        <ToolGlyph d={HAND_GLYPH} />
      </ToolButton>

      <Tooltip
        title={t("timelineRedesign.toolbar.moreTools", {
          defaultValue: "More tools"
        })}
      >
        <button
          ref={moreToolsRef}
          type="button"
          css={dropdownButtonStyles(theme, moreToolsActive, compact)}
          onClick={() => setMoreToolsOpen(true)}
          aria-haspopup="menu"
          aria-expanded={moreToolsOpen}
          aria-label={t("timelineRedesign.toolbar.moreTools", {
            defaultValue: "More tools"
          })}
          data-testid="timeline-more-tools"
        >
          {activeSecondary ? (
            <ToolGlyph d={activeSecondary.glyph} />
          ) : (
            <BuildOutlinedIcon />
          )}
          {!compact && <span>{moreToolsLabel}</span>}
          <ArrowDropDownIcon />
        </button>
      </Tooltip>
      <ContextMenu
        open={moreToolsOpen}
        anchorEl={moreToolsRef.current}
        onClose={() => setMoreToolsOpen(false)}
        aria-label={t("timelineRedesign.toolbar.moreTools", {
          defaultValue: "More tools"
        })}
      >
        {SECONDARY_TOOLS.map((tool) => (
          <MenuItemPrimitive
            key={tool.tool}
            icon={<ToolGlyph d={tool.glyph} />}
            label={t(`i18n-next3.timeline.tools.${tool.key}.label`, {
              defaultValue: tool.fallbackLabel
            })}
            shortcut={formatActionShortcut(preset, tool.action) || undefined}
            checkable="radio"
            checked={activeTool === tool.tool}
            onClick={() => {
              setActiveTool(tool.tool);
              setMoreToolsOpen(false);
            }}
          />
        ))}
        <MenuItemPrimitive
          dividerBefore
          icon={<SwapHorizOutlinedIcon fontSize="small" />}
          label={t("i18n-next3.timeline.tools.ripple.label")}
          checkable="checkbox"
          checked={rippleMode}
          onClick={() => {
            toggleRippleMode();
            setMoreToolsOpen(false);
          }}
        />
      </ContextMenu>

      <ToolbarDivider />

      <ToolButton
        label={t("i18n-next3.timeline.tools.snap")}
        shortcut={formatActionShortcut(preset, "toggleSnap")}
        description={t("i18n-next3.timeline.tools.snapDescription")}
        active={snapEnabled}
        compact={compact}
        iconOnly
        onClick={toggleSnap}
      >
        <GridGoldenratioOutlinedIcon />
      </ToolButton>

      <Tooltip title={t("i18n-next3.timeline.tools.dropMode")}>
        <button
          ref={dropModeRef}
          type="button"
          css={dropdownButtonStyles(theme, dropMode !== "overwrite", compact)}
          onClick={() => setDropModeOpen(true)}
          aria-haspopup="menu"
          aria-expanded={dropModeOpen}
          aria-label={`${t("i18n-next3.timeline.tools.dropMode")}: ${dropModeLabel}`}
          data-testid="timeline-drop-mode"
        >
          {dropModeIcon}
          {!compact && <span>{dropModeLabel}</span>}
          <ArrowDropDownIcon />
        </button>
      </Tooltip>
      <ContextMenu
        open={dropModeOpen}
        anchorEl={dropModeRef.current}
        onClose={() => setDropModeOpen(false)}
        aria-label={t("i18n-next3.timeline.tools.dropMode")}
      >
        <MenuItemPrimitive
          icon={<FlipToFrontOutlinedIcon fontSize="small" />}
          label={t("i18n-next3.timeline.tools.overwrite")}
          checkable="radio"
          checked={dropMode === "overwrite"}
          onClick={() => selectDropMode("overwrite")}
        />
        <MenuItemPrimitive
          icon={<KeyboardTabOutlinedIcon fontSize="small" />}
          label={t("i18n-next3.timeline.tools.insert")}
          checkable="radio"
          checked={dropMode === "insert"}
          onClick={() => selectDropMode("insert")}
        />
        <MenuItemPrimitive
          icon={<LayersOutlinedIcon fontSize="small" />}
          label={t("i18n-next3.timeline.tools.overlap")}
          checkable="radio"
          checked={dropMode === "overlap"}
          onClick={() => selectDropMode("overlap")}
        />
      </ContextMenu>

      <Tooltip title={viewLabel}>
        <button
          ref={viewMenuRef}
          type="button"
          css={dropdownButtonStyles(theme, viewActive, compact)}
          onClick={() => setViewMenuOpen(true)}
          aria-haspopup="menu"
          aria-expanded={viewMenuOpen}
          aria-label={viewLabel}
          data-testid="timeline-view-menu"
        >
          <VisibilityOutlinedIcon />
          {!compact && <span>{viewLabel}</span>}
          <ArrowDropDownIcon />
        </button>
      </Tooltip>
      <ContextMenu
        open={viewMenuOpen}
        anchorEl={viewMenuRef.current}
        onClose={() => setViewMenuOpen(false)}
        aria-label={viewLabel}
      >
        <MenuItemPrimitive
          icon={
            linkedSelection ? (
              <LinkOutlinedIcon fontSize="small" />
            ) : (
              <LinkOffOutlinedIcon fontSize="small" />
            )
          }
          label={t("i18n-next3.timeline.tools.linked")}
          checkable="checkbox"
          checked={linkedSelection}
          onClick={() => setLinkedSelection(!linkedSelection)}
        />
        <MenuItemPrimitive
          icon={<MyLocationOutlinedIcon fontSize="small" />}
          label={t("i18n-next3.timeline.tools.follow")}
          checkable="checkbox"
          checked={followPlayhead}
          onClick={toggleFollowPlayhead}
        />
        <MenuItemPrimitive
          icon={<TuneOutlinedIcon fontSize="small" />}
          label={t("timelineAutomation.showAutomation", {
            defaultValue: "Show automation"
          })}
          checkable="checkbox"
          checked={showAutomation}
          onClick={() => setShowAutomation(!showAutomation)}
        />
        <MenuItemPrimitive
          icon={<StraightenOutlinedIcon fontSize="small" />}
          label={t("timelineRedesign.toolbar.barsRuler", {
            defaultValue: "Bars ruler"
          })}
          checkable="checkbox"
          checked={rulerMode === "bars"}
          onClick={() => {
            toggleRulerMode();
            setViewMenuOpen(false);
          }}
        />
        <MenuItemPrimitive
          dividerBefore
          icon={<SubtitlesOutlinedIcon fontSize="small" />}
          label={t(hasScript ? "i18n-next59.script.remove" : "i18n-next59.script.add")}
          checkable="checkbox"
          checked={hasScript}
          onClick={() => {
            setScriptEnabled(!hasScript);
            setViewMenuOpen(false);
          }}
        />
      </ContextMenu>

      {rulerMode === "bars" && (
        <SelectField
          label={t("i18n-next3.timeline.tools.gridDivision")}
          hideLabel
          size="small"
          value={gridDivision}
          options={GRID_DIVISION_OPTIONS}
          onChange={handleGridChange}
          css={gridSelectStyles}
        />
      )}
    </FlexRow>
  );
});
ToolToggle.displayName = "ToolToggle";

export default ToolToggle;
