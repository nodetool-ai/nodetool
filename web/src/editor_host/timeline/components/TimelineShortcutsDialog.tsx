/** @jsxImportSource @emotion/react */
/**
 * TimelineShortcutsDialog — a reference sheet for every timeline keyboard
 * shortcut, grouped by task, with the keyboard-layout switch at the top.
 * Opened with `?` (or the toolbar help button) and closed with Escape / the
 * close button.
 *
 * The keys come from `timelineKeymap.ts`, the same table the window handler
 * in TracksRegion resolves against, so the sheet cannot drift from what the
 * keys do. The labels here are the only copy.
 */
import React, { memo, useCallback } from "react";
import { useTranslation } from "react-i18next";
import { css } from "@emotion/react";
import { useTheme } from "@mui/material/styles";
import type { Theme } from "@mui/material/styles";

import {
  Dialog,
  FlexColumn,
  FlexRow,
  ShortcutHint,
  Text,
  Caption,
  ToggleGroup,
  ToggleOption,
  SPACING,
  TYPOGRAPHY,
  getSpacingPx
} from "../../../components/ui_primitives";
import { useSettingsStore } from "../../../stores/SettingsStore";
import {
  bindingKeys,
  TIMELINE_KEYBOARD_PRESET_LABELS,
  TIMELINE_KEYBOARD_PRESETS,
  TIMELINE_KEYMAPS,
  type TimelineAction,
  type TimelineKeyboardPreset
} from "@nodetool-ai/timeline-editor/components/timelineKeymap";

export interface Row {
  /** The action whose bindings fill the key column, or fixed keys for a
   *  pointer gesture that has no keyboard binding. */
  action?: TimelineAction;
  keys?: string[];
  label: string;
  translationKey?: string;
}

export interface Group {
  title: string;
  rows: Row[];
}

