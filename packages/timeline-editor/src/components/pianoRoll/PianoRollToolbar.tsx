/**
 * The piano roll's toolbar: menus, view toggles, tool menus, the position
 * display, snap, drag mode and the two zoom sliders, in one row that wraps
 * when the panel is narrow.
 */

import React, { memo, useCallback, useState, type ReactNode, type Ref } from "react";
import { useTranslation } from "react-i18next";
import {
  BackspaceIcon,
  BrushIcon,
  CallMergeIcon,
  CenterFocusStrongIcon,
  ContentCutIcon,
  EditOutlinedIcon as EditIcon,
  EqualizerIcon,
  ExpandMoreIcon,
  GridOnIcon,
  KeyboardOutlinedIcon,
  LinkIcon,
  NearMeIcon,
  PianoIcon,
  PowerSettingsNewIcon,
  ShowChartIcon,
  SwapHorizIcon,
  UnfoldLessIcon,
  UnfoldMoreIcon,
  ViewSidebarOutlinedIcon,
  VolumeOffIcon
} from "@nodetool-ai/ui/icons";

import {
  Caption,
  ContextMenu,
  FlexRow,
  MenuItemPrimitive,
  SelectField,
  Slider,
  SPACING,
  ToolbarIconButton
} from "@nodetool-ai/ui";
import type {
  PianoRollSettings,
  PianoRollTool
} from "../../stores/TimelineUIStore.js";
import type { TempoGridDivision } from "@nodetool-ai/timeline";
import { GRID_DIVISION_OPTIONS } from "../Tracks/tempoGrid.js";
import { PianoRollMenus, type PianoRollMenusProps } from "./PianoRollMenus.js";
import { PIANO_ROLL_TOOLS } from "./pianoRollTools.js";
import "../../styles/midiStep.css";

export const TOOL_ICONS: Record<PianoRollTool, React.ReactElement> = {
  pointer: <NearMeIcon />,
  pencil: <EditIcon />,
  eraser: <BackspaceIcon />,
  brush: <BrushIcon />,
  scissors: <ContentCutIcon />,
  glue: <CallMergeIcon />,
  mute: <VolumeOffIcon />,
  velocity: <EqualizerIcon />,
  quantize: <GridOnIcon />
};

/** The slider range of the zoom sliders. The horizontal one is log-scaled by the caller. */
export const ZOOM_SLIDER_STEPS = 1000;
export const ZOOM_SLIDER_WIDTH_PX = 72;

interface ToolMenuProps {
  tool: PianoRollTool;
  label: string;
  onPick: (tool: PianoRollTool) => void;
}

const ToolMenu: React.FC<ToolMenuProps> = ({ tool, label, onPick }) => {
  const { t } = useTranslation();
  const [anchorEl, setAnchorEl] = useState<HTMLElement | null>(null);
  const close = useCallback(() => setAnchorEl(null), []);
  const toolName = t(`pass3_20.pianoRoll.logic.tool.${tool}`);
  return (
    <>
      <ToolbarIconButton
        tooltip={`${label}: ${toolName}`}
        aria-haspopup="menu"
        aria-expanded={anchorEl !== null}
        className="nt-timeline-midi-tool-btn"
        onClick={(event) => setAnchorEl(event.currentTarget)}
      >
        {TOOL_ICONS[tool]}
        <ExpandMoreIcon />
      </ToolbarIconButton>
      <ContextMenu open={anchorEl !== null} anchorEl={anchorEl} onClose={close}>
        {PIANO_ROLL_TOOLS.map((id) => (
          <MenuItemPrimitive
            key={id}
            icon={TOOL_ICONS[id]}
            label={t(`pass3_20.pianoRoll.logic.tool.${id}`)}
            checkable="radio"
            checked={id === tool}
            onClick={() => {
              close();
              onPick(id);
            }}
          />
        ))}
      </ContextMenu>
    </>
  );
};

export interface PianoRollToolbarProps extends Omit<PianoRollMenusProps, "hasNotes" | "scaleReady"> {
  hasNotes: boolean;
  scaleReady: boolean;
  positionRef: Ref<HTMLSpanElement>;
  /** Horizontal zoom as a 0..1 position on the log scale. */
  hZoom: number;
  onHZoom: (position: number) => void;
  /** Row height factor, 0.5..2. */
  vZoom: number;
  onVZoom: (factor: number) => void;
  minVZoom: number;
  maxVZoom: number;
  /** Whether the inspector column shows. */
  inspectorVisible: boolean;
  /** Leading controls, such as the phone Back button. */
  start?: ReactNode;
  /** Trailing controls, such as Close. */
  end?: ReactNode;
}

