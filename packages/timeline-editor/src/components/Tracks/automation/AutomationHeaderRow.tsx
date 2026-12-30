/**
 * AutomationHeaderRow — the second row of a track header while Show
 * Automation is on: the disclosure triangle for the sub-lanes, the automation
 * mode, the shown parameter and its value at the playhead.
 */

import React, { memo, useCallback, useMemo } from "react";
import "../../../styles/automation.css";
import { useTheme } from "@nodetool-ai/ui/legacy";
import type { Theme } from "@nodetool-ai/ui/legacy";
import { useTranslation } from "react-i18next";
import { ChevronRightIcon, ExpandMoreIcon } from "@nodetool-ai/ui/icons";
import {
  automationModeOf,
  automationTargetKey,
  type AutomationMode,
  type TimelineTrack
} from "@nodetool-ai/timeline";

import { useTimelineStore } from "../../../stores/TimelineStore.js";
import { useTimelineUIStore } from "../../../stores/TimelineUIStore.js";
import { ToolbarIconButton } from "@nodetool-ai/ui";
import { trackHeaderWidthCss } from "../TrackHeader.js";
import { AUTOMATION_HEADER_ROW_PX, shownAutomationKey } from "./automationLayout.js";
import { automationRoleOf, automationTargetSpecs } from "./automationTargets.js";
import {
  AutomationMenuButton,
  type AutomationMenuEntry,
  type AutomationMenuTone
} from "./AutomationMenuButton.js";
import { AutomationValueReadout } from "./AutomationValueReadout.js";
import { AutomationAddLaneButton } from "./AutomationLaneHeader.js";

export const AUTOMATION_MODES: readonly AutomationMode[] = ["off", "read", "touch", "latch", "write"];

/**
 * The mode select: a neutral button with a small dot in the mode color
 * (spec 5). Off is gray, the others carry a status color.
 */
export function automationModeTone(mode: AutomationMode, theme: Theme): AutomationMenuTone {
  const p = theme.vars.palette;
  switch (mode) {
    case "off":
      return { kind: "indicator", color: p.text.disabled };
    case "read":
      return { kind: "indicator", color: p.success.main };
    case "touch":
      return { kind: "indicator", color: p.warning.main };
    case "latch":
      return { kind: "indicator", color: p.secondary.main };
    case "write":
      return { kind: "indicator", color: p.error.main };
  }
}

interface Props {
  track: TimelineTrack;
}

export const AutomationHeaderRow: React.FC<Props> = memo(({ track }) => {
  const theme = useTheme();
  const { t } = useTranslation();
  const open = useTimelineUIStore((s) => s.automationOpenTrackIds.includes(track.id));
  const toggleOpen = useTimelineUIStore((s) => s.toggleAutomationSubLanes);
  const storedKey = useTimelineUIStore((s) => s.automationShownParams[track.id]);
  const setShownParam = useTimelineUIStore((s) => s.setAutomationShownParam);
  const setMode = useTimelineStore((s) => s.setTrackAutomationMode);

  const specs = useMemo(() => automationTargetSpecs(track, t), [track, t]);
  const shownKey = shownAutomationKey(track, storedKey, new Set(specs.map((s) => s.key)));
  const spec = specs.find((s) => s.key === shownKey);
  const mode = automationModeOf(track);
  const withPoints = useMemo(
    () =>
      new Set(
        (track.automation ?? [])
          .filter((lane) => lane.points.length > 0)
          .map((lane) => automationTargetKey(lane.target))
      ),
    [track.automation]
  );

  const entries = useMemo<AutomationMenuEntry[]>(
    () =>
      specs.map((s) => ({ key: s.key, label: s.label, group: s.group, dot: withPoints.has(s.key) })),
    [specs, withPoints]
  );
  const modeEntries = useMemo<AutomationMenuEntry[]>(
    () => AUTOMATION_MODES.map((m) => ({ key: m, label: t(`timelineAutomation.modes.${m}`) })),
    [t]
  );

  const role = spec ? automationRoleOf(specs, spec.target) : "primary";
  const color = theme.vars.palette[role].main;
  const toggle = useCallback(() => toggleOpen(track.id), [toggleOpen, track.id]);
  const selectParam = useCallback((key: string) => setShownParam(track.id, key), [setShownParam, track.id]);
  const selectMode = useCallback(
    (key: string) => setMode(track.id, key as AutomationMode),
    [setMode, track.id]
  );

  const toggleLabel = open ? t("timelineAutomation.hideLanes") : t("timelineAutomation.showLanes");

  return (
    <div
      className="nt-timeline-automation-row"
      style={{ width: trackHeaderWidthCss, height: AUTOMATION_HEADER_ROW_PX }}
      data-testid={`automation-header-${track.id}`}
    >
      <ToolbarIconButton
        icon={open ? <ExpandMoreIcon /> : <ChevronRightIcon />}
        size="small"
        tooltip={toggleLabel}
        ariaLabel={toggleLabel}
        aria-expanded={open}
        onClick={toggle}
        data-testid={`automation-disclosure-${track.id}`}
      />
      <AutomationMenuButton
        label={t(`timelineAutomation.modes.${mode}`)}
        value={mode}
        entries={modeEntries}
        onSelect={selectMode}
        tone={automationModeTone(mode, theme)}
        ariaLabel={t("timelineAutomation.mode")}
        testId={`automation-mode-${track.id}`}
        disabled={track.locked}
      />
      <AutomationMenuButton
        label={spec?.label ?? t("timelineAutomation.missingTarget")}
        value={shownKey}
        entries={entries}
        onSelect={selectParam}
        tone={{ kind: "text", color }}
        ariaLabel={t("timelineAutomation.parameter")}
        testId={`automation-param-${track.id}`}
        dot={withPoints.has(shownKey)}
        grow
      />
      {spec && <AutomationValueReadout track={track} spec={spec} color={color} />}
      <AutomationAddLaneButton track={track} />
    </div>
  );
});

AutomationHeaderRow.displayName = "AutomationHeaderRow";