export const TIMELINE_SHORTCUT_GROUPS: readonly Group[] = [
  {
    title: "Tools",
    rows: [
      { action: "selectTool", label: "Select tool" },
      { action: "trackSelectTool", label: "Track select tool (every clip from the click on)" },
      { action: "trackSelectBackwardTool", label: "Track select backward tool (every clip up to the click)" },
      { action: "rippleTool", label: "Ripple edit tool" },
      { action: "rollTool", label: "Rolling edit tool" },
      { action: "rateStretchTool", label: "Rate stretch tool" },
      { action: "cutTool", label: "Cut (blade) tool" },
      { action: "slipTool", label: "Slip tool" },
      { action: "slideTool", label: "Slide tool (neighbours trim to follow)" },
      { action: "handTool", label: "Hand tool (drag to scroll)" },
      { action: "zoomTool", label: "Zoom tool (click to zoom in, Alt-click out)" },
      { action: "toggleSnap", label: "Toggle snapping" },
      { action: "escape", label: "Clear selection · back to Select" }
    ]
  },
  {
    title: "Editing",
    rows: [
      { action: "splitAtPlayhead", label: "Split selected clips at playhead" },
      { action: "cutAllTracks", label: "Cut all tracks at playhead" },
      { action: "deleteSelected", label: "Delete selected clips, or close a clicked gap" },
      { action: "rippleDeleteSelected", label: "Ripple delete (close the gap)" },
      { action: "rippleTrimPrevToPlayhead", label: "Ripple trim the previous edit to the playhead" },
      { action: "rippleTrimNextToPlayhead", label: "Ripple trim the next edit to the playhead" },
      { action: "liftRange", label: "Lift the in to out range (leave the gap)" },
      { action: "extractRange", label: "Extract the in to out range (close the gap)" },
      { keys: ["Ctrl", "drag edge"], label: "Roll the cut with its neighbour", translationKey: "rollCut" },
      { keys: ["click edge"], label: "Select the edit point", translationKey: "selectEditPoint" },
      { action: "extendEdit", label: "Extend the edit point to the playhead" },
      { action: "extendPrevEdit", label: "Extend the previous edit to the playhead" },
      { action: "extendNextEdit", label: "Extend the next edit to the playhead" },
      { action: "trimEditLeft", label: "Trim edit point one frame back" },
      { action: "trimEditRight", label: "Trim edit point one frame on" },
      { action: "trimEditLeftLarge", label: "Trim edit point five frames back" },
      { action: "trimEditRightLarge", label: "Trim edit point five frames on" },
      { action: "duplicate", label: "Duplicate after the selection" },
      { action: "duplicateWithGap", label: "Duplicate with a 1 s gap" },
      { action: "applyDefaultTransition", label: "Cross-fade into selected clips" },
      { action: "applyFades", label: "Fade selected clips in and out" },
      { action: "applyDefaultAudioTransition", label: "Cross-fade the audio at the selected clips' edits" },
      { action: "speedDuration", label: "Speed and duration of selected clips" },
      { action: "audioGain", label: "Audio gain of selected clips" },
      { action: "clipVolumeUp", label: "Raise clip volume by 1 dB" },
      { action: "clipVolumeDown", label: "Lower clip volume by 1 dB" },
      { action: "clipVolumeUpMore", label: "Raise clip volume by 6 dB" },
      { action: "clipVolumeDownMore", label: "Lower clip volume by 6 dB" },
      { action: "selectAll", label: "Select all clips" },
      { action: "deselectAll", label: "Deselect all" },
      { action: "selectClipAtPlayhead", label: "Select the clips at the playhead" },
      { action: "selectPrevClip", label: "Select the previous clip" },
      { action: "selectNextClip", label: "Select the next clip" },
      { action: "toggleClipEnabled", label: "Enable or disable selected clips" },
      { action: "linkClips", label: "Link or unlink selected clips" },
      { action: "groupClips", label: "Group selected clips" },
      { action: "ungroupClips", label: "Ungroup selected groups" }
    ]
  },
  {
    title: "Clipboard",
    rows: [
      { action: "copy", label: "Copy selected clips" },
      { action: "cut", label: "Cut selected clips" },
      { action: "paste", label: "Paste at playhead" },
      { action: "pasteInsert", label: "Paste insert (push later clips right)" },
      { action: "pasteAttributes", label: "Paste attributes onto selected clips" }
    ]
  },
  {
    title: "Move",
    rows: [
      { action: "nudgeLeft", label: "Nudge one frame back" },
      { action: "nudgeRight", label: "Nudge one frame on" },
      { action: "nudgeLeftLarge", label: "Nudge one second back" },
      { action: "nudgeRightLarge", label: "Nudge one second on" },
      { action: "slideLeft", label: "Slide selected clips one frame back" },
      { action: "slideRight", label: "Slide selected clips one frame on" },
      { keys: ["Alt", "drag"], label: "Disable snapping while moving or trimming", translationKey: "disableSnapping" },
      { keys: ["Ctrl", "drag clip"], label: "Insert on drop (push later clips right)", translationKey: "insertOnDrop" }
    ]
  },
  {
    title: "Playback",
    rows: [
      { keys: ["Space"], label: "Play / pause", translationKey: "playPause" },
      { action: "stepFrameBack", label: "Step back one frame" },
      { action: "stepFrameForward", label: "Step forward one frame" },
      { action: "stepFramesBack", label: "Step back five frames" },
      { action: "stepFramesForward", label: "Step forward five frames" },
      { action: "shuttleBack", label: "Shuttle backwards (again: faster)" },
      { action: "shuttleStop", label: "Stop shuttle" },
      { action: "shuttleForward", label: "Shuttle forwards (again: faster)" },
      { action: "slowShuttleBack", label: "Shuttle backwards slowly (again: faster)" },
      { action: "slowShuttleForward", label: "Shuttle forwards slowly (again: faster)" },
      { action: "markIn", label: "Mark in" },
      { action: "markOut", label: "Mark out" },
      { action: "markClip", label: "Mark the clip (in and out around it)" },
      { action: "markSelection", label: "Mark the selection (in and out around it)" },
      { action: "goToIn", label: "Go to in" },
      { action: "goToOut", label: "Go to out" },
      { action: "goToSequenceStart", label: "Go to the sequence start" },
      { action: "goToSequenceEnd", label: "Go to the sequence end" },
      { action: "goToSelectedStart", label: "Go to the start of the selection" },
      { action: "goToSelectedEnd", label: "Go to the last frame of the selection" },
      { action: "clearRange", label: "Clear in and out" },
      { action: "clearIn", label: "Clear in" },
      { action: "clearOut", label: "Clear out" },
      { action: "prevCut", label: "Previous cut" },
      { action: "nextCut", label: "Next cut" },
      { action: "prevCutAnyTrack", label: "Previous cut on any track" },
      { action: "nextCutAnyTrack", label: "Next cut on any track" },
      { action: "prevGap", label: "Go to the previous gap in the sequence" },
      { action: "nextGap", label: "Go to the next gap in the sequence" },
      { action: "addMarker", label: "Add marker at playhead" },
      { action: "addRangeMarker", label: "Add a one-second range marker at the playhead" },
      { action: "addMarkerInOut", label: "Add a marker from in to out" },
      { action: "clearAllMarkers", label: "Clear all markers" },
      { action: "nextMarker", label: "Next marker" },
      { action: "prevMarker", label: "Previous marker" },
      { action: "toggleLoop", label: "Loop playback between in and out" },
      { action: "playInToOut", label: "Play from in to out" },
      { action: "playInToOutWithRoll", label: "Play from in to out with preroll and postroll" },
      { action: "playToOut", label: "Play from the playhead to out" },
      { action: "playAround", label: "Play around the playhead" },
      { action: "matchFrame", label: "Match frame (open the source at this frame)" },
      { action: "revealInProject", label: "Reveal the clip's media in Assets" }
    ]
  },
  {
    // PreviewArea handles these on its own root, so they need the preview
    // focused (click it or Tab to it). Full screen on Ctrl+` works anywhere.
    title: "Preview (focused)",
    rows: [
      { keys: ["←"], label: "Step back one frame", translationKey: "stepBackOneFrame" },
      { keys: ["→"], label: "Step forward one frame", translationKey: "stepForwardOneFrame" },
      { keys: ["Shift", "←"], label: "Previous clip boundary", translationKey: "previousClipBoundary" },
      { keys: ["Shift", "→"], label: "Next clip boundary", translationKey: "nextClipBoundary" },
      { keys: ["Home"], label: "Go to start", translationKey: "goToStart" },
      { keys: ["End"], label: "Go to end", translationKey: "goToEnd" },
      { keys: ["Esc"], label: "Exit the expanded preview", translationKey: "exitExpandedPreview" }
    ]
  },
  {
    // TransformGizmoOverlay's own key handler, active while it has focus.
    title: "Transform handles (focused)",
    rows: [
      { keys: ["Arrows"], label: "Move the clip one pixel", translationKey: "moveOnePixel" },
      { keys: ["Shift", "Arrows"], label: "Move the clip ten pixels", translationKey: "moveTenPixels" },
      { keys: ["."], label: "Reset the transform", translationKey: "resetTransform" }
    ]
  },
  {
    // Model3DOrbitOverlay's gestures, active while a 3D clip is selected.
    title: "3D camera (3D clip selected)",
    rows: [
      { keys: ["Alt", "drag"], label: "Orbit the camera", translationKey: "camera3dOrbit" },
      { keys: ["Alt", "Shift", "drag"], label: "Truck a free camera and its target", translationKey: "camera3dTruck" },
      { keys: ["Alt", "scroll"], label: "Dolly the camera", translationKey: "camera3dDolly" },
      { keys: ["Alt", "Ctrl", "scroll"], label: "Change a free camera's lens", translationKey: "camera3dLens" }
    ]
  },
  {
    title: "Keyframes & source",
    rows: [
      { action: "addKeyframe", label: "Keyframe the selected clip at the playhead" },
      { action: "nextKeyframe", label: "Next keyframe" },
      { action: "prevKeyframe", label: "Previous keyframe" },
      { action: "keyCamera", label: "Key the free 3D camera at the playhead" },
      { action: "sourceAppend", label: "Append source range to the end" },
      { action: "sourceInsert", label: "Insert source range at playhead" },
      { action: "sourceOverwrite", label: "Overwrite with source range at playhead" }
    ]
  },
  {
    title: "Zoom & view",
    rows: [
      { action: "zoomIn", label: "Zoom in" },
      { action: "zoomOut", label: "Zoom out" },
      { action: "zoomFit", label: "Zoom to fit content" },
      { action: "expandTracks", label: "Make tracks taller" },
      { action: "shrinkTracks", label: "Make tracks shorter" },
      { action: "expandAllTracks", label: "Expand all tracks (again: restore)" },
      { action: "minimizeAllTracks", label: "Minimize all tracks (again: restore)" },
      { action: "audioTracksTaller", label: "Make audio tracks taller" },
      { action: "audioTracksShorter", label: "Make audio tracks shorter" },
      { action: "toggleDawMode", label: "Switch between the video and DAW layouts" }
    ]
  },
  {
    title: "Workspaces",
    rows: [
      { action: "maximizePanel", label: "Maximize or restore the focused panel group" },
      { action: "toggleProgramFullscreen", label: "Program monitor full screen" },
      { action: "workspace1", label: "Switch to the first workspace" },
      { action: "workspace2", label: "Switch to the second workspace" },
      { action: "workspace3", label: "Switch to the third workspace" },
      { action: "workspace4", label: "Switch to the fourth workspace" },
      { action: "resetWorkspace", label: "Reset to the saved workspace" },
      { action: "panelSource", label: "Go to Source" },
      { action: "panelTimeline", label: "Go to the Timeline" },
      { action: "panelProgram", label: "Go to Program" },
      { action: "panelEffectControls", label: "Go to Effect Controls" },
      { action: "panelInspector", label: "Go to the Inspector" },
      { action: "panelScript", label: "Go to Script" },
      { action: "panelStoryboard", label: "Go to Storyboard" },
      { action: "nextPanel", label: "Go to the next panel" },
      { action: "prevPanel", label: "Go to the previous panel" }
    ]
  },
  {
    title: "History",
    rows: [
      { action: "undo", label: "Undo" },
      { action: "redo", label: "Redo" }
    ]
  }
];

