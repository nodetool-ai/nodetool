/** @jsxImportSource @emotion/react */
import React, { memo, useCallback, useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";
import { css } from "@emotion/react";
import { useTheme } from "@mui/material/styles";
import DeleteOutlineOutlinedIcon from "@mui/icons-material/DeleteOutlineOutlined";
import PermMediaOutlinedIcon from "@mui/icons-material/PermMediaOutlined";
import ScheduleOutlinedIcon from "@mui/icons-material/ScheduleOutlined";
import FolderOutlinedIcon from "@mui/icons-material/FolderOutlined";
import LayersOutlinedIcon from "@mui/icons-material/LayersOutlined";
import AnimationOutlinedIcon from "@mui/icons-material/AnimationOutlined";
import PaletteOutlinedIcon from "@mui/icons-material/PaletteOutlined";
import AutoFixHighOutlinedIcon from "@mui/icons-material/AutoFixHighOutlined";
import MovieCreationOutlinedIcon from "@mui/icons-material/MovieCreationOutlined";

import { DEFAULT_MODEL3D_STYLE, hasTimeRemap, type TimelineClip } from "@nodetool-ai/timeline";
import { useShallow } from "zustand/react/shallow";

import { useTimelineUIStore } from "../../../stores/timeline/TimelineUIStore";
import {
  useTimelineStore,
  useTimelineStoreApi
} from "../../../stores/timeline/TimelineStore";
import { useTimelineHistoryBatch } from "../../../stores/timeline/useTimelineHistoryBatch";
import { findClipById } from "../../../stores/timeline/clipLookup";
import { usePersistedFold } from "./usePersistedFold";
import {
  Button,
  Caption,
  CollapsibleSection,
  EmptyState,
  FlexColumn,
  Panel,
  Text,
  SPACING,
  getSpacingPx
} from "../../ui_primitives";
import { trackTypeAccent } from "../Tracks/trackVisuals";
import { useClipSourceDuration } from "../Tracks/useClipSourceDuration";
import {
  ClipIdentityCard,
  InspectorDivider,
  InspectorHeader,
  InspectorPillInput,
  InspectorRow,
  InspectorSectionTitle,
  InspectorSelect,
  InspectorStaticValue,
  InspectorToggleRow,
  sectionContentStyles
} from "./InspectorPrimitives";
import {
  formatTimecode,
  parseFiniteNumber,
  parseSeconds,
  parseTimecode
} from "./InspectorPrimitives.helpers";
import { ClipCaptionStyle } from "./ClipCaptionStyle";
import { ClipStoryboardLink } from "./ClipStoryboardLink";
import { ClipGroupPanel } from "./ClipGroupPanel";
import { ClipCompositionInfo } from "./ClipTimeRemap";
import { ClipMidiSection } from "./ClipMidiSection";
import { ClipModel3DSection } from "./ClipModel3DSection";
import { ClipShapeSection } from "./ClipShapeSection";
import { ClipTextStyleSection } from "./ClipTextStyleSection";
import { ClipTransitionSection } from "./ClipTransitionSection";
import { ClipVersionHistory } from "./ClipVersionHistory";
import InspectorSearch from "./InspectorSearch";
import {
  ClipAiBody,
  ClipColorBody,
  ClipEffectControlsBody,
  ClipMotionBody,
  clipHasAiTools,
  supportsColor,
  supportsMotion
} from "./TimelineClipPanels";
import TimelineShotPanel, { isShotClip } from "../shot/TimelineShotPanel";

// ── Styles ─────────────────────────────────────────────────────────────────

const containerStyles = css({
  width: "100%",
  minWidth: 0,
  maxWidth: "100%",
  boxSizing: "border-box",
  padding: `${getSpacingPx(SPACING.md)} ${getSpacingPx(SPACING.lg)} ${getSpacingPx(SPACING.xxl)}`,
  overflow: "auto"
});

const inspectorPanelSx = {
  height: "100%",
  maxHeight: "100%",
  minHeight: 0,
  overflow: "auto",
  boxSizing: "border-box"
};

// Hoisted so InspectorPillInput's memo holds — see ClipAdjustments.
const SCRUB_DURATION = { step: 0.02, min: 0.01 };
const SCRUB_SPEED = { step: 0.01, min: 0.1, max: 8 };

/** The parent select's empty option: this clip belongs to no group. */
const NO_PARENT = "none";

const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value));