export const PianoRollToolbar: React.FC<PianoRollToolbarProps> = memo(
  ({ inspectorVisible, positionRef, hZoom, onHZoom, vZoom, onVZoom, minVZoom, maxVZoom, start, end, ...menus }) => {
    const { t } = useTranslation();
    const { settings, setSettings, mac } = menus;
    const L = (key: string) => t(`pass3_20.pianoRoll.logic.${key}`);
    const snapOptions = [
      { value: "smart", label: L("snap.smart") },
      ...GRID_DIVISION_OPTIONS
    ];
    const toggle = (
      id: string,
      icon: ReactNode,
      label: string,
      active: boolean,
      onToggle: () => void
    ) => (
      <ToolbarIconButton
        key={id}
        tooltip={label}
        aria-label={label}
        active={active}
        onClick={onToggle}
      >
        {icon}
      </ToolbarIconButton>
    );
    return (
      <FlexRow
        fullWidth
        align="center"
        gap={SPACING.sm}
        data-testid="piano-roll-toolbar"
        className="nt-timeline-midi-toolbar"
      >
        {start}
        {toggle("inspector", <ViewSidebarOutlinedIcon />, L("menu.localInspector"), inspectorVisible, () => setSettings({ inspector: !inspectorVisible }))}
        <PianoRollMenus {...menus} />
        {toggle("collapse", <UnfoldLessIcon />, L("toggle.collapseMode"), settings.collapse, () => setSettings({ collapse: !settings.collapse }))}
        {toggle("midiDraw", <ShowChartIcon />, L("toggle.midiDraw"), settings.midiDraw, () => setSettings({ midiDraw: !settings.midiDraw }))}
        {toggle("midiOut", <PianoIcon />, L("toggle.midiOut"), settings.midiOut, () => setSettings({ midiOut: !settings.midiOut }))}
        {toggle("catch", <CenterFocusStrongIcon />, L("toggle.catch"), settings.catchPlayhead, () => setSettings({ catchPlayhead: !settings.catchPlayhead }))}
        {toggle("link", <LinkIcon />, L("toggle.link"), settings.link, () => setSettings({ link: !settings.link }))}
        <ToolMenu tool={settings.tool} label={L("tool.left")} onPick={(tool) => setSettings({ tool })} />
        <ToolMenu tool={settings.altTool} label={mac ? L("tool.cmd") : L("tool.ctrl")} onPick={(altTool) => setSettings({ altTool })} />
        <Caption
          ref={positionRef}
          aria-live="off"
          data-testid="piano-roll-position"
          className="nt-timeline-midi-position"
        />
        <Caption color="muted">{L("snap.label")}</Caption>
        {toggle("snapOn", <PowerSettingsNewIcon />, L("snap.toggle"), settings.snapOn, () => setSettings({ snapOn: !settings.snapOn }))}
        <SelectField
          label={L("snap.value")}
          hideLabel
          size="small"
          value={settings.snapValue}
          options={snapOptions}
          className="nt-timeline-midi-select-narrow"
          onChange={(value) => setSettings({ snapValue: value as "smart" | TempoGridDivision })}
        />
        <Caption color="muted">{L("dragMode.label")}</Caption>
        <SelectField
          label={L("dragMode.title")}
          hideLabel
          size="small"
          value={settings.dragMode}
          options={[
            { value: "overlap", label: L("dragMode.overlap") },
            { value: "noOverlap", label: L("dragMode.noOverlap") }
          ]}
          className="nt-timeline-midi-select-narrow"
          onChange={(value) => setSettings({ dragMode: value as PianoRollSettings["dragMode"] })}
        />
        <FlexRow align="center" gap={SPACING.xs}>
          <UnfoldMoreIcon fontSize="small" aria-hidden />
          <Slider
            aria-label={L("zoom.vertical")}
            density="compact"
            min={minVZoom}
            max={maxVZoom}
            step={(maxVZoom - minVZoom) / ZOOM_SLIDER_STEPS}
            value={vZoom}
            className="nt-timeline-midi-zoom-slider"
            onChange={(_, value) => onVZoom(value as number)}
          />
        </FlexRow>
        <FlexRow align="center" gap={SPACING.xs}>
          <SwapHorizIcon fontSize="small" aria-hidden />
          <Slider
            aria-label={L("zoom.horizontal")}
            density="compact"
            min={0}
            max={1}
            step={1 / ZOOM_SLIDER_STEPS}
            value={hZoom}
            className="nt-timeline-midi-zoom-slider"
            onChange={(_, value) => onHZoom(value as number)}
          />
        </FlexRow>
        <FlexRow className="nt-timeline-midi-toolbar-end" align="center" gap={SPACING.xs}>
          <ToolbarIconButton onClick={menus.onShortcuts} tooltip={t("pass3_20.pianoRoll.shortcuts.titleWithHint")} aria-label={t("pass3_20.pianoRoll.shortcuts.title")}>
            <KeyboardOutlinedIcon fontSize="small" />
          </ToolbarIconButton>
          {end}
        </FlexRow>
      </FlexRow>
    );
  }
);

PianoRollToolbar.displayName = "PianoRollToolbar";
