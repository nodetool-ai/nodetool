/**
 * Inspector panel for a group clip (D4).
 *
 * A group draws nothing: it is a transform parent its children name with
 * `parentId`, so the imported-clip panel's Media and Speed rows have nothing to
 * say about it. This panel shows what a group actually owns — its name, the
 * window it imposes on its children, how many clips hang off it. The sections
 * that compose down the tree live in their own panels: the transform, blend and
 * effects the children inherit in Effect Controls, the animations in Motion.
 */

import React, { memo, useCallback } from "react";
import { useTranslation } from "react-i18next";
import { FolderOutlinedIcon, ScheduleOutlinedIcon } from "@nodetool-ai/ui/icons";
import type { TimelineClip } from "@nodetool-ai/timeline";

import { useTimelineStore } from "../../stores/TimelineStore.js";
import {
  Caption,
  CollapsibleSection,
  EditorButton,
  FlexColumn
} from "@nodetool-ai/ui";
import { SPACING } from "@nodetool-ai/ui/tokens";
import { usePersistedFold } from "./usePersistedFold.js";
import {
  INSPECTOR_SECTION_BODY_CLASS,
  InspectorDivider,
  InspectorPillInput,
  InspectorRow,
  InspectorSectionTitle,
  InspectorStaticValue,
  InspectorToggleRow
} from "./InspectorPrimitives.js";
import {
  formatTimecode,
  parseSeconds,
  parseTimecode
} from "./InspectorPrimitives.helpers.js";

const SCRUB_DURATION = { step: 0.02, min: 0.01 };

export interface ClipGroupPanelProps {
  clip: TimelineClip;
  /** Releases the group's children and deletes the group itself. */
  onUngroup: () => void;
}

export const ClipGroupPanel: React.FC<ClipGroupPanelProps> = memo(
  ({ clip, onUngroup }) => {
    const { t } = useTranslation();
    const [timingOpen, setTimingOpen] = usePersistedFold("timing");
    const [groupOpen, setGroupOpen] = usePersistedFold("group", true);
    const patchClip = useTimelineStore((s) => s.patchClip);
    const moveClip = useTimelineStore((s) => s.moveClip);
    const trimClipEnd = useTimelineStore((s) => s.trimClipEnd);
    const trackLocked = useTimelineStore(
      (s) => s.tracks.find((track) => track.id === clip.trackId)?.locked ?? false
    );
    const timingLocked = !!clip.locked || trackLocked;
    const fps = useTimelineStore((s) => s.fps);
    // A count, not the clips — the panel re-renders only when the membership
    // changes, not when a child moves.
    const childCount = useTimelineStore(
      (s) =>
        s.clips.filter((candidate) => candidate.parentId === clip.id).length
    );

    const handleName = useCallback(
      (raw: string) => {
        const name = raw.trim();
        if (name === "") return;
        patchClip(clip.id, { name });
      },
      [clip.id, patchClip]
    );

    const handleStart = useCallback(
      (raw: string) => {
        if (timingLocked) return;
        const ms = parseTimecode(raw, fps);
        if (ms == null) return;
        moveClip(clip.id, Math.max(0, ms) - clip.startMs);
      },
      [clip.id, clip.startMs, fps, moveClip, timingLocked]
    );

    const handleDuration = useCallback(
      (raw: string) => {
        if (timingLocked) return;
        const ms = parseSeconds(raw);
        if (ms == null || ms < 1) return;
        trimClipEnd(clip.id, ms - clip.durationMs);
      },
      [clip.id, clip.durationMs, timingLocked, trimClipEnd]
    );

    const handleHidden = useCallback(
      (hidden: boolean) => patchClip(clip.id, { hidden }),
      [clip.id, patchClip]
    );

    return (
      <>
        <CollapsibleSection
          title={
            <InspectorSectionTitle
              title={t("pass3_24.timeline.groupPanel.group")}
              icon={<FolderOutlinedIcon />}
            />
          }
          open={groupOpen}
          onToggle={setGroupOpen}
          unmountOnExit
        >
          <FlexColumn
            gap={SPACING.xs}
            className={INSPECTOR_SECTION_BODY_CLASS}
          >
            <InspectorRow label={t("pass3_24.timeline.groupPanel.name")}>
              <InspectorPillInput
                value={clip.name}
                minWidth={140}
                onCommit={handleName}
                ariaLabel={t("pass3_24.timeline.groupPanel.groupNameAriaLabel")}
              />
            </InspectorRow>
            <InspectorRow label={t("pass3_24.timeline.groupPanel.children")}>
              <InspectorStaticValue value={String(childCount)} />
            </InspectorRow>
            <Caption color="muted">
              {t("pass3_24.timeline.groupPanel.groupDescription")}
            </Caption>
            <EditorButton size="small" variant="outlined" onClick={onUngroup}>
              {t("pass3_24.timeline.groupPanel.ungroup")}
            </EditorButton>
          </FlexColumn>
        </CollapsibleSection>

        <InspectorDivider />

        <CollapsibleSection
          title={
            <InspectorSectionTitle
              title={t("pass3_24.timeline.groupPanel.timing")}
              icon={<ScheduleOutlinedIcon />}
            />
          }
          open={timingOpen}
          onToggle={setTimingOpen}
          unmountOnExit
        >
          <FlexColumn
            gap={SPACING.xs}
            className={INSPECTOR_SECTION_BODY_CLASS}
          >
            <InspectorRow label={t("pass3_24.timeline.groupPanel.start")}>
              <InspectorPillInput
                value={formatTimecode(clip.startMs, fps)}
                minWidth={112}
                onCommit={handleStart}
                disabled={timingLocked}
                ariaLabel={t(
                  "pass3_24.timeline.groupPanel.startTimecodeAriaLabel"
                )}
              />
            </InspectorRow>
            <InspectorRow label={t("pass3_24.timeline.groupPanel.duration")}>
              <InspectorPillInput
                value={(clip.durationMs / 1000).toFixed(2)}
                unit="s"
                scrub={SCRUB_DURATION}
                onCommit={handleDuration}
                disabled={timingLocked}
                ariaLabel={t(
                  "pass3_24.timeline.groupPanel.durationSecondsAriaLabel"
                )}
              />
            </InspectorRow>
            <InspectorToggleRow
              label={t("pass3_24.timeline.groupPanel.hidden")}
              checked={!!clip.hidden}
              onChange={handleHidden}
            />
            <Caption color="muted">
              {t("pass3_24.timeline.groupPanel.trimHint")}
            </Caption>
          </FlexColumn>
        </CollapsibleSection>
      </>
    );
  }
);

ClipGroupPanel.displayName = "ClipGroupPanel";