/**
 * Consolidated clip sections (T2): embeds Effect Controls, Motion, Color, AI,
 * and Shot inside the single Inspector pane so fixed layouts need no 7-tab
 * right dock strip. Each section stays collapsed by default until opened.
 */
const ConsolidatedClipSections: React.FC<{ clip: TimelineClip }> = memo(
  ({ clip }) => {
    const { t } = useTranslation();
    const [effectsOpen, setEffectsOpen] = usePersistedFold(
      "inspector-effect-controls"
    );
    const [motionOpen, setMotionOpen] = usePersistedFold("inspector-motion");
    const [colorOpen, setColorOpen] = usePersistedFold("inspector-color");
    const [aiOpen, setAiOpen] = usePersistedFold("inspector-ai");
    const [shotOpen, setShotOpen] = usePersistedFold("inspector-shot");

    const showMotion = supportsMotion(clip);
    const showColor = supportsColor(clip);
    const showAi = clipHasAiTools(clip);
    const showShot = isShotClip(clip);

    return (
      <>
        <InspectorDivider />
        <CollapsibleSection
          title={
            <InspectorSectionTitle
              title={t("timelineRedesign.inspector.effectControls", {
                defaultValue: "Effect Controls"
              })}
              icon={<LayersOutlinedIcon />}
            />
          }
          open={effectsOpen}
          onToggle={setEffectsOpen}
          unmountOnExit
        >
          <FlexColumn gap={SPACING.xs} sx={{ minWidth: 0 }}>
            <ClipEffectControlsBody clip={clip} />
          </FlexColumn>
        </CollapsibleSection>

        {showMotion && (
          <CollapsibleSection
            title={
              <InspectorSectionTitle
                title={t("timelineRedesign.inspector.motion", {
                  defaultValue: "Motion"
                })}
                icon={<AnimationOutlinedIcon />}
              />
            }
            open={motionOpen}
            onToggle={setMotionOpen}
            unmountOnExit
          >
            <FlexColumn gap={SPACING.xs} sx={{ minWidth: 0 }}>
              <ClipMotionBody clip={clip} />
            </FlexColumn>
          </CollapsibleSection>
        )}

        {showColor && (
          <CollapsibleSection
            title={
              <InspectorSectionTitle
                title={t("timelineRedesign.inspector.color", {
                  defaultValue: "Color"
                })}
                icon={<PaletteOutlinedIcon />}
              />
            }
            open={colorOpen}
            onToggle={setColorOpen}
            unmountOnExit
          >
            <FlexColumn gap={SPACING.xs} sx={{ minWidth: 0 }}>
              <ClipColorBody clip={clip} />
            </FlexColumn>
          </CollapsibleSection>
        )}

        {showAi && (
          <CollapsibleSection
            title={
              <InspectorSectionTitle
                title={t("timelineRedesign.inspector.ai", {
                  defaultValue: "AI"
                })}
                icon={<AutoFixHighOutlinedIcon />}
              />
            }
            open={aiOpen}
            onToggle={setAiOpen}
            unmountOnExit
          >
            <FlexColumn
              gap={SPACING.xs}
              sx={{
                minWidth: 0,
                "& > *": { height: "auto", maxHeight: "none", overflow: "visible" }
              }}
            >
              <ClipAiBody clip={clip} />
            </FlexColumn>
          </CollapsibleSection>
        )}

        {showShot && (
          <CollapsibleSection
            title={
              <InspectorSectionTitle
                title={t("timelineRedesign.inspector.shot", {
                  defaultValue: "Shot"
                })}
                icon={<MovieCreationOutlinedIcon />}
              />
            }
            open={shotOpen}
            onToggle={setShotOpen}
            unmountOnExit
          >
            <FlexColumn gap={SPACING.xs} sx={{ minWidth: 0 }}>
              <TimelineShotPanel />
            </FlexColumn>
          </CollapsibleSection>
        )}
      </>
    );
  }
);
ConsolidatedClipSections.displayName = "ConsolidatedClipSections";