const groupStyles = css({
  minWidth: 0
});

const rowSx = (theme: Theme) => ({
  py: SPACING.xs,
  borderBottom: `1px solid ${theme.vars.palette.divider}`,
  "&:last-of-type": { borderBottom: "none" }
});

const groupTitleSx = {
  ...TYPOGRAPHY.sans.label,
  color: "text.secondary"
} as const;

const ShortcutRow: React.FC<{ row: Row; preset: TimelineKeyboardPreset }> = ({
  row,
  preset
}) => {
  const { t } = useTranslation();
  const combos: string[][] = row.action
    ? TIMELINE_KEYMAPS[preset][row.action].map(bindingKeys)
    : row.keys
      ? [row.keys]
      : [];
  // A row for a key the preset leaves unbound has nothing to show.
  if (combos.length === 0) return null;
  return (
    <FlexRow
      align="center"
      justify="space-between"
      gap={SPACING.lg}
      sx={rowSx}
    >
      <Text size="small" sx={{ minWidth: 0 }}>
        {t(`i18n-next59.shortcuts.rows.${row.action ?? row.translationKey}`, { defaultValue: row.label })}
      </Text>
      <FlexRow align="center" gap={SPACING.xs} sx={{ flexShrink: 0 }}>
        {combos.map((keys, i) => (
          <React.Fragment key={keys.join("+")}>
            {i > 0 && <Caption color="secondary">{t("i18n-next59.shortcuts.or")}</Caption>}
            <ShortcutHint shortcut={keys} />
          </React.Fragment>
        ))}
      </FlexRow>
    </FlexRow>
  );
};