// ── Component ──────────────────────────────────────────────────────────────

const TimelineInspectorContent: React.FC<{ consolidated?: boolean }> = memo(
  ({ consolidated = false }) => {
  const { t } = useTranslation();
  const theme = useTheme();

  const selectedClipIds = useTimelineUIStore((s) => s.selectedClipIds);
  const clipId = selectedClipIds.size === 1 ? [...selectedClipIds][0] : null;
  const selectedCount = selectedClipIds.size;

  // Persisted fold state — closed by default, remembered across selections
  // and reloads via localStorage.
  const [mediaOpen, setMediaOpen] = usePersistedFold("media");
  const [groupOpen, setGroupOpen] = usePersistedFold("group");
  const [timingOpen, setTimingOpen] = usePersistedFold("timing");

  const clip = useTimelineStore((s) =>
    clipId ? (findClipById(s.clips, clipId) ?? null) : null
  );
  const textStyle = clip?.mediaType === "text" ? clip.textStyle : undefined;
  const shapeStyle = clip?.mediaType === "shape" ? clip.shapeStyle : undefined;
  // A 3D clip with no stored style is still editable: the section shows the
  // defaults, and the first edit writes the whole style through the patch.
  const model3dStyle =
    clip?.mediaType === "model3d"
      ? (clip.model3dStyle ?? DEFAULT_MODEL3D_STYLE)
      : undefined;
  const track = useTimelineStore((s) =>
    clip ? s.tracks.find((t) => t.id === clip.trackId) : null
  );
  // Every group in the sequence, projected to what the parent picker needs, so
  // a scrub on any other clip does not re-render the inspector.
  const groupSummaries = useTimelineStore(
    useShallow((s) =>
      s.clips.flatMap((candidate) =>
        candidate.mediaType === "group"
          ? [
              {
                id: candidate.id,
                name: candidate.name,
                parentId: candidate.parentId
              }
            ]
          : []
      )
    )
  );
  const fps = useTimelineStore((s) => s.fps);
  const deleteSelected = useTimelineStore((s) => s.deleteSelected);
  const patchClip = useTimelineStore((s) => s.patchClip);
  const moveSelectedClips = useTimelineStore((s) => s.moveSelectedClips);
  const trimClipEnd = useTimelineStore((s) => s.trimClipEnd);
  const groupClips = useTimelineStore((s) => s.groupClips);
  const setClipSpeed = useTimelineStore((s) => s.setClipSpeed);
  const storeApi = useTimelineStoreApi();
  const history = useTimelineHistoryBatch();
  const sourceDurationMs = useClipSourceDuration(clip ?? undefined);
  const timingLocked = !!clip?.locked || !!track?.locked;
  const timingLockHint = clip?.locked
    ? t("pass3_30.timelineInspector.unlockClipToEditTiming")
    : track?.locked
      ? t("pass3_30.timelineInspector.unlockTrackToEditTiming")
      : undefined;

  /** Wrap the editable part of the selection in a group clip (D4). */
  const groupSelection = useCallback(() => {
    groupClips(selectedClipIds);
  }, [groupClips, selectedClipIds]);

  // The timing rows feed memoized pills, so these handlers need a stable
  // identity — otherwise editing one re-renders the other two.
  const handleStartCommit = useCallback(
    (raw: string) => {
      if (!clipId || !clip || timingLocked) return;
      const ms = parseTimecode(raw, fps);
      if (ms == null) return;
      const nextStartMs = Math.max(0, ms);
      moveSelectedClips(
        clipId,
        new Set([clipId]),
        nextStartMs - clip.startMs,
        undefined,
        undefined,
        undefined,
        true
      );
    },
    [clip, clipId, fps, moveSelectedClips, timingLocked]
  );

  const handleDurationCommit = useCallback(
    (raw: string) => {
      if (!clipId || !clip || timingLocked) return;
      const ms = parseSeconds(raw);
      if (ms == null || ms < 1) return;
      trimClipEnd(clipId, ms - clip.durationMs, sourceDurationMs);
    },
    [clip, clipId, sourceDurationMs, timingLocked, trimClipEnd]
  );

  const handleSpeedCommit = useCallback(
    (raw: string) => {
      if (!clipId || timingLocked) return;
      const parsed = parseFiniteNumber(raw);
      if (parsed === null) return;
      setClipSpeed(clipId, clamp(parsed, 0.1, 8));
    },
    [clipId, setClipSpeed, timingLocked]
  );

  const handleHiddenChange = useCallback(
    (next: boolean) => {
      if (!clipId) return;
      patchClip(clipId, { hidden: next });
    },
    [clipId, patchClip]
  );


  /**
   * Groups this clip may be parented to: every group except itself and its own
   * descendants. A cycle would make the transform chain infinite, and the
   * validator reports one as an error, so the picker never offers one.
   */
  const parentOptions = useMemo(() => {
    const parentOf = new Map(
      groupSummaries.map((group) => [group.id, group.parentId])
    );
    const isUnder = (groupId: string): boolean => {
      const seen = new Set<string>();
      let cursor: string | undefined = parentOf.get(groupId);
      while (cursor !== undefined && !seen.has(cursor)) {
        if (cursor === clipId) return true;
        seen.add(cursor);
        cursor = parentOf.get(cursor);
      }
      return false;
    };
    return [
      { value: NO_PARENT, label: t("pass3_30.timelineInspector.noneUngrouped") },
      ...groupSummaries
        .filter((group) => group.id !== clipId && !isUnder(group.id))
        .map((group) => ({
          value: group.id,
          label: group.name || group.id
        }))
    ];
  }, [groupSummaries, clipId, t]);

  // Moving a locked clip into a group would leave a group that can be neither
  // moved nor ungrouped, so the picker follows the timing lock.
  const handleParentChange = useCallback(
    (value: string) => {
      if (!clipId || timingLocked) return;
      patchClip(clipId, {
        parentId: value === NO_PARENT ? undefined : value
      });
    },
    [clipId, patchClip, timingLocked]
  );

  const handleUngroup = useCallback(() => {
    if (!clipId || timingLocked) return;
    patchClip(clipId, { parentId: undefined });
  }, [clipId, patchClip, timingLocked]);

  /**
   * Ungroup from the group's own panel: release the direct children, then
   * delete the group clip. One undo entry.
   */
  const handleUngroupChildren = useCallback(() => {
    if (!clipId) return;
    const { clips, tracks } = storeApi.getState();
    const members = clips.filter((candidate) => candidate.parentId === clipId);
    // A group holding a locked child stays a group: releasing the child would
    // change a locked clip, and deleting the group would strand it.
    const lockedTracks = new Set(
      tracks.filter((t) => t.locked).map((t) => t.id)
    );
    if (members.some((m) => m.locked || lockedTracks.has(m.trackId))) {
      return;
    }
    history.begin();
    for (const member of members) {
      patchClip(member.id, { parentId: undefined });
      history.mark();
    }
    deleteSelected(new Set([clipId]));
    history.end();
  }, [clipId, deleteSelected, history, patchClip, storeApi]);

  // ── Identity metadata ───────────────────────────────────────────────────

  const accentColor = useMemo(
    () => (track ? trackTypeAccent(theme, track.type) : undefined),
    [track, theme]
  );

  const identityMeta = useMemo<string[]>(() => {
    if (!clip) return [];
    const parts: string[] = [
      clip.mediaType.charAt(0).toUpperCase() + clip.mediaType.slice(1)
    ];
    const secs = clip.durationMs / 1000;
    parts.push(secs < 10 ? `${secs.toFixed(2)}s` : `${secs.toFixed(1)}s`);
    if (clip.width && clip.height) {
      parts.push(`${clip.width}×${clip.height}`);
    }
    return parts;
  }, [clip]);

  // ── Empty / multi-selection states ──────────────────────────────────────

  if (selectedCount === 0) {
    return (
      <Panel
        background="default"
        bordered={false}
        css={containerStyles}
        sx={inspectorPanelSx}
      >
        <InspectorHeader eyebrow={t("pass3_30.timelineInspector.title")} />
        <EmptyState
          variant="empty"
          size="small"
          title={t("pass3_30.timelineInspector.noSelection.title")}
          description={t("pass3_30.timelineInspector.noSelection.description")}
        />
      </Panel>
    );
  }

  if (selectedCount > 1) {
    return (
      <Panel
        background="default"
        bordered={false}
        css={containerStyles}
        sx={inspectorPanelSx}
      >
        <InspectorHeader
          eyebrow={t("pass3_30.timelineInspector.selectedClips", {
            count: selectedCount
          })}
          actions={[
            {
              icon: <DeleteOutlineOutlinedIcon />,
              label: t("pass3_30.timelineInspector.deleteSelection"),
              onClick: () => deleteSelected(selectedClipIds),
              variant: "danger"
            }
          ]}
        />
        <FlexColumn gap={SPACING.md} sx={{ px: SPACING.micro }}>
          <Button
            size="small"
            variant="outlined"
            startIcon={<FolderOutlinedIcon />}
            onClick={groupSelection}
          >
            {t("pass3_30.timelineInspector.groupSelectedClips")}
          </Button>
          <Text size="small" sx={{ color: "text.secondary" }}>
            {t("pass3_30.timelineInspector.groupSelectionHelp")}
          </Text>
        </FlexColumn>
      </Panel>
    );
  }

  if (!clip) return null;
  const isMidi = clip.mediaType === "midi";
  const isSounding = isMidi || clip.mediaType === "audio";

  // A group draws nothing, so the media/speed panel would be all blanks.
  if (clip.mediaType === "group") {
    return (
      <Panel
        background="default"
        bordered={false}
        css={containerStyles}
        sx={inspectorPanelSx}
      >
        <ClipIdentityCard
          name={clip.name}
          metadata={identityMeta}
          accentColor={accentColor}
        />
        <ClipGroupPanel clip={clip} onUngroup={handleUngroupChildren} />
        <ClipTransitionSection clip={clip} />
        {consolidated && <ConsolidatedClipSections clip={clip} />}
      </Panel>
    );
  }

  // An adjustment draws nothing of its own: no media, generation or
  // transition section applies. The Inspector keeps its name and timing.
  // Opacity, effects and mask are in Effect Controls, animations in Motion.
  if (clip.mediaType === "adjustment") {
    return (
      <Panel
        background="default"
        bordered={false}
        css={containerStyles}
        sx={inspectorPanelSx}
      >
        <ClipIdentityCard
          name={clip.name}
          metadata={identityMeta}
          accentColor={accentColor}
        />

        <CollapsibleSection
          title={
            <InspectorSectionTitle
              title={t("pass3_30.timelineInspector.sections.timing")}
              icon={<ScheduleOutlinedIcon />}
            />
          }
          open={timingOpen}
          onToggle={setTimingOpen}
          unmountOnExit
        >
          <FlexColumn css={sectionContentStyles(theme)}>
            <InspectorRow label={t("pass3_30.timelineInspector.fields.start")}>
              <InspectorPillInput
                value={formatTimecode(clip.startMs, fps)}
                onCommit={handleStartCommit}
                disabled={timingLocked}
                minWidth={112}
                ariaLabel={t("pass3_30.timelineInspector.fields.startTimecode")}
              />
            </InspectorRow>
            <InspectorRow label={t("pass3_30.timelineInspector.fields.duration")}>
              <InspectorPillInput
                value={(clip.durationMs / 1000).toFixed(2)}
                unit="s"
                scrub={SCRUB_DURATION}
                onCommit={handleDurationCommit}
                disabled={timingLocked}
                ariaLabel={t("pass3_30.timelineInspector.fields.durationSeconds")}
              />
            </InspectorRow>
            {timingLockHint && (
              <Caption color="muted">{timingLockHint}</Caption>
            )}
            <InspectorToggleRow
              label={t("pass3_30.timelineInspector.fields.hidden")}
              checked={!!clip.hidden}
              onChange={handleHiddenChange}
            />
          </FlexColumn>
        </CollapsibleSection>

        {consolidated && <ConsolidatedClipSections clip={clip} />}
      </Panel>
    );
  }

  // ── Imported and generated clips ────────────────────────────────────────
  // What the clip is. Its effects, motion, color and AI tools are in their
  // own panels beside this one.

  return (
    <Panel
      background="default"
      bordered={false}
      css={containerStyles}
      sx={inspectorPanelSx}
    >
      <ClipIdentityCard
        name={clip.name}
        metadata={identityMeta}
        accentColor={accentColor}
      >
        {/* Shot clips are assembled as imported media, so this branch is the
            only one a board link can reach. */}
        <ClipStoryboardLink clip={clip} />
      </ClipIdentityCard>

      {(clip.sourceType === "generated" ||
        clip.mediaType === "video" ||
        clip.mediaType === "audio") && <ClipVersionHistory clipId={clip.id} />}

      {textStyle && <ClipTextStyleSection clip={clip} textStyle={textStyle} />}

      {shapeStyle && <ClipShapeSection clip={clip} shapeStyle={shapeStyle} />}

      {model3dStyle && (
        <ClipModel3DSection
          key={clip.id}
          clip={clip}
          model3dStyle={model3dStyle}
        />
      )}

      {isMidi && <ClipMidiSection clip={clip} />}

      {!isMidi && (
        <CollapsibleSection
          title={
            <InspectorSectionTitle
              title={t("pass3_30.timelineInspector.sections.media")}
              icon={<PermMediaOutlinedIcon />}
            />
          }
          open={mediaOpen}
          onToggle={setMediaOpen}
          unmountOnExit
        >
          <FlexColumn css={sectionContentStyles(theme)}>
            <InspectorRow label={t("pass3_30.timelineInspector.fields.type")}>
              <InspectorStaticValue value={clip.mediaType} />
            </InspectorRow>
            <InspectorRow label={t("pass3_30.timelineInspector.fields.asset")}>
              <InspectorStaticValue value={clip.currentAssetId ?? "—"} />
            </InspectorRow>
            <InspectorRow label={t("pass3_30.timelineInspector.fields.parent")}>
              <InspectorSelect
                label={t("pass3_30.timelineInspector.fields.parentGroup")}
                value={clip.parentId ?? NO_PARENT}
                options={parentOptions}
                onChange={handleParentChange}
                disabled={timingLocked}
                grow
              />
            </InspectorRow>
            {clip.parentId !== undefined && (
              <Button
                size="small"
                variant="text"
                onClick={handleUngroup}
                disabled={timingLocked}
              >
                {t("pass3_30.timelineInspector.ungroup")}
              </Button>
            )}
          </FlexColumn>
        </CollapsibleSection>
      )}

      {isMidi && (parentOptions.length > 1 || clip.parentId !== undefined) && (
        <CollapsibleSection
          title={
            <InspectorSectionTitle
              title={t("pass3_30.timelineInspector.sections.group")}
              icon={<FolderOutlinedIcon />}
            />
          }
          open={groupOpen}
          onToggle={setGroupOpen}
          unmountOnExit
        >
          <FlexColumn css={sectionContentStyles(theme)}>
            <InspectorRow label={t("pass3_30.timelineInspector.fields.parent")}>
              <InspectorSelect
                label={t("pass3_30.timelineInspector.fields.parentGroup")}
                value={clip.parentId ?? NO_PARENT}
                options={parentOptions}
                onChange={handleParentChange}
                disabled={timingLocked}
                grow
              />
            </InspectorRow>
            {clip.parentId !== undefined && (
              <Button
                size="small"
                variant="text"
                onClick={handleUngroup}
                disabled={timingLocked}
              >
                {t("pass3_30.timelineInspector.ungroup")}
              </Button>
            )}
          </FlexColumn>
        </CollapsibleSection>
      )}

      {(!isMidi || parentOptions.length > 1 || clip.parentId !== undefined) && (
        <InspectorDivider />
      )}

      <CollapsibleSection
        title={
          <InspectorSectionTitle
            title={t("pass3_30.timelineInspector.sections.timing")}
            icon={<ScheduleOutlinedIcon />}
          />
        }
        open={timingOpen}
        onToggle={setTimingOpen}
        unmountOnExit
      >
        <FlexColumn css={sectionContentStyles(theme)}>
          <InspectorRow label={t("pass3_30.timelineInspector.fields.start")}>
            <InspectorPillInput
              value={formatTimecode(clip.startMs, fps)}
              onCommit={handleStartCommit}
              disabled={timingLocked}
              minWidth={112}
              ariaLabel={t("pass3_30.timelineInspector.fields.startTimecode")}
            />
          </InspectorRow>
          <InspectorRow label={t("pass3_30.timelineInspector.fields.duration")}>
            <InspectorPillInput
              value={(clip.durationMs / 1000).toFixed(2)}
              unit="s"
              scrub={SCRUB_DURATION}
              onCommit={handleDurationCommit}
              disabled={timingLocked}
              ariaLabel={t("pass3_30.timelineInspector.fields.durationSeconds")}
            />
          </InspectorRow>
          {timingLockHint && (
            <Caption color="muted">{timingLockHint}</Caption>
          )}
          {!isMidi && (
            <>
              <InspectorRow label={t("pass3_30.timelineInspector.fields.speed")}>
                <InspectorPillInput
                  value={(clip.speedMultiplier ?? 1).toFixed(2)}
                  unit="×"
                  scrub={SCRUB_SPEED}
                  onCommit={handleSpeedCommit}
                  disabled={timingLocked || hasTimeRemap(clip)}
                  ariaLabel={t("pass3_30.timelineInspector.fields.playbackSpeed")}
                />
              </InspectorRow>
              {hasTimeRemap(clip) && (
                <Caption color="muted">
                  {t("pass3_30.timelineInspector.timeRemapSpeedHint")}
                </Caption>
              )}
              <InspectorToggleRow
                label={t("pass3_30.timelineInspector.fields.hidden")}
                checked={!!clip.hidden}
                onChange={handleHiddenChange}
              />
            </>
          )}
        </FlexColumn>
      </CollapsibleSection>

      <ClipCaptionStyle clip={clip} />

      {!isSounding && <ClipTransitionSection clip={clip} />}

      <ClipCompositionInfo clip={clip} />
      {consolidated && <ConsolidatedClipSections clip={clip} />}
    </Panel>
  );
});

TimelineInspectorContent.displayName = "TimelineInspectorContent";

export interface TimelineInspectorProps {
  /**
   * Embed Effect Controls, Motion, Color, AI, and Shot as collapsible sections
   * inside the Inspector (used in fixed layouts; off in Custom dockable mode
   * where those panels live in their own dock tabs).
   */
  consolidated?: boolean;
}

export const TimelineInspector: React.FC<TimelineInspectorProps> = ({
  consolidated = false
}) => {
  const contentRef = useRef<HTMLDivElement>(null);
  const selectedClipIds = useTimelineUIStore((state) => state.selectedClipIds);
  const selectedId =
    selectedClipIds.size === 1 ? [...selectedClipIds][0] : null;

  return (
    <FlexColumn gap={SPACING.none} sx={{ height: "100%", minHeight: 0 }}>
      {selectedId && (
        <InspectorSearch key={selectedId} contentRef={contentRef} />
      )}
      <FlexColumn
        ref={contentRef}
        gap={SPACING.none}
        sx={{ flex: 1, minHeight: 0 }}
      >
        <TimelineInspectorContent consolidated={consolidated} />
      </FlexColumn>
    </FlexColumn>
  );
};