interface TimelineShortcutsDialogProps {
  open: boolean;
  onClose: () => void;
}

/** Two-column masonry of grouped shortcut rows inside a standard Dialog. */
export const TimelineShortcutsDialog: React.FC<TimelineShortcutsDialogProps> =
  memo(({ open, onClose }) => {
    const { t } = useTranslation();
    const theme = useTheme();
    const preset = useSettingsStore(
      (s) => s.settings.timelineKeyboardPreset
    );
    const updateSettings = useSettingsStore((s) => s.updateSettings);
    const handlePreset = useCallback(
      (_e: React.MouseEvent<HTMLElement>, value: string | null) => {
        if (value && (TIMELINE_KEYBOARD_PRESETS as readonly string[]).includes(value)) {
          updateSettings({
            timelineKeyboardPreset: value as TimelineKeyboardPreset
          });
        }
      },
      [updateSettings]
    );
    return (
      <Dialog
        open={open}
        onClose={onClose}
        title={t("i18n-next59.shortcuts.title")}
        maxWidth="md"
        fullWidth
      >
        <FlexRow align="center" gap={SPACING.xs} sx={{ pb: SPACING.xs }}>
          <Caption sx={groupTitleSx}>{t("i18n-next59.shortcuts.layout")}</Caption>
          <ToggleGroup
            value={preset}
            exclusive
            onChange={handlePreset}
            compact
            aria-label={t("i18n-next59.shortcuts.keyboardLayout")}
          >
            {TIMELINE_KEYBOARD_PRESETS.map((p) => (
              <ToggleOption key={p} value={p}>
                {t(`i18n-next59.shortcuts.presets.${p}`, { defaultValue: TIMELINE_KEYBOARD_PRESET_LABELS[p] })}
              </ToggleOption>
            ))}
          </ToggleGroup>
        </FlexRow>
        <div
          css={css({
            display: "grid",
            gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
            gap: getSpacingPx(SPACING.xl),
            paddingTop: getSpacingPx(SPACING.sm),
            [theme.breakpoints.down("sm")]: { gridTemplateColumns: "1fr" }
          })}
        >
          {TIMELINE_SHORTCUT_GROUPS.map((group) => (
            <FlexColumn key={group.title} gap={SPACING.micro} css={groupStyles}>
              <Caption sx={groupTitleSx}>{t(`i18n-next59.shortcuts.groups.${group.title}`, { defaultValue: group.title })}</Caption>
              {group.rows.map((row) => (
                <ShortcutRow key={row.label} row={row} preset={preset} />
              ))}
            </FlexColumn>
          ))}
        </div>
        <FlexRow
          justify="center"
          align="center"
          gap={SPACING.micro}
          sx={{
            pt: SPACING.md,
            mt: SPACING.xs,
            borderTop: `1px solid ${theme.vars.palette.divider}`
          }}
        >
          <Caption color="secondary">{t("i18n-next59.shortcuts.press")}</Caption>
          <ShortcutHint shortcut={["?"]} />
          <Caption color="secondary">
            {t("i18n-next59.shortcuts.toggleHint")}
          </Caption>
        </FlexRow>
      </Dialog>
    );
  });

TimelineShortcutsDialog.displayName = "TimelineShortcutsDialog";

export default TimelineShortcutsDialog;
